import { Injectable, Logger } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer';
import ffmpegPath from 'ffmpeg-static';
import { PrismaService } from '../prisma/prisma.service';
import { borrarArchivoSiNadieLoUsa } from '../common/archivos-en-uso';
import { NotificacionesPushService } from '../notificaciones-push/notificaciones-push.service';
import { DORADO } from '../notificaciones-push/categorias-push';
import {
  calcularKeyframesFlyover,
  duracionSegDeKeyframes,
  FLYOVER_FPS,
  type PuntoGps,
} from './render/geo-flyover.util';

const execFileAsync = promisify(execFile);

// Funciones puente que render.html expone en `window` (ver ese archivo) --
// tipadas acá para evitar `any` al llamarlas desde page.evaluate.
interface VentanaRenderFlyover extends Window {
  __dibujarRuta: (geojson: unknown) => void;
  __jumpTo: (keyframe: unknown) => Promise<void>;
  __prepararResumen: (textoDistancia: string, textoTiempo: string) => void;
}

// Bajado de 720x1280 -- un error real visto en producción ("WebGL:
// INVALID_OPERATION... object does not belong to this context", "too many
// errors") es la firma típica de que el proceso de GPU (software, sin
// hardware real en Railway) se queda sin memoria y se reinicia a mitad de
// un video de 192 cuadros, dejando huérfanos los objetos WebGL de la
// sesión anterior. Menos píxeles por cuadro = menos memoria de video por
// cuadro. Sigue siendo perfectamente nítido para compartir en redes.
const ANCHO_VIDEO = 540;
const ALTO_VIDEO = 960;
// Timeout generoso para que la página cargue MapLibre + el estilo de
// OpenFreeMap -- en el smoke-test de Railway (ver plan) hay que confirmar
// que el software-rendering de WebGL no lo haga tardar más de esto.
const TIMEOUT_CARGA_MS = 30_000;
// Sin esto, un tile de terreno (AWS Terrain Tiles, ver render.html) que se
// cuelga sin responder deja el job trabado en "procesando" para siempre --
// map.once('idle') dentro de __jumpTo() nunca se resuelve, y no hay ningún
// límite de tiempo por cuadro que lo saque de ahí. AWS Terrain Tiles es un
// servicio gratuito sin SLA (ver ESTILO_SATELITAL en render.html): un tile
// puntual puede reintentar internamente antes de fallar (404) o de que
// MapLibre siga sin él -- 25s (subido de 15s tras un caso real con un
// cuadro que tardó justo eso) da más margen a esos reintentos sin dejar de
// garantizar que el job eventualmente termine en error en vez de quedar
// colgado sin avisar ni permitir reintentar.
const TIMEOUT_FRAME_MS = 25_000;
// Cuántos cuadros en TOTAL (no necesariamente seguidos, ver catch dentro
// del loop de captura) pueden colgarse antes de asumir que ya no son tiles
// puntuales sueltos sino algo realmente roto (servicio externo caído,
// WebGL caído) y abortar el job. Contar seguidos en vez de total dejaba
// pasar el caso real de tiles fallando salteados (uno tarda, el siguiente
// anda bien...): el contador nunca llegaba a acumular una racha, así que
// el job nunca abortaba, pero cada cuelgue salteado igual sumaba 25s
// completos de espera -- una docena de esos a lo largo del video explica
// fácilmente 10+ minutos sin que el job esté realmente "roto" del todo.
// Con el total acotado, el peor caso queda en MAX_TIMEOUTS_TOTALES *
// TIMEOUT_FRAME_MS de espera perdida como mucho, en vez de sin límite.
const MAX_TIMEOUTS_TOTALES = 8;
// Del avance total, la captura de cuadros ocupa de 0 a este valor; el resto
// es codificar el mp4 con ffmpeg (que no informa su avance) hasta el 100 final.
const PORCENTAJE_CAPTURA_COMPLETA = 90;
// Red de seguridad para la codificación de ffmpeg -- ver -preset ultrafast
// más abajo para el fix real (CPU/memoria), esto es solo para que un
// cuelgue por otra causa termine en error en vez de para siempre. Subido de
// 3 a 5 min junto con DURACION_MAX_SEG (25->50, ver geo-flyover.util.ts):
// las rutas más largas ahora pueden llegar a ~1200 cuadros (el doble de
// antes) para codificar.
const TIMEOUT_FFMPEG_MS = 5 * 60 * 1000;

@Injectable()
export class FlyoverRenderService {
  private readonly logger = new Logger(FlyoverRenderService.name);

  constructor(
    private prisma: PrismaService,
    private notificacionesPushService: NotificacionesPushService,
  ) {}

