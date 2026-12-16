import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { UbicacionDto } from './dto/ubicacion.dto';
import { RecorridoDto } from './dto/recorrido.dto';
import { resumirDescansos } from './descansos';
import { duracionConfiable } from './duracion';
import { ResumenGpsV2Dto } from './dto/resumen-gps-v2.dto';
import { combinarFechaHoraChile } from '../common/fecha-chile.util';
import { MapaGateway } from './mapa.gateway';
import { LIMITE_BODY_COMPARACION_V2 } from '../configurar-body-parsers';

// Aviso (log, no error) cuando el diagnóstico GPS V2 de una ruta supera este
// tamaño: 240000 bytes ~ 80% del límite del endpoint (LIMITE_BODY_COMPARACION_V2).
const UMBRAL_AVISO_DIAGNOSTICO_BYTES = 240000;

const HORAS_VIGENCIA_PATINANDO = 4;
const HORAS_ESTADO = 8;
const MAX_RECORRIDOS_GUARDADOS = 10;

// Si el usuario cierra la app sin presionar "Terminar de patinar" (se le
// acaba la batería, pierde señal, mata la app), la fila de UbicacionActiva
// nunca se borra — sigue "activa" hasta que patinandoAhora() la filtra por
// vigencia. Si vuelve a abrir la app después de un vacío real de pings (el
// frontend manda uno cada 20s mientras el modo sigue activo), sin esto el
// upsert de abajo solo actualiza lat/lon/modo y deja iniciadoEn pegado en el
// arranque original — dando una antigüedad falsa ("hace 3 días") para una
// sesión que en los hechos recién está retomando. 3 minutos sin ping es más
// que suficiente para distinguir un corte real de un simple parpadeo de red.
export const MINUTOS_VACIO_CUENTA_COMO_NUEVA_SESION = 3;

// Sin esto, tocar "Patinando" y de inmediato "Terminar de patinar" ya cuenta
// como 1 ruta permanente de 0.00 km (los contadores del perfil nunca se
// restan, ver guardarRecorrido más abajo). Solo la distancia decide -- la
// duración no alcanza por sí sola, porque quedarse parado con el modo activo
// (0 km, sin importar cuánto dure) tampoco es una actividad real. Mismo
// criterio que ya existe en el frontend para "movimiento significativo"
// (~30m) — un poco más generoso acá porque esto decide si CUENTA la sesión
// entera, no solo un tramo.
const DISTANCIA_MINIMA_GUARDAR_KM = 0.075;

// Reglas de "Asistencia Confirmada" a una rodada (ajuste post-Fase 12): un
// recorrido solo genera AsistenciaRodada si el usuario marcó "Voy" antes,
// activó "Estoy en Ruta", estuvo dentro de RADIO_ASISTENCIA_KM del punto de
// inicio en la ventana horaria, y recorrió al menos DISTANCIA_MINIMA_KM.
const RADIO_ASISTENCIA_KM = 2;
const VENTANA_ANTES_ASISTENCIA_MIN = 30;
const VENTANA_DESPUES_ASISTENCIA_MIN = 20;
const DISTANCIA_MINIMA_ASISTENCIA_KM = 3;

// Mismo criterio que KM_MOVIMIENTO_SIGNIFICATIVO en MapaView.tsx (frontend) —
// duplicado acá porque este proyecto no comparte código entre front/back (ver
// comentario de RADIO_ASISTENCIA_KM arriba). Se usa para distinguir "se movió
// de verdad" de "solo mandó otro ping" al decidir si resetear el reloj de
// inactividad (ver mapa-inactividad.scheduler.ts).
const KM_MOVIMIENTO_SIGNIFICATIVO = 0.03; // ~30 metros

@Injectable()
export class MapaService {
  // DIAGNÓSTICO TEMPORAL -- ver logs "BACK dto diagnostico=" / "BACK
  // persistiendo diagnostico=" / "BACK leyendo diagnostico=" más abajo.
  // BORRAR junto con el resto de la instrumentación de diagnosticoGps.
  private readonly logger = new Logger(MapaService.name);

  // Ancla de movimiento por miembro (ver activarPatinando()). Solo en memoria:
  // se descarta al terminar y se rehace sola con el primer ping tras un reinicio.
  private readonly anclasMovimiento = new Map<
    number,
    { lat: number; lon: number }
  >();

  constructor(
    private prisma: PrismaService,
    private mapaGateway: MapaGateway,
  ) {}

