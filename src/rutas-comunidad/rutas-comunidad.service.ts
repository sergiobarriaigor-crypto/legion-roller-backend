import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { promises as fs } from 'node:fs';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificacionesPushService } from '../notificaciones-push/notificaciones-push.service';
import { DORADO, ROJO, VERDE } from '../notificaciones-push/categorias-push';
import {
  borrarArchivoSiNadieLoUsa,
  publicarConArchivos,
} from '../common/archivos-en-uso';
import { leerDireccion, rutaDeArchivo } from '../common/uploads-fs.util';
import {
  CrearRutaDto,
  EditarRutaDto,
  ModerarComentarioDto,
  RevisarRutaDto,
  ValorarRutaDto,
} from './rutas-comunidad.dto';
import {
  ESTADOS_CON_CUPO,
  ESTADOS_RETIRABLES,
  MAXIMO_PUNTOS_RESUMEN,
  MAXIMO_RUTAS,
  OCULTO_MINIMO_M,
  Punto,
  centro,
  cierreDenunciaTrasRetiro,
  etiquetasATexto,
  recortarExtremos,
  resumenAspectos,
  resumenValoraciones,
  simplificar,
} from './reglas';

const TIPO_RUTA = 'ruta_comunidad';
const TIPO_COMENTARIO = 'comentario_ruta';
const MAXIMO_EN_LISTA = 150;
const MAXIMO_COMENTARIOS = 50;

// Las fotos llegan ya achicadas desde el teléfono, igual que en los reportes.
const MAXIMO_MINIATURA_BYTES = 150 * 1024;
const MAXIMO_FOTO_BYTES = 600 * 1024;
const MENSAJE_FOTO = 'No se pudo usar la foto. Vuelve a elegirla.';

type Ruta = Prisma.RutaComunidadGetPayload<object>;
type RutaConValoraciones = Ruta & {
  valoraciones: {
    estrellas: number;
    satisfaccion: number;
    autorId: number;
  }[];
};
interface Autor {
  nombre: string;
  activo: boolean;
}

@Injectable()
export class RutasComunidadService {
  private readonly logger = new Logger(RutasComunidadService.name);

  constructor(
    private prisma: PrismaService,
    private push: NotificacionesPushService,
  ) {}

  // ---- Lo que ve la comunidad ----