  // Un solo video 3D por persona: cuando el nuevo ya está listo, se borran los anteriores de esa
  // misma persona (registro y archivo). Se llama recién DESPUÉS de que el nuevo quedó «listo»:
  // si el nuevo falla, el anterior no se toca. Si un archivo está en una publicación, el archivo
  // se conserva (borrarArchivoSiNadieLoUsa lo comprueba) y solo se va el registro de la sección 3D.
  async reemplazarVideosAnteriores(
    miembroId: number,
    idNuevo: number,
  ): Promise<number> {
    const anteriores = await this.prisma.videoFlyover.findMany({
      where: { miembroId, estado: 'listo', id: { not: idNuevo } },
      select: { id: true, videoUrl: true },
    });
    for (const anterior of anteriores) {
      await this.prisma.videoFlyover.delete({ where: { id: anterior.id } });
      await borrarArchivoSiNadieLoUsa(this.prisma, anterior.videoUrl);
    }
    return anteriores.length;
  }

  async procesarJob(videoFlyoverId: number): Promise<void> {
    let dirTemporal: string | null = null;
    // El mp4 se escribe directo en la carpeta de archivos: si algo falla a mitad, hay que
    // borrar el archivo a medias para que no quede suelto.
    let rutaParcial: string | null = null;
    try {
      await this.prisma.videoFlyover.update({
        where: { id: videoFlyoverId },
        data: { estado: 'procesando' },
      });

      const job = await this.prisma.videoFlyover.findUniqueOrThrow({
        where: { id: videoFlyoverId },
        include: { recorrido: true },
      });
      const puntos = JSON.parse(job.recorrido.puntos) as PuntoGps[];
      if (puntos.length < 2) {
        throw new Error('El recorrido no tiene suficientes puntos GPS');
      }

      const keyframes = calcularKeyframesFlyover(
        puntos,
        job.recorrido.distanciaKm,
      );
      dirTemporal = await fs.mkdtemp(
        join(tmpdir(), `flyover-${videoFlyoverId}-`),
      );

      await this.capturarFrames(
        puntos,
        keyframes,
        dirTemporal,
        job.estilo,
        job.recorrido.distanciaKm,
        job.recorrido.duracionSeg,
        (porcentaje) => this.guardarProgreso(videoFlyoverId, porcentaje),
      );
      // Cuadros listos: lo que falta es codificar el mp4 (ffmpeg no informa avance).
      await this.guardarProgreso(videoFlyoverId, PORCENTAJE_CAPTURA_COMPLETA);

      const nombreArchivo = `${Date.now()}-${Math.round(Math.random() * 1e9)}.mp4`;
      const rutaFinal = join(process.cwd(), 'uploads', nombreArchivo);
      rutaParcial = rutaFinal;
      await this.codificarVideo(dirTemporal, rutaFinal);

      const base = process.env.URL_PUBLICA_BACKEND ?? 'http://localhost:4000';
      const videoUrl = `${base}/uploads/${nombreArchivo}`;
      const duracionSeg = duracionSegDeKeyframes(keyframes);

      await this.prisma.videoFlyover.update({
        where: { id: videoFlyoverId },
        data: { estado: 'listo', videoUrl, duracionSeg, progreso: 100 },
      });
      // Ya quedó «listo»: desde acá el archivo es válido y no se debe borrar como parcial.
      rutaParcial = null;

      // Un fallo al limpiar los anteriores no debe tumbar el video nuevo, que ya está listo.
      await this.reemplazarVideosAnteriores(
        job.miembroId,
        videoFlyoverId,
      ).catch((err) =>
        this.logger.error(
          `No se pudieron borrar los videos 3D anteriores del miembro ${job.miembroId}`,
          err instanceof Error ? err.stack : err,
        ),
      );

      await this.notificacionesPushService.enviarAMiembros([job.miembroId], {
        titulo: 'Tu video 3D está listo',
        cuerpo: 'Toca para verlo y compartirlo',
        url: '/mapa',
        categoria: 'rutas',
        color: DORADO,
      });
    } catch (err) {
      this.logger.error(
        `Job flyover ${videoFlyoverId} falló`,
        err instanceof Error ? err.stack : err,
      );
      await this.prisma.videoFlyover
        .update({
          where: { id: videoFlyoverId },
          data: {
            estado: 'error',
            errorMsg: String(err instanceof Error ? err.message : err),
          },
        })
        .catch(() => {});
      if (rutaParcial) {
        await fs.rm(rutaParcial, { force: true }).catch(() => {});
      }
    } finally {
      if (dirTemporal) {
        await fs
          .rm(dirTemporal, { recursive: true, force: true })
          .catch(() => {});
      }
    }
  }