  async activarPatinando(miembroId: number, dto: UbicacionDto) {
    const modo = dto.modo ?? 'patinando';
    const existente = await this.prisma.ubicacionActiva.findUnique({
      where: { miembroId },
    });
    const vacioLargo =
      existente &&
      Date.now() - existente.actualizadoEn.getTime() >
        MINUTOS_VACIO_CUENTA_COMO_NUEVA_SESION * 60 * 1000;

    // Aviso de inactividad por push (ver mapa-inactividad.scheduler.ts):
    // movimientoEn solo avanza si este ping representa un desplazamiento
    // real, a diferencia de actualizadoEn (que el upsert de abajo actualiza
    // siempre, con cada ping, se haya movido o no). Si sí se movió, también
    // se resetea avisoInactividadEnviado para que, si vuelve a quedarse
    // quieto, le llegue un aviso nuevo.
    //
    // El desplazamiento se mide contra un ANCLA (la última posición donde sí
    // se detectó movimiento), igual que MapaView.registrarMovimiento(), y no
    // contra el ping anterior: con pings cada ~3 s, un patinador a velocidad
    // estable avanza menos de 30 m entre dos pings seguidos y jamás sumaba
    // movimiento (falsa alerta a los 25 min, ruta 121). lat/lon de la fila
    // siguen siendo la posición MÁS RECIENTE (mapa en vivo, SOS, chat), por
    // eso el ancla vive en memoria y no en la base: si el proceso se
    // reinicia, el primer ping usa la posición guardada como referencia y
    // sigue igual (nunca reinicia el reloj de inactividad por sí solo).
    //
    // Una sesión nueva -- sin fila, o fila retomada tras un vacío real de
    // pings (ver MINUTOS_VACIO_CUENTA_COMO_NUEVA_SESION) -- arranca el reloj
    // y el ancla de cero: sin esto, una fila abandonada (la app se cerró sin
    // "Terminar de patinar") disparaba el aviso apenas se iniciaba otra
    // sesión en el mismo lugar. Un vacío de pings nunca se interpreta como
    // inmovilidad.
    const punto = { lat: dto.lat, lon: dto.lon };
    const sesionNueva = !existente || !!vacioLargo;
    let seMovioDeVerdad = sesionNueva;
    if (sesionNueva) {
      this.anclasMovimiento.set(miembroId, punto);
    } else {
      const ancla = this.anclasMovimiento.get(miembroId) ?? {
        lat: existente.lat,
        lon: existente.lon,
      };
      if (
        this.distanciaHaversineKm(ancla, punto) >= KM_MOVIMIENTO_SIGNIFICATIVO
      ) {
        seMovioDeVerdad = true;
        this.anclasMovimiento.set(miembroId, punto);
      } else {
        this.anclasMovimiento.set(miembroId, ancla);
      }
    }

    const ubicacion = await this.prisma.ubicacionActiva.upsert({
      where: { miembroId },
      create: { miembroId, lat: dto.lat, lon: dto.lon, modo },
      update: {
        lat: dto.lat,
        lon: dto.lon,
        modo,
        ...(vacioLargo ? { iniciadoEn: new Date() } : {}),
        ...(seMovioDeVerdad
          ? { movimientoEn: new Date(), avisoInactividadEnviado: false }
          : {}),
      },
    });

    // Retransmite en vivo por socket a quien tenga el mapa abierto -- ver
    // mapa.gateway.ts. Respeta modoOculto igual que patinandoAhora() (un
    // usuario oculto se sigue guardando/actualizando, pero nunca se emite a
    // los demás).
    const miembro = await this.prisma.miembro.findUnique({
      where: { id: miembroId },
      select: {
        nombre: true,
        fotoUrl: true,
        estadoTexto: true,
        estadoSetAt: true,
        modoOculto: true,
      },
    });
    if (miembro && !miembro.modoOculto) {
      this.mapaGateway.emitirUbicacion({
        miembroId,
        nombre: miembro.nombre,
        fotoUrl: miembro.fotoUrl,
        estado: this.estadoVigente(miembro),
        lat: ubicacion.lat,
        lon: ubicacion.lon,
        modo: ubicacion.modo,
        iniciadoEn: ubicacion.iniciadoEn,
      });
    }

    return ubicacion;
  }

  async terminarPatinando(miembroId: number) {
    this.anclasMovimiento.delete(miembroId);
    await this.prisma.ubicacionActiva.deleteMany({ where: { miembroId } });
    this.mapaGateway.emitirDetencion(miembroId);
    return { mensaje: 'Dejaste de compartir tu ubicación' };
  }