  private async autores(ids: number[]): Promise<Map<number, Autor>> {
    const filas = await this.prisma.miembro.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, nombre: true, eliminadoEn: true },
    });
    return new Map(
      filas.map((m) => [
        m.id,
        { nombre: m.nombre, activo: m.eliminadoEn === null },
      ]),
    );
  }

  private base(
    r: RutaConValoraciones,
    autores: Map<number, Autor>,
    miembroId: number,
    favorita: boolean,
  ) {
    const cifras = resumenValoraciones(r.valoraciones);
    return {
      id: r.id,
      nombre: r.nombre,
      autor: autores.get(r.autorId)?.nombre ?? 'Integrante',
      propia: r.autorId === miembroId,
      distanciaKm: r.distanciaKm,
      dificultad: r.dificultad,
      superficie: r.superficie,
      centro: { lat: r.centroLat, lon: r.centroLon },
      promedio: cifras.promedio,
      satisfechos: cifras.satisfechos,
      cantidad: cifras.cantidad,
      favorita,
    };
  }

  async listar(miembroId: number) {
    const rutas = await this.prisma.rutaComunidad.findMany({
      where: { estado: 'aprobada' },
      include: {
        valoraciones: {
          select: { estrellas: true, satisfaccion: true, autorId: true },
        },
        favoritos: { where: { miembroId }, select: { miembroId: true } },
      },
      orderBy: { aprobadaEn: 'desc' },
      take: MAXIMO_EN_LISTA,
    });
    const autores = await this.autores(rutas.map((r) => r.autorId));
    return {
      rutas: rutas
        .filter((r) => autores.get(r.autorId)?.activo)
        .map((r) => ({
          ...this.base(r, autores, miembroId, r.favoritos.length > 0),
          resumen: JSON.parse(r.resumen) as Punto[],
        })),
    };
  }

  async obtener(miembroId: number, id: number) {
    const r = await this.prisma.rutaComunidad.findUnique({
      where: { id },
      include: {
        valoraciones: { orderBy: { actualizadaEn: 'desc' } },
        favoritos: { where: { miembroId }, select: { miembroId: true } },
      },
    });
    if (!r || (r.estado !== 'aprobada' && r.autorId !== miembroId)) {
      throw new NotFoundException('Ruta no encontrada.');
    }
    const autores = await this.autores([
      r.autorId,
      ...r.valoraciones.map((v) => v.autorId),
    ]);
    if (r.estado === 'aprobada' && !autores.get(r.autorId)?.activo) {
      throw new NotFoundException('Ruta no encontrada.');
    }
    const mia = r.valoraciones.find((v) => v.autorId === miembroId);
    return {
      ...this.base(r, autores, miembroId, r.favoritos.length > 0),
      descripcion: r.descripcion,
      recomendaciones: r.recomendaciones,
      puntos: JSON.parse(r.puntos) as Punto[],
      fotoMini: r.fotoMiniUrl,
      foto: r.fotoUrl,
      // Lo que la comunidad respondió en la evaluación ampliada (cuenta igual que
      // el porcentaje de satisfechos: moderar un comentario no quita la valoración).
      ...resumenAspectos(r.valoraciones),
      miValoracion: mia
        ? {
            estrellas: mia.estrellas,
            satisfaccion: mia.satisfaccion,
            comentario: mia.comentario,
            pavimento: mia.pavimento,
            trafico: mia.trafico,
            bajadas: mia.bajadas,
            etiquetas: mia.etiquetas ? mia.etiquetas.split(',') : [],
          }
        : null,
      comentarios: r.valoraciones
        .filter((v) => v.comentario && !v.oculto)
        .slice(0, MAXIMO_COMENTARIOS)
        .map((v) => ({
          id: v.id,
          autor: autores.get(v.autorId)?.nombre ?? 'Integrante',
          propio: v.autorId === miembroId,
          estrellas: v.estrellas,
          satisfaccion: v.satisfaccion,
          comentario: v.comentario,
          fecha: v.actualizadaEn,
        })),
    };
  }

  // ---- Publicar y gestionar las propias ----

  async mias(miembroId: number) {
    const [rutas, usados] = await Promise.all([
      this.prisma.rutaComunidad.findMany({
        where: { autorId: miembroId },
        include: { valoraciones: true },
        orderBy: { creadaEn: 'desc' },
        take: 50,
      }),
      this.prisma.rutaComunidad.count({
        where: { autorId: miembroId, estado: { in: ESTADOS_CON_CUPO } },
      }),
    ]);
    const autores = await this.autores(
      rutas.flatMap((r) => r.valoraciones.map((v) => v.autorId)),
    );
    return {
      cupos: { usados, maximo: MAXIMO_RUTAS },
      rutas: rutas.map((r) => {
        const cifras = resumenValoraciones(r.valoraciones);
        return {
          id: r.id,
          recorridoId: r.recorridoId,
          nombre: r.nombre,
          descripcion: r.descripcion,
          dificultad: r.dificultad,
          superficie: r.superficie,
          recomendaciones: r.recomendaciones,
          distanciaKm: r.distanciaKm,
          fotoMini: r.fotoMiniUrl,
          estado: r.estado,
          mensajeAdmin: r.mensajeAdmin,
          promedio: cifras.promedio,
          satisfechos: cifras.satisfechos,
          cantidad: cifras.cantidad,
          comentarios: r.valoraciones
            .filter((v) => v.comentario && !v.oculto)
            .slice(0, 20)
            .map((v) => ({
              autor: autores.get(v.autorId)?.nombre ?? 'Integrante',
              estrellas: v.estrellas,
              comentario: v.comentario,
            })),
        };
      }),
    };
  }

  async crear(miembroId: number, dto: CrearRutaDto) {
    const fotos = await this.validarFotos(dto.fotoUrl, dto.fotoMiniUrl);
    // Con foto, el guardado pasa por el mismo control de archivos del resto de
    // la app: solo se adjunta lo que subió esta misma persona.
    const nueva = fotos
      ? await publicarConArchivos(
          this.prisma,
          { urls: [fotos.fotoUrl, fotos.fotoMiniUrl], dueno: miembroId },
          (db) => this.crearEn(db, miembroId, dto, fotos),
        )
      : await this.prisma.$transaction((tx) =>
          this.crearEn(tx, miembroId, dto, null),
        );
    void this.avisarModeradores(
      'Hay una ruta de la comunidad para revisar.',
    ).catch((error) =>
      this.logger.warn(`No se pudo avisar a los moderadores: ${error}`),
    );
    return nueva;
  }

  private async crearEn(
    tx: Prisma.TransactionClient,
    miembroId: number,
    dto: CrearRutaDto,
    fotos: { fotoUrl: string; fotoMiniUrl: string } | null,
  ) {
    // Dos envíos a la vez no pueden saltarse el cupo ni el duplicado.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ruta:autor'), ${miembroId}::int)`;

    // Solo recorridos propios y mapeados: un recorrido hecho "sin mapear" nunca
    // muestra su trazado.
    const recorrido = await tx.recorrido.findFirst({
      where: { id: dto.recorridoId, miembroId },
      select: { distanciaKm: true, mapeado: true, puntos: true },
    });
    if (!recorrido) throw new NotFoundException('Recorrido no encontrado.');
    if (!recorrido.mapeado) {
      throw new BadRequestException(
        'Este recorrido se hizo sin mapear: no se puede publicar.',
      );
    }
    const repetida = await tx.rutaComunidad.findFirst({
      where: {
        recorridoId: dto.recorridoId,
        estado: { in: ESTADOS_CON_CUPO },
      },
      select: { id: true },
    });
    if (repetida) {
      throw new ConflictException(
        'Este recorrido ya está publicado o en revisión.',
      );
    }
    const usados = await tx.rutaComunidad.count({
      where: { autorId: miembroId, estado: { in: ESTADOS_CON_CUPO } },
    });
    if (usados >= MAXIMO_RUTAS) {
      throw new ConflictException(
        `Ya usas tus ${MAXIMO_RUTAS} cupos. Retira una ruta para publicar otra.`,
      );
    }

    // El trazado sale de la base, nunca de lo que mande el teléfono.
    const crudo = this.leerPuntos(recorrido.puntos);
    const inicio = dto.ocultoInicioM ?? OCULTO_MINIMO_M;
    const fin = dto.ocultoFinM ?? OCULTO_MINIMO_M;
    const visible = recortarExtremos(crudo, inicio, fin);
    if (!visible) {
      throw new BadRequestException(
        'La ruta es muy corta para publicarla con los extremos ocultos.',
      );
    }
    const puntos = simplificar(visible);
    const resumen = simplificar(puntos, MAXIMO_PUNTOS_RESUMEN);
    const medio = centro(puntos);

    const creada = await tx.rutaComunidad.create({
      data: {
        autorId: miembroId,
        recorridoId: dto.recorridoId,
        nombre: dto.nombre.trim(),
        descripcion: dto.descripcion.trim(),
        dificultad: dto.dificultad,
        superficie: dto.superficie,
        recomendaciones: dto.recomendaciones.trim(),
        distanciaKm: recorrido.distanciaKm,
        puntos: JSON.stringify(puntos),
        resumen: JSON.stringify(resumen),
        centroLat: medio.lat,
        centroLon: medio.lon,
        ocultoInicioM: inicio,
        ocultoFinM: fin,
        fotoUrl: fotos?.fotoUrl ?? null,
        fotoMiniUrl: fotos?.fotoMiniUrl ?? null,
        eventos: { create: { actorId: miembroId, accion: 'enviada' } },
      },
      select: { id: true, estado: true },
    });
    return { id: creada.id, estado: creada.estado, cupos: usados + 1 };
  }

  private leerPuntos(texto: string): Punto[] {
    let crudo: unknown;
    try {
      crudo = JSON.parse(texto);
    } catch {
      throw new BadRequestException('El recorrido no tiene un trazado válido.');
    }
    if (!Array.isArray(crudo)) {
      throw new BadRequestException('El recorrido no tiene un trazado válido.');
    }
    const puntos: Punto[] = [];
    for (const p of crudo as { lat?: unknown; lon?: unknown }[]) {
      if (
        typeof p?.lat === 'number' &&
        typeof p?.lon === 'number' &&
        Number.isFinite(p.lat) &&
        Number.isFinite(p.lon)
      ) {
        puntos.push([p.lat, p.lon]);
      }
    }
    return puntos;
  }

  // Las dos direcciones deben ser archivos de ESTE servidor, imágenes, y livianos.
  private async validarFotos(
    fotoUrl?: string,
    fotoMiniUrl?: string,
  ): Promise<{ fotoUrl: string; fotoMiniUrl: string } | null> {
    if (!fotoUrl && !fotoMiniUrl) return null;
    if (!fotoUrl || !fotoMiniUrl) throw new BadRequestException(MENSAJE_FOTO);
    const nombres: string[] = [];
    for (const [url, maximo] of [
      [fotoMiniUrl, MAXIMO_MINIATURA_BYTES],
      [fotoUrl, MAXIMO_FOTO_BYTES],
    ] as const) {
      const direccion = leerDireccion(url);
      if (
        direccion.tipo !== 'archivo' ||
        !direccion.exacta ||
        !/\.(jpe?g|png|webp)$/i.test(direccion.nombre)
      ) {
        throw new BadRequestException(MENSAJE_FOTO);
      }
      const datos = await fs
        .stat(rutaDeArchivo(direccion.nombre))
        .catch(() => null);
      if (!datos || datos.size > maximo) {
        throw new BadRequestException(MENSAJE_FOTO);
      }
      nombres.push(direccion.nombre.toLowerCase());
    }
    if (nombres[0] === nombres[1]) throw new BadRequestException(MENSAJE_FOTO);
    return { fotoUrl, fotoMiniUrl };
  }

  // Solo se edita lo que el Admin pidió corregir; al guardar vuelve a revisión.
  async editar(miembroId: number, id: number, dto: EditarRutaDto) {
    const fotos = await this.validarFotos(dto.fotoUrl, dto.fotoMiniUrl);
    const anteriores = await this.prisma.rutaComunidad.findUnique({
      where: { id },
      select: { fotoUrl: true, fotoMiniUrl: true },
    });
    const hacer = (db: Prisma.TransactionClient) =>
      this.editarEn(db, miembroId, id, dto, fotos);
    if (fotos) {
      await publicarConArchivos(
        this.prisma,
        { urls: [fotos.fotoUrl, fotos.fotoMiniUrl], dueno: miembroId },
        hacer,
      );
    } else {
      await this.prisma.$transaction(hacer);
    }
    if (fotos || dto.quitarFoto) {
      await this.borrarFotos(anteriores?.fotoUrl, anteriores?.fotoMiniUrl);
    }
    void this.avisarModeradores(
      'Hay una ruta de la comunidad corregida para revisar.',
    ).catch((error) =>
      this.logger.warn(`No se pudo avisar a los moderadores: ${error}`),
    );
    return { ok: true };
  }

  private async editarEn(
    tx: Prisma.TransactionClient,
    miembroId: number,
    id: number,
    dto: EditarRutaDto,
    fotos: { fotoUrl: string; fotoMiniUrl: string } | null,
  ) {
    await tx.$queryRaw`SELECT 1 FROM "RutaComunidad" WHERE id = ${id} FOR UPDATE`;
    const ruta = await tx.rutaComunidad.findUnique({ where: { id } });
    if (!ruta || ruta.autorId !== miembroId) {
      throw new NotFoundException('Ruta no encontrada.');
    }
    if (ruta.estado !== 'correccion') {
      throw new ConflictException('Esta ruta no está esperando correcciones.');
    }
    await tx.rutaComunidad.update({
      where: { id },
      data: {
        nombre: dto.nombre.trim(),
        descripcion: dto.descripcion.trim(),
        dificultad: dto.dificultad,
        superficie: dto.superficie,
        recomendaciones: dto.recomendaciones.trim(),
        ...(fotos
          ? { fotoUrl: fotos.fotoUrl, fotoMiniUrl: fotos.fotoMiniUrl }
          : dto.quitarFoto
            ? { fotoUrl: null, fotoMiniUrl: null }
            : {}),
        estado: 'pendiente',
        mensajeAdmin: null,
        eventos: { create: { actorId: miembroId, accion: 'corregida' } },
      },
    });
  }

  async retirar(miembroId: number, id: number) {
    const fotos = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "RutaComunidad" WHERE id = ${id} FOR UPDATE`;
      const ruta = await tx.rutaComunidad.findUnique({ where: { id } });
      if (!ruta || ruta.autorId !== miembroId) {
        throw new NotFoundException('Ruta no encontrada.');
      }
      if (!ESTADOS_RETIRABLES.includes(ruta.estado)) {
        throw new ConflictException('Esta ruta ya no está publicada.');
      }
      await tx.rutaComunidad.update({
        where: { id },
        data: {
          estado: 'retirada',
          fotoUrl: null,
          fotoMiniUrl: null,
          eventos: { create: { actorId: miembroId, accion: 'retirada' } },
        },
      });
      return { fotoUrl: ruta.fotoUrl, fotoMiniUrl: ruta.fotoMiniUrl };
    });
    await this.borrarFotos(fotos.fotoUrl, fotos.fotoMiniUrl);
    return { ok: true };
  }

  private async borrarFotos(...urls: (string | null | undefined)[]) {
    for (const url of urls) {
      await borrarArchivoSiNadieLoUsa(this.prisma, url).catch((error) =>
        this.logger.warn(`No se pudo borrar una foto: ${error}`),
      );
    }
  }

  // ---- Valoraciones, favoritos y denuncias ----

  private async aprobada(id: number) {
    const ruta = await this.prisma.rutaComunidad.findUnique({ where: { id } });
    if (!ruta || ruta.estado !== 'aprobada') {
      throw new NotFoundException('Ruta no encontrada.');
    }
    return ruta;
  }

  async valorar(miembroId: number, id: number, dto: ValorarRutaDto) {
    const ruta = await this.aprobada(id);
    if (ruta.autorId === miembroId) {
      throw new ForbiddenException('No puedes valorar tu propia ruta.');
    }
    const comentario = dto.comentario?.trim() || null;
    // Los aspectos son opcionales: al editar sin ellos quedan en blanco.
    const ampliada = {
      pavimento: dto.pavimento ?? null,
      trafico: dto.trafico ?? null,
      bajadas: dto.bajadas ?? null,
      etiquetas: etiquetasATexto(dto.etiquetas),
    };
    await this.prisma.valoracionRuta.upsert({
      where: { rutaId_autorId: { rutaId: id, autorId: miembroId } },
      create: {
        rutaId: id,
        autorId: miembroId,
        estrellas: dto.estrellas,
        satisfaccion: dto.satisfaccion,
        comentario,
        ...ampliada,
      },
      update: {
        estrellas: dto.estrellas,
        satisfaccion: dto.satisfaccion,
        comentario,
        ...ampliada,
      },
    });
    return { ok: true };
  }

  async quitarValoracion(miembroId: number, id: number) {
    await this.prisma.valoracionRuta.deleteMany({
      where: { rutaId: id, autorId: miembroId },
    });
    return { ok: true };
  }

  async favorito(miembroId: number, id: number, activo: boolean) {
    await this.aprobada(id);
    if (activo) {
      await this.prisma.favoritoRuta.createMany({
        data: [{ rutaId: id, miembroId }],
        skipDuplicates: true,
      });
    } else {
      await this.prisma.favoritoRuta.deleteMany({
        where: { rutaId: id, miembroId },
      });
    }
    return { favorita: activo };
  }

  async denunciarRuta(miembroId: number, id: number, motivo: string) {
    const ruta = await this.aprobada(id);
    if (ruta.autorId === miembroId) {
      throw new ForbiddenException('No puedes denunciar tu propia ruta.');
    }
    await this.crearDenuncia(
      miembroId,
      ruta.autorId,
      TIPO_RUTA,
      id,
      motivo,
      { nombre: ruta.nombre, descripcion: ruta.descripcion },
      'Hay una ruta de la comunidad denunciada para revisar.',
    );
    return { ok: true };
  }

  async denunciarComentario(miembroId: number, id: number, motivo: string) {
    const v = await this.prisma.valoracionRuta.findUnique({ where: { id } });
    if (!v || !v.comentario || v.oculto) {
      throw new NotFoundException('Comentario no encontrado.');
    }
    if (v.autorId === miembroId) {
      throw new ForbiddenException('No puedes denunciar tu propio comentario.');
    }
    await this.crearDenuncia(
      miembroId,
      v.autorId,
      TIPO_COMENTARIO,
      id,
      motivo,
      { rutaId: v.rutaId, comentario: v.comentario },
      'Hay un comentario de una ruta denunciado para revisar.',
    );
    return { ok: true };
  }

  private async crearDenuncia(
    denuncianteId: number,
    denunciadoId: number,
    contenidoTipo: string,
    contenidoId: number,
    motivo: string,
    copia: Prisma.InputJsonValue,
    aviso: string,
  ) {
    // Una por persona: lo garantiza la clave única.
    const creada = await this.prisma.denuncia.createMany({
      data: {
        contenidoTipo,
        contenidoId,
        denuncianteId,
        denunciadoId,
        motivo,
        copia,
      },
      skipDuplicates: true,
    });
    if (!creada.count) throw new ConflictException('Ya lo denunciaste.');
    void this.avisarModeradores(aviso).catch((error) =>
      this.logger.warn(`No se pudo avisar a los moderadores: ${error}`),
    );
  }

  // ---- Revisión (solo Admin) ----

  async cola() {
    const [rutas, denuncias, comentarios] = await Promise.all([
      this.prisma.rutaComunidad.findMany({
        where: { estado: { in: ['pendiente', 'correccion', 'aprobada'] } },
        include: { valoraciones: true },
        orderBy: { creadaEn: 'asc' },
        take: 200,
      }),
      this.prisma.denuncia.findMany({
        where: {
          contenidoTipo: { in: [TIPO_RUTA, TIPO_COMENTARIO] },
          estado: 'pendiente',
        },
        orderBy: { creadaEn: 'asc' },
      }),
      this.prisma.valoracionRuta.findMany({
        where: { comentario: { not: null } },
        orderBy: { actualizadaEn: 'desc' },
        take: 50,
      }),
    ]);
    const rutaIds = [
      ...new Set([
        ...comentarios.map((c) => c.rutaId),
        ...denuncias
          .filter((d) => d.contenidoTipo === TIPO_RUTA)
          .map((d) => d.contenidoId),
      ]),
    ];
    const [rutasCitadas, comentariosDenunciados] = await Promise.all([
      this.prisma.rutaComunidad.findMany({
        where: { id: { in: rutaIds } },
        select: {
          id: true,
          nombre: true,
          estado: true,
          autorId: true,
          // Cuándo la retiró su autor (si la retiró un administrador, sus
          // denuncias ya se cerraron en ese momento).
          eventos: {
            where: { accion: 'retirada' },
            orderBy: { id: 'desc' },
            take: 1,
            select: { actorId: true, creadoEn: true },
          },
        },
      }),
      this.prisma.valoracionRuta.findMany({
        where: {
          id: {
            in: denuncias
              .filter((d) => d.contenidoTipo === TIPO_COMENTARIO)
              .map((d) => d.contenidoId),
          },
        },
      }),
    ]);
    const nombreRuta = new Map(rutasCitadas.map((r) => [r.id, r.nombre]));
    // Rutas que su autor retiró: id -> cuándo, y hasta cuándo se ve la denuncia.
    const ahora = new Date();
    const retiradas = new Map<number, { retiradaEn: Date; cierraEn: Date }>();
    for (const r of rutasCitadas) {
      const ev = r.eventos[0];
      if (r.estado === 'retirada' && ev && ev.actorId === r.autorId) {
        retiradas.set(r.id, {
          retiradaEn: ev.creadoEn,
          cierraEn: cierreDenunciaTrasRetiro(ev.creadoEn),
        });
      }
    }
    const vigente = (d: (typeof denuncias)[number]) => {
      const retiro =
        d.contenidoTipo === TIPO_RUTA ? retiradas.get(d.contenidoId) : null;
      return !retiro || retiro.cierraEn > ahora;
    };
    const autores = await this.autores([
      ...rutas.map((r) => r.autorId),
      ...comentarios.map((c) => c.autorId),
      ...comentariosDenunciados.map((c) => c.autorId),
    ]);
    const nombreDe = (id: number) => autores.get(id)?.nombre ?? 'Integrante';
    const ficha = (r: (typeof rutas)[number]) => {
      const cifras = resumenValoraciones(r.valoraciones);
      return {
        id: r.id,
        autor: nombreDe(r.autorId),
        nombre: r.nombre,
        descripcion: r.descripcion,
        recomendaciones: r.recomendaciones,
        dificultad: r.dificultad,
        superficie: r.superficie,
        distanciaKm: r.distanciaKm,
        ocultoInicioM: r.ocultoInicioM,
        ocultoFinM: r.ocultoFinM,
        puntos: JSON.parse(r.puntos) as Punto[],
        fotoMini: r.fotoMiniUrl,
        foto: r.fotoUrl,
        estado: r.estado,
        mensajeAdmin: r.mensajeAdmin,
        promedio: cifras.promedio,
        cantidad: cifras.cantidad,
        creadaEn: r.creadaEn,
      };
    };
    return {
      pendientes: rutas.filter((r) => r.estado === 'pendiente').map(ficha),
      correcciones: rutas.filter((r) => r.estado === 'correccion').map(ficha),
      publicadas: rutas.filter((r) => r.estado === 'aprobada').map(ficha),
      denuncias: denuncias.filter(vigente).map((d) => {
        const comentario = comentariosDenunciados.find(
          (c) => c.id === d.contenidoId,
        );
        const retiro =
          d.contenidoTipo === TIPO_RUTA ? retiradas.get(d.contenidoId) : null;
        return {
          id: d.id,
          tipo: d.contenidoTipo === TIPO_RUTA ? 'ruta' : 'comentario',
          // La retiró su autor: sigue visible hasta `cierraEn` y luego se cierra sola.
          retiradaPorAutor: Boolean(retiro),
          retiradaEn: retiro?.retiradaEn ?? null,
          cierraEn: retiro?.cierraEn ?? null,
          contenidoId: d.contenidoId,
          motivo: d.motivo,
          ruta: nombreRuta.get(
            d.contenidoTipo === TIPO_RUTA
              ? d.contenidoId
              : (comentario?.rutaId ?? -1),
          ),
          texto: comentario?.comentario ?? null,
          oculto: comentario?.oculto ?? false,
          autorDenunciado: nombreDe(d.denunciadoId),
        };
      }),
      comentarios: comentarios.map((c) => ({
        id: c.id,
        ruta: nombreRuta.get(c.rutaId) ?? '',
        autor: nombreDe(c.autorId),
        estrellas: c.estrellas,
        comentario: c.comentario,
        oculto: c.oculto,
      })),
    };
  }

  // Cierra las denuncias pendientes de las rutas que su autor retiró hace más de
  // DIAS_DENUNCIA_TRAS_RETIRO días. No borra nada: quedan como resueltas, igual que
  // cuando las cierra un administrador. Lo llama RutasComunidadLimpiezaScheduler.
  async cerrarDenunciasDeRutasRetiradas(): Promise<number> {
    const pendientes = await this.prisma.denuncia.findMany({
      where: { contenidoTipo: TIPO_RUTA, estado: 'pendiente' },
      select: { contenidoId: true },
      distinct: ['contenidoId'],
    });
    if (pendientes.length === 0) return 0;
    const rutas = await this.prisma.rutaComunidad.findMany({
      where: {
        id: { in: pendientes.map((d) => d.contenidoId) },
        estado: 'retirada',
      },
      select: {
        id: true,
        autorId: true,
        eventos: {
          where: { accion: 'retirada' },
          orderBy: { id: 'desc' },
          take: 1,
          select: { actorId: true, creadoEn: true },
        },
      },
    });
    const ahora = new Date();
    let total = 0;
    for (const r of rutas) {
      const ev = r.eventos[0];
      if (!ev || ev.actorId !== r.autorId) continue;
      if (cierreDenunciaTrasRetiro(ev.creadoEn) > ahora) continue;
      const { count } = await this.prisma.denuncia.updateMany({
        where: {
          contenidoTipo: TIPO_RUTA,
          contenidoId: r.id,
          estado: 'pendiente',
        },
        data: {
          estado: 'resuelta',
          resueltaPorId: null,
          resueltaEn: ahora,
          resolucion: 'retirada por su autor',
        },
      });
      total += count;
    }
    return total;
  }

  async revisar(adminId: number, id: number, dto: RevisarRutaDto) {
    const exigeMotivo = dto.accion !== 'aprobar';
    if (exigeMotivo && !dto.motivo?.trim()) {
      throw new BadRequestException('Escribe el motivo.');
    }
    const resultado = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "RutaComunidad" WHERE id = ${id} FOR UPDATE`;
      const ruta = await tx.rutaComunidad.findUnique({ where: { id } });
      if (!ruta) throw new NotFoundException('Ruta no encontrada.');

      // Cada acción solo vale desde ciertos estados: nada se salta la revisión.
      const permitidos: Record<RevisarRutaDto['accion'], string[]> = {
        aprobar: ['pendiente'],
        correccion: ['pendiente'],
        rechazar: ['pendiente', 'correccion'],
        retirar: ['aprobada'],
      };
      if (!permitidos[dto.accion].includes(ruta.estado)) {
        throw new ConflictException(
          'Esa acción ya no corresponde al estado de la ruta.',
        );
      }
      const nuevo = {
        aprobar: 'aprobada',
        correccion: 'correccion',
        rechazar: 'rechazada',
        retirar: 'retirada',
      }[dto.accion];
      const quitaFotos = nuevo === 'rechazada' || nuevo === 'retirada';
      const ahora = new Date();
      await tx.rutaComunidad.update({
        where: { id },
        data: {
          estado: nuevo,
          mensajeAdmin: dto.accion === 'aprobar' ? null : dto.motivo!.trim(),
          revisadaPorId: adminId,
          revisadaEn: ahora,
          aprobadaEn: dto.accion === 'aprobar' ? ahora : undefined,
          ...(quitaFotos ? { fotoUrl: null, fotoMiniUrl: null } : {}),
          eventos: {
            create: {
              actorId: adminId,
              accion: nuevo,
              motivo: dto.motivo?.trim() || null,
            },
          },
        },
      });
      if (nuevo === 'rechazada' || nuevo === 'retirada') {
        await tx.denuncia.updateMany({
          where: {
            contenidoTipo: TIPO_RUTA,
            contenidoId: id,
            estado: 'pendiente',
          },
          data: {
            estado: 'resuelta',
            resueltaPorId: adminId,
            resueltaEn: ahora,
            resolucion: nuevo,
          },
        });
      }
      return {
        autorId: ruta.autorId,
        nombre: ruta.nombre,
        nuevo,
        fotos: quitaFotos
          ? { fotoUrl: ruta.fotoUrl, fotoMiniUrl: ruta.fotoMiniUrl }
          : null,
      };
    });
    if (resultado.fotos) {
      await this.borrarFotos(
        resultado.fotos.fotoUrl,
        resultado.fotos.fotoMiniUrl,
      );
    }
    const [titulo, cuerpo, color] = {
      aprobada: [
        'Tu ruta fue aprobada',
        `«${resultado.nombre}» · ya está en el mapa`,
        VERDE,
      ],
      correccion: [
        'Tu ruta necesita una corrección',
        `«${resultado.nombre}» · revisa Mis publicaciones`,
        DORADO,
      ],
      rechazada: [
        'Tu ruta no fue aprobada',
        `«${resultado.nombre}» · revisa Mis publicaciones`,
        ROJO,
      ],
      retirada: [
        'Tu ruta fue retirada',
        `«${resultado.nombre}» · ya no está en el mapa`,
        ROJO,
      ],
    }[resultado.nuevo]!;
    void this.push
      .enviarAMiembros([resultado.autorId], {
        titulo,
        cuerpo,
        url: '/mapa',
        categoria: 'rutas',
        color,
      })
      .catch((error) =>
        this.logger.warn(`No se pudo avisar al autor: ${error}`),
      );
    return { ok: true, estado: resultado.nuevo };
  }

  async moderarComentario(
    adminId: number,
    id: number,
    dto: ModerarComentarioDto,
  ) {
    if (dto.accion === 'ocultar' && !dto.motivo?.trim()) {
      throw new BadRequestException('Escribe el motivo para ocultarlo.');
    }
    const existe = await this.prisma.valoracionRuta.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existe) throw new NotFoundException('Comentario no encontrado.');
    const ocultar = dto.accion === 'ocultar';
    await this.prisma.$transaction([
      this.prisma.valoracionRuta.update({
        where: { id },
        data: {
          oculto: ocultar,
          motivoOculto: ocultar ? dto.motivo!.trim() : null,
        },
      }),
      this.prisma.denuncia.updateMany({
        where: {
          contenidoTipo: TIPO_COMENTARIO,
          contenidoId: id,
          estado: 'pendiente',
        },
        data: {
          estado: 'resuelta',
          resueltaPorId: adminId,
          resueltaEn: new Date(),
          resolucion: ocultar ? 'oculto' : 'mantenido',
        },
      }),
    ]);
    return { ok: true };
  }

  async resolverDenuncia(adminId: number, id: number, resolucion?: string) {
    const hecha = await this.prisma.denuncia.updateMany({
      where: {
        id,
        estado: 'pendiente',
        contenidoTipo: { in: [TIPO_RUTA, TIPO_COMENTARIO] },
      },
      data: {
        estado: 'resuelta',
        resueltaPorId: adminId,
        resueltaEn: new Date(),
        resolucion: resolucion?.trim() || 'mantenida',
      },
    });
    if (!hecha.count) throw new NotFoundException('Denuncia no encontrada.');
    return { ok: true };
  }

  private async avisarModeradores(cuerpo: string) {
    const admins = await this.prisma.miembro.findMany({
      where: { rol: 'admin', eliminadoEn: null },
      select: { id: true },
    });
    await this.push.enviarAMiembros(
      admins.map((a) => a.id),
      {
        titulo: 'Pendiente de revisión',
        cuerpo,
        url: '/admin',
        categoria: 'admin',
      },
    );
  }
}