  // El avance es informativo: si falla escribirlo no debe tumbar el video.
  // Además actualiza actualizadoEn, así un job que sí avanza no se confunde
  // con uno atascado en recuperarJobsAtascados.
  private async guardarProgreso(
    videoFlyoverId: number,
    progreso: number,
  ): Promise<void> {
    await this.prisma.videoFlyover
      .update({ where: { id: videoFlyoverId }, data: { progreso } })
      .catch(() => {});
  }

  private async capturarFrames(
    puntos: PuntoGps[],
    keyframes: ReturnType<typeof calcularKeyframesFlyover>,
    dirTemporal: string,
    estilo: string,
    distanciaKm: number,
    duracionSegReal: number,
    onProgreso: (porcentaje: number) => Promise<void>,
  ): Promise<void> {
    const puerto = process.env.PORT ?? 4000;
    const navegador = await puppeteer.launch({
      headless: true,
      // Railway no tiene GPU -- estos flags fuerzan WebGL por software
      // (ANGLE + SwiftShader). Chrome dejó de habilitar el fallback a
      // SwiftShader automáticamente (queda como warning en consola:
      // "Automatic fallback to software WebGL has been deprecated") -- sin
      // --enable-unsafe-swiftshader, WebGL nunca termina de inicializar y
      // el mapa jamás pinta nada, colgando el cuadro 0 para siempre (era
      // la causa real detrás de todos los intentos fallidos anteriores,
      // no el pitch/zoom ni el terreno específicamente).
      args: [
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--enable-webgl',
        '--ignore-gpu-blocklist',
        '--disable-gpu-sandbox',
        '--no-sandbox',
        '--disable-dev-shm-usage',
      ],
    });

    // Diagnóstico: un timeout esperando window.__mapaListo no dice POR QUÉ
    // (¿WebGL falló al iniciar? ¿no llegó a unpkg.com/openfreemap.org desde
    // Railway? ¿otra excepción de JS?) -- se junta consola + errores de
    // página + requests fallidos de la página para poder verlo en errorMsg
    // sin necesitar acceso a los logs de Railway.
    const diagnostico: string[] = [];

    try {
      const page = await navegador.newPage();
      page.on('console', (msg) => {
        diagnostico.push(`console.${msg.type()}: ${msg.text()}`);
      });
      page.on('pageerror', (err: unknown) => {
        diagnostico.push(
          `pageerror: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
      page.on('requestfailed', (req) => {
        diagnostico.push(
          `requestfailed: ${req.url()} (${req.failure()?.errorText ?? 'sin detalle'})`,
        );
      });

      await page.setViewport({
        width: ANCHO_VIDEO,
        height: ALTO_VIDEO,
        deviceScaleFactor: 1,
      });
      await page.goto(
        `http://localhost:${puerto}/flyover-render/render.html?estilo=${encodeURIComponent(estilo)}`,
        { waitUntil: 'domcontentloaded', timeout: TIMEOUT_CARGA_MS },
      );
      await page.waitForFunction('window.__mapaListo === true', {
        timeout: TIMEOUT_CARGA_MS,
      });

      const geojson = {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'LineString',
          coordinates: puntos.map((p) => [p.lon, p.lat]),
        },
      };
      await page.evaluate(
        (g) => (window as unknown as VentanaRenderFlyover).__dibujarRuta(g),
        geojson,
      );

      // Texto de la tarjeta de resumen del cierre (ver
      // calcularKeyframesFlyover) -- mismo formato que ya usa el resto de
      // la app para un Recorrido (MisRutasPanel.tsx: "X.XX km", "N min").
      await page.evaluate(
        (args) =>
          (window as unknown as VentanaRenderFlyover).__prepararResumen(
            args.textoDistancia,
            args.textoTiempo,
          ),
        {
          textoDistancia: `${distanciaKm.toFixed(2)} km`,
          textoTiempo: `${Math.round(duracionSegReal / 60)} min`,
        },
      );

      // Cuenta TOTAL de cuadros que tardaron de más en todo el job -- no solo
      // seguidos. Un tile puntual de AWS Terrain Tiles/Esri (servicios
      // gratuitos sin SLA) que falla salteado (uno tarda, el siguiente anda
      // bien, después otro tarda...) nunca acumulaba 2 seguidos, así que el
      // job nunca abortaba pero cada cuelgue puntual sumaba igual los 25s
      // completos de espera -- una docena de esos salteados a lo largo del
      // video explica fácilmente 10+ minutos sin que nada esté realmente
      // "roto" del todo. Contar el total (en vez de solo rachas seguidas)
      // acota el peor caso a MAX_TIMEOUTS_TOTALES * TIMEOUT_FRAME_MS de
      // espera perdida como mucho, en vez de sin límite.
      let timeoutsTotales = 0;
      let ultimoPorcentaje = 0;
      for (let i = 0; i < keyframes.length; i++) {
        try {
          await this.conTimeout(
            page.evaluate(
              (kf) => (window as unknown as VentanaRenderFlyover).__jumpTo(kf),
              keyframes[i],
            ),
            TIMEOUT_FRAME_MS,
            `cuadro ${i}/${keyframes.length} tardó más de ${TIMEOUT_FRAME_MS / 1000}s (posible tile de terreno colgado)`,
          );
        } catch (err) {
          // Un tile puntual puede colgar un cuadro puntual (404, timeout de
          // red) sin que haya nada realmente roto -- en vez de abortar todo
          // el video por uno solo, se sigue con lo que ya esté pintado
          // (cámara/línea ya se movieron con jumpTo antes de esperar 'idle',
          // el frame solo puede quedar con algún tile de terreno de menos,
          // invisible en un video en movimiento). Si se acumulan demasiados
          // en todo el job sí es señal de algo realmente roto (o el servicio
          // externo caído de verdad) y ahí se aborta en vez de tardar
          // decenas de minutos cuadro por cuadro.
          diagnostico.push(
            `${err instanceof Error ? err.message : String(err)} (se sigue con el cuadro tal cual quedó pintado)`,
          );
          timeoutsTotales++;
          if (timeoutsTotales >= MAX_TIMEOUTS_TOTALES) {
            throw new Error(
              `${MAX_TIMEOUTS_TOTALES} cuadros tardaron más de ${TIMEOUT_FRAME_MS / 1000}s en todo el video -- probablemente algo roto más allá de un tile puntual`,
            );
          }
        }
        const nombreFrame = `frame-${String(i).padStart(5, '0')}.png`;
        await page.screenshot({
          path: join(dirTemporal, nombreFrame),
        });
        // Avance real para la app: solo se escribe cuando sube 2 puntos o
        // más (máximo ~45 escrituras por video, aunque tenga 1200 cuadros).
        const porcentaje = Math.floor(
          ((i + 1) / keyframes.length) * PORCENTAJE_CAPTURA_COMPLETA,
        );
        if (porcentaje >= ultimoPorcentaje + 2) {
          ultimoPorcentaje = porcentaje;
          await onProgreso(porcentaje);
        }
      }
    } catch (err) {
      const mensaje = err instanceof Error ? err.message : String(err);
      const detalle = diagnostico.slice(-10).join(' | ');
      throw new Error(
        detalle ? `${mensaje} -- diagnóstico: ${detalle}` : mensaje,
      );
    } finally {
      await navegador.close().catch(() => {});
    }
  }

  // page.evaluate() de por sí no tiene timeout propio cuando la promesa que
  // devuelve el navegador (acá, __jumpTo() esperando map.once('idle')) nunca
  // se resuelve -- Puppeteer solo aplica timeout a la EJECUCIÓN del script,
  // no a la promesa resultante. Sin este wrapper, un solo cuadro colgado
  // cuelga todo el job para siempre.
  private conTimeout<T>(
    promesa: Promise<T>,
    ms: number,
    mensajeTimeout: string,
  ): Promise<T> {
    return Promise.race([
      promesa,
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error(mensajeTimeout)), ms),
      ),
    ]);
  }

  private async codificarVideo(
    dirTemporal: string,
    rutaFinal: string,
  ): Promise<void> {
    // -preset ultrafast: sin esto, libx264 usaba el preset por defecto
    // ("medium"), que en el servidor sin GPU real de Railway codificaba a
    // ~0.08x tiempo real -- suficientemente lento como para agotar memoria
    // o CPU antes de terminar y que el proceso terminara matado sin dejar
    // ningún error explícito (solo el progreso cortado a mitad de camino).
    // El archivo final pesa un poco más a este preset, aceptable para un
    // video corto pensado para compartir en redes.
    await execFileAsync(
      ffmpegPath as string,
      [
        '-y',
        '-framerate',
        String(FLYOVER_FPS),
        '-i',
        join(dirTemporal, 'frame-%05d.png'),
        '-vf',
        `scale=${ANCHO_VIDEO}:${ALTO_VIDEO}`,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        rutaFinal,
      ],
      { timeout: TIMEOUT_FFMPEG_MS },
    );
  }
}