  // Modo oculto (perfil.service.ts setModoOculto): el avatar no debe
  // aparecer en el mapa de nadie -- ni para otros miembros ni para el Admin,
  // que respeta la misma decisión -- mientras el GPS/grabación de ruta
  // siguen intactos por dentro. Se filtra acá, en el origen de la lista, así
  // que tanto el mapa como el panel de Patinadores Activos (que consumen
  // esta misma respuesta) quedan cubiertos con un solo cambio. El propio
  // usuario oculto igual se ve a sí mismo: su marcador se dibuja en el
  // frontend desde su posición GPS local, no desde esta lista. Las
  // emergencias activas (SOS) son una consulta aparte (emergencias.service.ts
  // activas()) que no filtra por esto -- por diseño, un SOS siempre se debe
  // ver en el mapa de todos para pedir ayuda, así que ignora el modo oculto.
  async patinandoAhora() {
    const limite = new Date(
      Date.now() - HORAS_VIGENCIA_PATINANDO * 60 * 60 * 1000,
    );
    const activos = await this.prisma.ubicacionActiva.findMany({
      where: { actualizadoEn: { gte: limite }, miembro: { modoOculto: false } },
      include: {
        miembro: {
          select: {
            id: true,
            nombre: true,
            fotoUrl: true,
            estadoTexto: true,
            estadoSetAt: true,
          },
        },
      },
    });

    return activos.map((u) => ({
      miembroId: u.miembro.id,
      nombre: u.miembro.nombre,
      fotoUrl: u.miembro.fotoUrl,
      estado: this.estadoVigente(u.miembro),
      lat: u.lat,
      lon: u.lon,
      modo: u.modo,
      iniciadoEn: u.iniciadoEn,
      actualizadoEn: u.actualizadoEn,
    }));
  }

  private estadoVigente(miembro: {
    estadoTexto: string | null;
    estadoSetAt: Date | null;
  }) {
    if (!miembro.estadoTexto || !miembro.estadoSetAt) return null;
    const expiraEn =
      miembro.estadoSetAt.getTime() + HORAS_ESTADO * 60 * 60 * 1000;
    if (Date.now() > expiraEn) return null;
    return miembro.estadoTexto;
  }

  // Fórmula de Haversine (mismo criterio que frontend/src/lib/geo.ts, portada
  // acá porque backend y frontend no comparten código).
  private distanciaHaversineKm(
    a: { lat: number; lon: number },
    b: { lat: number; lon: number },
  ): number {
    const radioTierraKm = 6371;
    const dLat = ((b.lat - a.lat) * Math.PI) / 180;
    const dLon = ((b.lon - a.lon) * Math.PI) / 180;
    const lat1 = (a.lat * Math.PI) / 180;
    const lat2 = (b.lat * Math.PI) / 180;
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    return radioTierraKm * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  private combinarFechaHora(
    fecha: string | null,
    hora: string | null,
  ): Date | null {
    return combinarFechaHoraChile(fecha, hora);
  }

  // Rodadas candidatas para el modal "Se detectó la rodada '...'. ¿Deseas
  // unirte?" al activar "Estoy en Ruta": tipo rodada, con punto de inicio
  // fijado por el Admin, con RSVP "yes" del usuario, dentro de la ventana
  // horaria de asistencia y a menos de RADIO_ASISTENCIA_KM de su posición
  // actual. Ordenadas por cercanía.
  async rodadasCercanas(miembroId: number, lat: number, lon: number) {
    const candidatas = await this.prisma.publicacion.findMany({
      where: {
        tipo: 'rodada',
        puntoLat: { not: null },
        puntoLon: { not: null },
        rsvps: { some: { miembroId, estado: 'yes' } },
      },
    });

    return candidatas
      .map((p) => {
        const fechaHora = this.combinarFechaHora(p.fecha, p.hora);
        const distanciaKm = this.distanciaHaversineKm(
          { lat, lon },
          { lat: p.puntoLat as number, lon: p.puntoLon as number },
        );
        return { p, fechaHora, distanciaKm };
      })
      .filter(({ fechaHora, distanciaKm }) => {
        if (!fechaHora || distanciaKm > RADIO_ASISTENCIA_KM) return false;
        const desde =
          fechaHora.getTime() - VENTANA_ANTES_ASISTENCIA_MIN * 60 * 1000;
        const hasta =
          fechaHora.getTime() + VENTANA_DESPUES_ASISTENCIA_MIN * 60 * 1000;
        const ahora = Date.now();
        return ahora >= desde && ahora <= hasta;
      })
      .sort((a, b) => a.distanciaKm - b.distanciaKm)
      .map(({ p, distanciaKm }) => ({
        id: p.id,
        titulo: p.titulo,
        hora: p.hora,
        distanciaKm: Math.round(distanciaKm * 100) / 100,
      }));
  }

  // Verifica las reglas de "Asistencia Confirmada" contra un recorrido ya
  // grabado (regla 1 y 2 —RSVP y modo activado— quedan implícitas: solo se
  // llega acá si el usuario ya se unió a la rodada desde el mapa). Las
  // reglas 3 (llegó al punto de inicio en la ventana horaria) son comunes a
  // todos los tipos; la regla 4 (completó la ruta) depende de
  // publicacion.tipoFinalizacion — ver TIPOS_FINALIZACION en
  // crear-publicacion.dto.ts.
  private async cumpleReglasAsistencia(
    miembroId: number,
    publicacionId: number,
    dto: RecorridoDto,
  ): Promise<boolean> {
    const publicacion = await this.prisma.publicacion.findUnique({
      where: { id: publicacionId },
    });
    if (
      !publicacion ||
      publicacion.puntoLat === null ||
      publicacion.puntoLon === null
    ) {
      return false;
    }

    const rsvp = await this.prisma.rsvpRespuesta.findUnique({
      where: { publicacionId_miembroId: { publicacionId, miembroId } },
    });
    if (!rsvp || rsvp.estado !== 'yes') return false;

    const fechaHora = this.combinarFechaHora(
      publicacion.fecha,
      publicacion.hora,
    );
    if (!fechaHora) return false;
    const desde =
      fechaHora.getTime() - VENTANA_ANTES_ASISTENCIA_MIN * 60 * 1000;
    const hasta =
      fechaHora.getTime() + VENTANA_DESPUES_ASISTENCIA_MIN * 60 * 1000;

    const puntoInicio = {
      lat: publicacion.puntoLat,
      lon: publicacion.puntoLon,
    };
    const pasoPorInicioEnVentana = dto.puntos.some(
      (punto) =>
        punto.timestamp >= desde &&
        punto.timestamp <= hasta &&
        this.distanciaHaversineKm(puntoInicio, punto) <= RADIO_ASISTENCIA_KM,
    );
    if (!pasoPorInicioEnVentana) return false;

    switch (publicacion.tipoFinalizacion) {
      case 'cierre_manual':
        return !publicacion.cerrada;

      case 'punto_llegada': {
        if (
          publicacion.puntoFinLat === null ||
          publicacion.puntoFinLon === null
        ) {
          return false;
        }
        const puntoFin = {
          lat: publicacion.puntoFinLat,
          lon: publicacion.puntoFinLon,
        };
        return dto.puntos.some(
          (punto) =>
            this.distanciaHaversineKm(puntoFin, punto) <= RADIO_ASISTENCIA_KM,
        );
      }

      case 'ida_vuelta': {
        if (dto.distanciaKm < DISTANCIA_MINIMA_ASISTENCIA_KM) return false;
        const seAlejoDelInicio = dto.puntos.some(
          (punto) =>
            this.distanciaHaversineKm(puntoInicio, punto) > RADIO_ASISTENCIA_KM,
        );
        if (!seAlejoDelInicio) return false;
        const ultimoPunto = dto.puntos[dto.puntos.length - 1];
        return (
          !!ultimoPunto &&
          this.distanciaHaversineKm(puntoInicio, ultimoPunto) <=
            RADIO_ASISTENCIA_KM
        );
      }

      case 'distancia_minima': {
        const minimo =
          publicacion.distanciaMinimaKm ?? DISTANCIA_MINIMA_ASISTENCIA_KM;
        return dto.distanciaKm >= minimo;
      }

      default:
        // Comportamiento histórico: rodadas creadas antes de este ajuste no
        // tienen tipoFinalizacion definido.
        return dto.distanciaKm >= DISTANCIA_MINIMA_ASISTENCIA_KM;
    }
  }

  async guardarRecorrido(miembroId: number, dto: RecorridoDto) {
    // DIAGNÓSTICO TEMPORAL -- ver mapa.controller.ts/grabacionGps.ts/
    // MapaView.tsx para los logs equivalentes en las demás fronteras.
    this.logger.log(`BACK dto diagnostico=${dto.diagnosticoGps?.length ?? 0}`);

    // Toque accidental o quedarse parado con el modo activo (sin desplazarse
    // realmente): no se guarda nada -- ni Recorrido, ni suma a los contadores
    // permanentes -- y no se muestra ningún error, simplemente no pasó nada.
    // Solo la distancia decide, no la duración -- 50m recorridos en 5s cuentan
    // igual que en 5 minutos, pero 0km durante media hora sigue siendo 0km. La
    // asistencia oficial confirmada siempre exige DISTANCIA_MINIMA_ASISTENCIA_KM
    // (3km), muy por encima de este umbral, así que nunca se descarta una
    // asistencia real.
    if (dto.distanciaKm < DISTANCIA_MINIMA_GUARDAR_KM) {
      return { id: null, guardado: false };
    }

    const duracionSeg = duracionConfiable(dto.duracionSeg, dto.puntos);
    if (duracionSeg !== dto.duracionSeg) {
      this.logger.warn(
        `Duración imposible (${dto.duracionSeg} s), se guarda ${duracionSeg} s`,
      );
      dto.duracionSeg = duracionSeg;
    }

    const asistenciaConfirmada = dto.publicacionId
      ? await this.cumpleReglasAsistencia(miembroId, dto.publicacionId, dto)
      : false;
    const tipoFinal = asistenciaConfirmada ? 'ruta' : dto.tipo;

    // Estadísticas permanentes del perfil (ajuste: ya no se recalculan en
    // vivo sumando Recorrido — ver perfil.service.ts calcularStats). Se
    // incrementan siempre, sin importar el tope de rutas guardadas de más
    // abajo, para que "toda actividad iniciada mediante Patinando" cuente,
    // se guarde o no el detalle del trazado.
    await this.prisma.miembro.update({
      where: { id: miembroId },
      data: {
        kmTotalesAcumulados: { increment: dto.distanciaKm },
        kmOficialesAcumulados:
          tipoFinal === 'ruta' ? { increment: dto.distanciaKm } : undefined,
        duracionSegAcumulada: { increment: dto.duracionSeg },
        numRutasAcumuladas: { increment: 1 },
      },
    });

    // Hitos de "Distancias Alcanzadas" del perfil: se comparan contra la
    // mejor distancia de una sola ruta, guardada aparte para que sobreviva
    // aunque esta ruta se borre después (tope de 10 rutas guardadas).
    await this.prisma.miembro.updateMany({
      where: { id: miembroId, mejorDistanciaRuta: { lt: dto.distanciaKm } },
      data: { mejorDistanciaRuta: dto.distanciaKm },
    });

    // El tope de "Mis rutas" solo aplica a lo mapeado (esa sección existe
    // para guardar el trazado/mapa de rutas mapeadas, con cupo limitado) — una
    // sesión sin mapear nunca compite por ese cupo ni se bloquea por esto,
    // porque de todas formas no guarda trazado y siempre debe quedar
    // registrada completa en el Historial de recorridos del perfil (sin
    // tope). Las estadísticas de arriba ya se guardaron pase lo que pase acá.
    if (dto.mapeado) {
      const totalMapeados = await this.prisma.recorrido.count({
        where: { miembroId, mapeado: true },
      });
      if (totalMapeados >= MAX_RECORRIDOS_GUARDADOS) {
        return {
          id: null,
          guardadoDetalle: false,
          mensaje: `Tus estadísticas se guardaron, pero alcanzaste el máximo de ${MAX_RECORRIDOS_GUARDADOS} rutas mapeadas en Mis Rutas. Quita el mapeo de una para guardar el detalle de esta.`,
        };
      }
    }

    // DIAGNÓSTICO TEMPORAL -- ver comentario en el log de arriba.
    this.logger.log(
      `BACK persistiendo diagnostico=${dto.diagnosticoGps?.length ?? 0}`,
    );
    if (dto.diagnosticoFlujo) {
      this.logger.log(
        `BACK dto diagnosticoFlujo=${JSON.stringify(dto.diagnosticoFlujo)}`,
      );
    }

    // GPS-06: null si no hubo descansos (el recorrido se ve como siempre).
    const descanso = resumirDescansos(
      dto.descansos,
      dto.puntos,
      dto.duracionSeg,
    );

    const recorrido = await this.prisma.recorrido.create({
      data: {
        descansos: descanso ? JSON.stringify(descanso.descansos) : null,
        descansoSeg: descanso?.descansoSeg ?? null,
        distanciaDescansoKm: descanso?.distanciaDescansoKm ?? null,
        miembroId,
        tipo: tipoFinal,
        mapeado: dto.mapeado,
        distanciaKm: dto.distanciaKm,
        duracionSeg: dto.duracionSeg,
        puntos: JSON.stringify(dto.puntos),
        // DIAGNÓSTICO TEMPORAL -- ver FixDiagnosticoDto. null si esta
        // grabación no mandó diagnóstico (nunca se inventa).
        diagnosticoGps: dto.diagnosticoGps?.length
          ? JSON.stringify(dto.diagnosticoGps)
          : null,
        // DIAGNÓSTICO TEMPORAL -- ver DiagnosticoFlujoDto. Señales
        // escalares independientes del array de arriba, para localizar en
        // qué frontera del flujo frontend se vació.
        diagnosticoFlujo: dto.diagnosticoFlujo
          ? JSON.stringify(dto.diagnosticoFlujo)
          : null,
      },
    });

    if (asistenciaConfirmada && dto.publicacionId) {
      await this.prisma.asistenciaRodada.upsert({
        where: {
          publicacionId_miembroId: {
            publicacionId: dto.publicacionId,
            miembroId,
          },
        },
        create: {
          publicacionId: dto.publicacionId,
          miembroId,
          recorridoId: recorrido.id,
        },
        update: { recorridoId: recorrido.id },
      });
    }

    return {
      id: recorrido.id,
      guardadoDetalle: true,
      mensaje: 'Recorrido guardado',
    };
  }

  // "Eliminar" desde Mis Rutas ya no borra la fila — esa sección existe para
  // guardar rutas mapeadas, así que "eliminar" en realidad le quita la marca
  // de mapeado. Así: desaparece de Mis Rutas (deja de contar para el tope de
  // 10 mapeadas), pero la actividad sigue existiendo en el Historial de
  // recorridos del perfil (con la etiqueta "· SM"), y esto NUNCA toca los
  // contadores permanentes del Miembro (kmTotalesAcumulados/etc.) — quitar el
  // mapeo no debe restar nada de las estadísticas ya acumuladas en
  // guardarRecorrido.
  async eliminarRecorrido(miembroId: number, id: number) {
    const recorrido = await this.prisma.recorrido.findFirst({
      where: { id, miembroId },
    });
    if (!recorrido) throw new NotFoundException('Recorrido no encontrado');

    await this.prisma.recorrido.update({
      where: { id },
      data: { mapeado: false },
    });
    return { mensaje: 'Se quitó el mapeo de este recorrido' };
  }

  async alternarFavorito(miembroId: number, id: number) {
    const recorrido = await this.prisma.recorrido.findFirst({
      where: { id, miembroId },
    });
    if (!recorrido) throw new NotFoundException('Recorrido no encontrado');

    const actualizado = await this.prisma.recorrido.update({
      where: { id },
      data: { favorito: !recorrido.favorito },
    });
    return { favorito: actualizado.favorito };
  }

  // Geometría completa de un recorrido puntual (sin la decimación a 50
  // puntos de misRecorridos(), pensada solo para la vista liviana de "Mis
  // rutas"). Usado al abrir "Compartir" para que la tarjeta/imagen y el
  // Video 2D reconstruyan la ruta real -- distancia y clasificación de
  // tramos (clasificarTramos) deben ver los mismos puntos que ya se
  // validaron en la captura, no una muestra reducida por índice que puede
  // generar tramos "saltoGps" falsos. Solo lectura, restringido al dueño
  // real (mismo criterio que eliminarRecorrido/alternarFavorito).
  async puntosCompletos(miembroId: number, id: number) {
    const recorrido = await this.prisma.recorrido.findFirst({
      where: { id, miembroId },
      select: { puntos: true },
    });
    if (!recorrido) throw new NotFoundException('Recorrido no encontrado');

    return {
      puntos: JSON.parse(recorrido.puntos) as {
        lat: number;
        lon: number;
        timestamp: number;
      }[],
    };
  }

  // DIAGNÓSTICO TEMPORAL -- auditoría del watcher GPS persistente (ver
  // frontend/src/lib/grabacionGps.ts). Devuelve los puntos EXACTAMENTE como
  // quedaron guardados por guardarRecorrido() más arriba, sin pasar por
  // decimarPuntos() (eso solo se aplica en misRecorridos(), para la lista
  // de "Mis rutas" -- acá se necesita ver cada punto real capturado, no una
  // muestra de 50). No incluye `accuracy`: ese campo nunca se persistió
  // (ver PuntoDto en recorrido.dto.ts) -- no se inventa ni se reconstruye
  // acá. Solo lectura (un único findFirst, sin update/delete/create) y
  // restringido al dueño real (mismo criterio que eliminarRecorrido/
  // alternarFavorito: si el id no es de este miembroId, 404 -- nunca expone
  // datos de otro usuario). BORRAR este método (y la ruta del controller
  // que lo expone) una vez cerrada la investigación GPS.
  async diagnosticoPuntosCrudos(miembroId: number, id: number) {
    const recorrido = await this.prisma.recorrido.findFirst({
      where: { id, miembroId },
      select: { id: true, createdAt: true, puntos: true },
    });
    if (!recorrido) throw new NotFoundException('Recorrido no encontrado');

    const crudos = JSON.parse(recorrido.puntos) as {
      lat: number;
      lon: number;
      timestamp: number;
    }[];
    return {
      idRuta: recorrido.id,
      inicio: recorrido.createdAt,
      totalPuntos: crudos.length,
      puntos: crudos.map((p, indice) => ({
        indice,
        lat: p.lat,
        lon: p.lon,
        timestamp: p.timestamp,
      })),
    };
  }

  // DIAGNÓSTICO TEMPORAL -- ver diagnosticoPuntosCrudos arriba, mismo
  // criterio de pertenencia/solo lectura. A diferencia de ese endpoint
  // (puntos ya guardados, sin decimar), esto expone el detalle POR FIX
  // capturado durante la grabación -- accuracy/fixTime/speed/simulated/
  // retrasoMs/dtReal, más si entró o no a `puntos` y por qué (ver
  // FixDiagnosticoGps en frontend/src/lib/grabacionGps.ts). motivoRechazo es
  // diagnóstico DERIVADO, calculado por un espejo de solo lectura en el
  // frontend -- no es la fuente oficial de la decisión de aceptación (esa
  // sigue siendo exclusivamente alRecibirPosicion/registrarPuntoGrabado, sin
  // ningún cambio). `fixes` queda vacío si esta ruta se grabó sin el
  // diagnóstico activo. BORRAR este método (la ruta del controller, y la
  // columna diagnosticoGps de Recorrido vía una migración de reversión) una
  // vez cerrada la investigación GPS.
  async diagnosticoGps(miembroId: number, id: number) {
    const recorrido = await this.prisma.recorrido.findFirst({
      where: { id, miembroId },
      select: {
        id: true,
        createdAt: true,
        diagnosticoGps: true,
        diagnosticoFlujo: true,
        diagnosticoGpsV2: true,
      },
    });
    if (!recorrido) throw new NotFoundException('Recorrido no encontrado');

    const fixes = recorrido.diagnosticoGps
      ? (JSON.parse(recorrido.diagnosticoGps) as unknown[])
      : [];
    // DIAGNÓSTICO TEMPORAL -- ver comentario en guardarRecorrido. Loguea
    // también si la columna en sí es null/vacía vs. si tenía contenido y el
    // parseo dio 0 elementos, para distinguir ambos casos.
    this.logger.log(
      `BACK leyendo diagnostico=${fixes.length} (columna ${recorrido.diagnosticoGps ? 'con contenido' : 'null'})`,
    );

    // DIAGNÓSTICO TEMPORAL -- ver DiagnosticoFlujoDto. null si esta ruta se
    // grabó sin esta instrumentación activa.
    const flujo = recorrido.diagnosticoFlujo
      ? (JSON.parse(recorrido.diagnosticoFlujo) as unknown)
      : null;

    // GPS V2 (Fase 2, modo sombra) -- null si el POST separado de
    // comparación nunca llegó a guardarse (ruta grabada sin V2 activo, o el
    // envío falló -- ver comentario en guardarResumenGpsV2).
    const v2 = recorrido.diagnosticoGpsV2
      ? (JSON.parse(recorrido.diagnosticoGpsV2) as unknown)
      : null;

    return {
      idRuta: recorrido.id,
      inicio: recorrido.createdAt,
      fixes,
      flujo,
      v2,
    };
  }

  // GPS V2 (Fase 2, modo sombra) -- guarda el resumen de comparación V1 vs
  // V2 de una ruta ya guardada. Llamado desde un POST separado y POSTERIOR
  // al guardado real (ver finalizarModo en MapaView.tsx): si esto falla, la
  // ruta real ya quedó guardada de todos modos. Mismo criterio de
  // pertenencia que eliminarRecorrido/alternarFavorito/diagnosticoGps: si el
  // id no es de este miembroId, 404.
  async guardarResumenGpsV2(
    miembroId: number,
    id: number,
    dto: ResumenGpsV2Dto,
  ) {
    const recorrido = await this.prisma.recorrido.findFirst({
      where: { id, miembroId },
    });
    if (!recorrido) throw new NotFoundException('Recorrido no encontrado');

    const json = JSON.stringify(dto);
    const bytes = Buffer.byteLength(json, 'utf8');
    try {
      await this.prisma.recorrido.update({
        where: { id },
        data: { diagnosticoGpsV2: json },
      });
    } catch (err) {
      // Un fallo de persistencia NO se traga: queda en el log con el tamaño
      // y se relanza (el cliente recibe un 5xx explícito).
      this.logger.error(
        `diagnosticoGpsV2 NO se pudo persistir (recorrido ${id}, ${bytes} bytes): ${err instanceof Error ? err.message : String(err)}`,
      );
      throw err;
    }
    this.logger.log(
      `diagnosticoGpsV2 persistido: recorrido ${id}, ${bytes} bytes`,
    );
    if (bytes > UMBRAL_AVISO_DIAGNOSTICO_BYTES) {
      this.logger.warn(
        `diagnosticoGpsV2 del recorrido ${id} ocupa ${bytes} bytes (> ${UMBRAL_AVISO_DIAGNOSTICO_BYTES}): cerca del límite de ${LIMITE_BODY_COMPARACION_V2} del endpoint`,
      );
    }
    return { guardado: true, bytes };
  }

  // "Mis rutas": esta sección existe específicamente para guardar el
  // trazado/mapa de rutas mapeadas (con cupo de MAX_RECORRIDOS_GUARDADOS) —
  // por eso solo trae `mapeado: true`. Las actividades sin mapear (o las que
  // el usuario "eliminó" de acá, que en realidad solo les quita el mapeado —
  // ver eliminarRecorrido) nunca aparecen en esta lista; siguen existiendo en
  // el Historial de recorridos del perfil (ver historialRecorridos).
  async misRecorridos(miembroId: number) {
    const recorridos = await this.prisma.recorrido.findMany({
      where: { miembroId, mapeado: true },
      orderBy: { createdAt: 'desc' },
      take: MAX_RECORRIDOS_GUARDADOS,
      select: {
        id: true,
        tipo: true,
        mapeado: true,
        distanciaKm: true,
        duracionSeg: true,
        createdAt: true,
        puntos: true,
        favorito: true,
        descansos: true,
        descansoSeg: true,
        distanciaDescansoKm: true,
      },
    });

    return recorridos.map((r) => ({
      id: r.id,
      tipo: r.tipo,
      mapeado: r.mapeado,
      distanciaKm: r.distanciaKm,
      duracionSeg: r.duracionSeg,
      createdAt: r.createdAt,
      favorito: r.favorito,
      puntos: this.decimarPuntos(JSON.parse(r.puntos)),
      ...this.datosDescanso(r),
    }));
  }

  // GPS-06: lo que ven las listas. Todo null en recorridos sin descansos.
  private datosDescanso(r: {
    descansos: string | null;
    descansoSeg: number | null;
    distanciaDescansoKm: number | null;
  }) {
    return {
      cantidadDescansos: r.descansos
        ? (JSON.parse(r.descansos) as unknown[]).length
        : null,
      descansoSeg: r.descansoSeg,
      distanciaDescansoKm: r.distanciaDescansoKm,
    };
  }

  // Historial de recorridos del perfil: TODAS las actividades (mapeadas, sin
  // mapear, rodadas oficiales) sin ningún tope — a diferencia de "Mis rutas",
  // acá no importa el cupo de 10 porque esta lista no guarda trazado (el
  // perfil solo muestra fecha/distancia/tiempo/tipo), así que no hace falta
  // pedir `puntos` ni `favorito`.
  async historialRecorridos(miembroId: number) {
    const recorridos = await this.prisma.recorrido.findMany({
      where: { miembroId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        tipo: true,
        mapeado: true,
        distanciaKm: true,
        duracionSeg: true,
        createdAt: true,
        descansos: true,
        descansoSeg: true,
        distanciaDescansoKm: true,
      },
    });

    return recorridos.map(({ descansos, ...r }) => ({
      ...r,
      ...this.datosDescanso({ ...r, descansos }),
    }));
  }

  // Reduce la cantidad de puntos que viajan al frontend para la vista previa
  // de "Mis rutas" (ajuste post-Fase 11), conservando siempre el primer y
  // último punto para que el inicio/fin del trazado no se pierdan.
  private decimarPuntos<T>(puntos: T[], maximo = 50): T[] {
    if (puntos.length <= maximo) return puntos;
    const paso = (puntos.length - 1) / (maximo - 1);
    const resultado: T[] = [];
    for (let i = 0; i < maximo; i++) {
      resultado.push(puntos[Math.round(i * paso)]);
    }
    return resultado;
  }
}
