import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { promises as fs } from 'node:fs';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificacionesPushService } from '../notificaciones-push/notificaciones-push.service';
import {
  borrarArchivoSiNadieLoUsa,
  publicarConArchivos,
} from '../common/archivos-en-uso';
import { leerDireccion, rutaDeArchivo } from '../common/uploads-fs.util';
import {
  AreaDto,
  CrearReporteDto,
  ModerarReporteDto,
} from './dto/reportes.dto';
import {
  DISTANCIA_MAXIMA_M,
  ESTADOS_VISIBLES,
  MARGEN_GPS_M,
  MAXIMO_POR_DIA,
  RADIO_DUPLICADO_M,
  TipoReporte,
  VOTOS_PARA_ARCHIVAR,
  distanciaM,
  hace,
  vigenteHasta,
} from './reglas';

const TIPO_CONTENIDO = 'reporte';
const MAXIMO_AREA_GRADOS = 2;
const MAXIMO_EN_RESPUESTA = 400;

// La foto de respaldo llega ya achicada desde el teléfono (miniatura ~320 px y
// ampliada ~960 px). Estos topes impiden usar este camino para subir archivos
// pesados: una miniatura normal pesa 10-25 KB y una ampliada 60-110 KB.
const MAXIMO_MINIATURA_BYTES = 150 * 1024;
const MAXIMO_FOTO_BYTES = 600 * 1024;
// Días que se conserva la foto después de archivar u ocultar el reporte.
export const DIAS_FOTO_TRAS_ARCHIVO = 30;
const MENSAJE_FOTO = 'No se pudo usar la foto. Vuelve a elegirla.';

type Reporte = Prisma.ReporteViaGetPayload<{ include: { votos: true } }>;

// Lo que ve la comunidad: nunca el autor ni quiénes confirmaron.
function publico(r: Reporte, miembroId: number) {
  const mio = r.votos.find((v) => v.miembroId === miembroId);
  return {
    id: r.id,
    tipo: r.tipo,
    gravedad: r.gravedad,
    lat: r.lat,
    lon: r.lon,
    comentario: r.comentario,
    fotoMini: r.fotoMiniUrl,
    foto: r.fotoUrl,
    confirmado: r.estado === 'confirmado',
    confirmaciones: r.votos.filter((v) => v.confirmoEn).length,
    hace: hace(r.creadoEn),
    propio: r.autorId === miembroId,
    confirmeYo: !!mio?.confirmoEn,
    marqueYaNo: !!mio?.yaNoEstaEn,
  };
}

@Injectable()
export class ReportesService {
  private readonly logger = new Logger(ReportesService.name);

  constructor(
    private prisma: PrismaService,
    private push: NotificacionesPushService,
  ) {}

  private visibles(): Prisma.ReporteViaWhereInput {
    return {
      estado: { in: ESTADOS_VISIBLES },
      vigenteHasta: { gt: new Date() },
    };
  }

  async listar(miembroId: number, area: AreaDto) {
    if (
      area.n <= area.s ||
      area.e <= area.o ||
      area.n - area.s > MAXIMO_AREA_GRADOS ||
      area.e - area.o > MAXIMO_AREA_GRADOS
    ) {
      throw new BadRequestException('Área no válida.');
    }
    const nivel = area.nivel ?? 'todos';
    const condiciones: Prisma.ReporteViaWhereInput[] = [
      this.visibles(),
      { lat: { gte: area.s, lte: area.n }, lon: { gte: area.o, lte: area.e } },
      { votos: { none: { miembroId, ocultadoEn: { not: null } } } },
    ];
    if (area.filtro === 'bueno') condiciones.push({ tipo: 'excelente' });
    if (area.filtro === 'cuidado') {
      condiciones.push({ tipo: { not: 'excelente' } });
    }
    if (nivel === 'importantes') {
      condiciones.push({
        OR: [{ gravedad: 'peligro' }, { tipo: 'excelente' }],
      });
    }

    if (nivel === 'conteos') {
      const puntos = await this.prisma.reporteVia.findMany({
        where: { AND: condiciones },
        select: { lat: true, lon: true },
        take: 5000,
      });
      // Se agrupan en una cuadrícula del área pedida.
      const alto = (area.n - area.s) / 6;
      const ancho = (area.e - area.o) / 4;
      const celdas = new Map<string, { lat: number; lon: number; n: number }>();
      for (const p of puntos) {
        const clave = `${Math.floor((p.lat - area.s) / alto)}/${Math.floor((p.lon - area.o) / ancho)}`;
        const c = celdas.get(clave) ?? { lat: 0, lon: 0, n: 0 };
        c.lat += p.lat;
        c.lon += p.lon;
        c.n += 1;
        celdas.set(clave, c);
      }
      return {
        reportes: [],
        grupos: [...celdas.values()].map((c) => ({
          lat: c.lat / c.n,
          lon: c.lon / c.n,
          n: c.n,
        })),
      };
    }

    const reportes = await this.prisma.reporteVia.findMany({
      where: { AND: condiciones },
      include: { votos: true },
      orderBy: { renovadoEn: 'desc' },
      take: MAXIMO_EN_RESPUESTA,
    });
    return { reportes: reportes.map((r) => publico(r, miembroId)), grupos: [] };
  }

  async normas(miembroId: number) {
    const miembro = await this.prisma.miembro.findUnique({
      where: { id: miembroId },
      select: { normasAceptadasEn: true },
    });
    return { aceptadas: !!miembro?.normasAceptadasEn };
  }

  async aceptarNormas(miembroId: number) {
    await this.prisma.miembro.updateMany({
      where: { id: miembroId, normasAceptadasEn: null },
      data: { normasAceptadasEn: new Date() },
    });
    return { aceptadas: true };
  }

  async crear(miembroId: number, dto: CrearReporteDto) {
    if (!(await this.normas(miembroId)).aceptadas) {
      throw new ForbiddenException(
        'Primero debes aceptar las normas de la comunidad.',
      );
    }
    const tipo = dto.tipo as TipoReporte;
    if (tipo !== 'excelente' && !dto.gravedad) {
      throw new BadRequestException('Indica qué tan grave es.');
    }
    const lejos = distanciaM(
      { lat: dto.posLat, lon: dto.posLon },
      { lat: dto.lat, lon: dto.lon },
    );
    if (lejos > DISTANCIA_MAXIMA_M + MARGEN_GPS_M) {
      throw new BadRequestException(
        `Solo puedes reportar hasta ${DISTANCIA_MAXIMA_M} m de donde estás.`,
      );
    }

    const fotos = await this.validarFotos(dto);
    // Con foto, el guardado pasa por el mismo control de archivos que el resto de
    // la app (SEG-12/13): solo se adjunta lo que subió esta misma persona.
    if (fotos) {
      return publicarConArchivos(
        this.prisma,
        { urls: [fotos.fotoUrl, fotos.fotoMiniUrl], dueno: miembroId },
        (db) => this.crearEn(db, miembroId, dto, tipo, fotos),
      );
    }
    return this.prisma.$transaction((tx) =>
      this.crearEn(tx, miembroId, dto, tipo, null),
    );
  }

  // Las dos direcciones deben ser archivos de ESTE servidor, imágenes, y livianos.
  private async validarFotos(
    dto: CrearReporteDto,
  ): Promise<{ fotoUrl: string; fotoMiniUrl: string } | null> {
    const { fotoUrl, fotoMiniUrl } = dto;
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

  private async crearEn(
    tx: Prisma.TransactionClient,
    miembroId: number,
    dto: CrearReporteDto,
    tipo: TipoReporte,
    fotos: { fotoUrl: string; fotoMiniUrl: string } | null,
  ) {
    // Dos envíos a la vez no pueden saltarse el duplicado ni el límite.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('reporte:autor'), ${miembroId}::int)`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('reporte:tipo'), hashtext(${tipo}))`;

    // Margen en grados algo mayor que 25 m en cualquier latitud de Chile.
    const cercanos = await tx.reporteVia.findMany({
      where: {
        ...this.visibles(),
        tipo,
        lat: { gte: dto.lat - 0.0005, lte: dto.lat + 0.0005 },
        lon: { gte: dto.lon - 0.0008, lte: dto.lon + 0.0008 },
      },
      include: { votos: true },
    });
    const repetido = cercanos.find(
      (r) => distanciaM(r, dto) <= RADIO_DUPLICADO_M,
    );
    if (repetido) {
      return { creado: false, reporte: publico(repetido, miembroId) };
    }

    const hoy = await tx.reporteVia.count({
      where: {
        autorId: miembroId,
        creadoEn: { gt: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      },
    });
    if (hoy >= MAXIMO_POR_DIA) {
      throw new HttpException(
        `Llegaste al máximo de ${MAXIMO_POR_DIA} reportes en 24 horas.`,
        429,
      );
    }

    const ahora = new Date();
    const nuevo = await tx.reporteVia.create({
      data: {
        autorId: miembroId,
        tipo,
        gravedad: tipo === 'excelente' ? null : dto.gravedad,
        lat: dto.lat,
        lon: dto.lon,
        comentario: dto.comentario?.trim() || null,
        fotoUrl: fotos?.fotoUrl ?? null,
        fotoMiniUrl: fotos?.fotoMiniUrl ?? null,
        creadoEn: ahora,
        renovadoEn: ahora,
        vigenteHasta: vigenteHasta(tipo, ahora),
        eventos: { create: { actorId: miembroId, accion: 'creado' } },
      },
      include: { votos: true },
    });
    return { creado: true, reporte: publico(nuevo, miembroId) };
  }

  // Toma la fila del reporte para que dos votos a la vez no se pisen.
  private async tomarVisible(tx: Prisma.TransactionClient, id: number) {
    await tx.$queryRaw`SELECT 1 FROM "ReporteVia" WHERE id = ${id} FOR UPDATE`;
    const reporte = await tx.reporteVia.findFirst({
      where: { id, ...this.visibles() },
      include: { votos: true },
    });
    if (!reporte) {
      throw new NotFoundException('Este reporte ya no está vigente.');
    }
    return reporte;
  }

  async confirmar(miembroId: number, id: number) {
    return this.prisma.$transaction(async (tx) => {
      const reporte = await this.tomarVisible(tx, id);
      if (reporte.autorId === miembroId) {
        throw new ForbiddenException('No puedes confirmar tu propio reporte.');
      }
      const voto = reporte.votos.find((v) => v.miembroId === miembroId);
      if (voto?.confirmoEn || voto?.yaNoEstaEn) {
        throw new ConflictException('Ya votaste este reporte.');
      }
      const ahora = new Date();
      await tx.votoReporte.upsert({
        where: { reporteId_miembroId: { reporteId: id, miembroId } },
        create: { reporteId: id, miembroId, confirmoEn: ahora },
        update: { confirmoEn: ahora },
      });
      const nuevo = await tx.reporteVia.update({
        where: { id },
        data: {
          estado: 'confirmado',
          renovadoEn: ahora,
          vigenteHasta: vigenteHasta(reporte.tipo as TipoReporte, ahora),
          eventos: { create: { actorId: miembroId, accion: 'confirmado' } },
        },
        include: { votos: true },
      });
      return { archivado: false, reporte: publico(nuevo, miembroId) };
    });
  }

  async yaNoEsta(miembroId: number, id: number) {
    return this.prisma.$transaction(async (tx) => {
      const reporte = await this.tomarVisible(tx, id);
      if (reporte.autorId === miembroId) {
        throw new ForbiddenException(
          'Es tu reporte: puedes retirarlo directamente.',
        );
      }
      const voto = reporte.votos.find((v) => v.miembroId === miembroId);
      if (voto?.yaNoEstaEn) {
        throw new ConflictException('Ya marcaste este reporte.');
      }
      const ahora = new Date();
      await tx.votoReporte.upsert({
        where: { reporteId_miembroId: { reporteId: id, miembroId } },
        create: { reporteId: id, miembroId, yaNoEstaEn: ahora },
        update: { yaNoEstaEn: ahora },
      });
      // Solo cuentan los votos posteriores a la última confirmación.
      const votos = await tx.votoReporte.count({
        where: { reporteId: id, yaNoEstaEn: { gte: reporte.renovadoEn } },
      });
      const archivado = votos >= VOTOS_PARA_ARCHIVAR;
      await tx.eventoReporte.create({
        data: { reporteId: id, actorId: miembroId, accion: 'ya_no_esta' },
      });
      const nuevo = await tx.reporteVia.update({
        where: { id },
        data: archivado
          ? {
              estado: 'archivado',
              causaArchivo: 'resuelto',
              eventos: {
                create: { accion: 'archivado', motivo: 'ya no está' },
              },
            }
          : {},
        include: { votos: true },
      });
      return { archivado, reporte: publico(nuevo, miembroId) };
    });
  }

  async ocultarParaMi(miembroId: number, id: number) {
    await this.buscar(id);
    const ahora = new Date();
    await this.prisma.votoReporte.upsert({
      where: { reporteId_miembroId: { reporteId: id, miembroId } },
      create: { reporteId: id, miembroId, ocultadoEn: ahora },
      update: { ocultadoEn: ahora },
    });
    return { ok: true };
  }

  async retirar(miembroId: number, id: number) {
    return this.prisma.$transaction(async (tx) => {
      const reporte = await this.tomarVisible(tx, id);
      if (reporte.autorId !== miembroId) {
        throw new ForbiddenException('Solo quien lo reportó puede retirarlo.');
      }
      await tx.reporteVia.update({
        where: { id },
        data: {
          estado: 'archivado',
          causaArchivo: 'autor',
          eventos: {
            create: {
              actorId: miembroId,
              accion: 'archivado',
              motivo: 'retirado por su autor',
            },
          },
        },
      });
      return { ok: true };
    });
  }

  async denunciar(miembroId: number, id: number, motivo: string) {
    const r = await this.buscar(id);
    if (r.autorId === miembroId) {
      throw new ForbiddenException('No puedes denunciar tu propio reporte.');
    }
    // Una por persona: lo garantiza la clave única.
    const creada = await this.prisma.denuncia.createMany({
      data: {
        contenidoTipo: TIPO_CONTENIDO,
        contenidoId: id,
        denuncianteId: miembroId,
        denunciadoId: r.autorId,
        motivo,
        copia: {
          tipo: r.tipo,
          gravedad: r.gravedad,
          comentario: r.comentario,
          lat: r.lat,
          lon: r.lon,
        },
      },
      skipDuplicates: true,
    });
    if (!creada.count) {
      throw new ConflictException('Ya denunciaste este reporte.');
    }
    await this.prisma.eventoReporte.create({
      data: {
        reporteId: id,
        actorId: miembroId,
        accion: 'denunciado',
        motivo,
      },
    });
    void this.avisarModeradores().catch((error) =>
      this.logger.warn(`No se pudo avisar a los moderadores: ${error}`),
    );
    return { ok: true };
  }

  private async avisarModeradores() {
    const admins = await this.prisma.miembro.findMany({
      where: { rol: 'admin', eliminadoEn: null },
      select: { id: true },
    });
    await this.push.enviarAMiembros(
      admins.map((a) => a.id),
      {
        titulo: 'Reporte del mapa por revisar',
        cuerpo: 'Hay un reporte denunciado esperando revisión.',
        url: '/admin',
        categoria: 'admin',
      },
    );
  }

  private async buscar(id: number) {
    const reporte = await this.prisma.reporteVia.findUnique({ where: { id } });
    if (!reporte) throw new NotFoundException('Reporte no encontrado.');
    return reporte;
  }

  // ---- Moderación (solo Admin) ----

  async colaModeracion() {
    const pendientes = await this.prisma.denuncia.findMany({
      where: { contenidoTipo: TIPO_CONTENIDO, estado: 'pendiente' },
      orderBy: { creadaEn: 'asc' },
    });
    const motivos = new Map<number, string[]>();
    for (const d of pendientes) {
      motivos.set(d.contenidoId, [
        ...(motivos.get(d.contenidoId) ?? []),
        d.motivo,
      ]);
    }
    const [denunciados, fuera] = await Promise.all([
      this.prisma.reporteVia.findMany({
        where: { id: { in: [...motivos.keys()] } },
        include: { votos: true },
      }),
      this.prisma.reporteVia.findMany({
        where: {
          OR: [
            { estado: { in: ['archivado', 'oculto'] } },
            // Vencidos que la tarea todavía no archivó.
            { vigenteHasta: { lte: new Date() } },
          ],
        },
        include: { votos: true },
        orderBy: { renovadoEn: 'desc' },
        take: 100,
      }),
    ]);
    const ficha = (r: Reporte) => {
      const vencido =
        ESTADOS_VISIBLES.includes(r.estado) && r.vigenteHasta <= new Date();
      return {
        id: r.id,
        tipo: r.tipo,
        gravedad: r.gravedad,
        lat: r.lat,
        lon: r.lon,
        comentario: r.comentario,
        fotoMini: r.fotoMiniUrl,
        foto: r.fotoUrl,
        estado: vencido ? 'archivado' : r.estado,
        causaArchivo: vencido ? 'vencido' : r.causaArchivo,
        confirmaciones: r.votos.filter((v) => v.confirmoEn).length,
        hace: hace(r.creadoEn),
        denuncias: motivos.get(r.id) ?? [],
      };
    };
    return {
      denunciados: denunciados
        .map(ficha)
        .sort((a, b) => b.denuncias.length - a.denuncias.length),
      archivados: fuera.filter((r) => !motivos.has(r.id)).map(ficha),
    };
  }

  async moderar(moderadorId: number, id: number, dto: ModerarReporteDto) {
    if (dto.accion === 'ocultar' && !dto.motivo?.trim()) {
      throw new BadRequestException('Escribe el motivo para ocultarlo.');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "ReporteVia" WHERE id = ${id} FOR UPDATE`;
      const reporte = await tx.reporteVia.findUnique({
        where: { id },
        include: { votos: true },
      });
      if (!reporte) throw new NotFoundException('Reporte no encontrado.');

      const ahora = new Date();
      let data: Prisma.ReporteViaUpdateInput = {};
      if (dto.accion === 'ocultar') {
        data = { estado: 'oculto', causaArchivo: 'moderacion' };
      } else if (dto.accion === 'restaurar') {
        data = {
          estado: reporte.votos.some((v) => v.confirmoEn)
            ? 'confirmado'
            : 'sin_confirmar',
          causaArchivo: null,
          renovadoEn: ahora,
          vigenteHasta: vigenteHasta(reporte.tipo as TipoReporte, ahora),
        };
      }
      const accion = {
        ocultar: 'ocultado',
        restaurar: 'restaurado',
        mantener: 'mantenido',
      }[dto.accion];
      await tx.reporteVia.update({
        where: { id },
        data: {
          ...data,
          eventos: {
            create: {
              actorId: moderadorId,
              accion,
              motivo: dto.motivo?.trim() || null,
            },
          },
        },
      });
      await tx.denuncia.updateMany({
        where: {
          contenidoTipo: TIPO_CONTENIDO,
          contenidoId: id,
          estado: 'pendiente',
        },
        data: {
          estado: 'resuelta',
          resueltaPorId: moderadorId,
          resolucion: accion,
          resueltaEn: ahora,
        },
      });
    });
    return { ok: true };
  }

  async autor(moderadorId: number, id: number) {
    const reporte = await this.buscar(id);
    const miembro = await this.prisma.miembro.findUnique({
      where: { id: reporte.autorId },
      select: { nombre: true, eliminadoEn: true },
    });
    // La consulta de identidad queda registrada.
    await this.prisma.eventoReporte.create({
      data: {
        reporteId: id,
        actorId: moderadorId,
        accion: 'autor_consultado',
      },
    });
    return {
      nombre:
        !miembro || miembro.eliminadoEn ? 'Usuario eliminado' : miembro.nombre,
    };
  }

  async historial(id: number) {
    await this.buscar(id);
    const eventos = await this.prisma.eventoReporte.findMany({
      where: { reporteId: id },
      orderBy: { id: 'asc' },
    });
    return eventos.map((e) => ({
      accion: e.accion,
      motivo: e.motivo,
      fecha: e.creadoEn,
      sistema: e.actorId === null,
    }));
  }

  // ---- Vencimiento ----

  // La consulta ya deja fuera los vencidos; esto los marca como archivados.
  async archivarVencidos() {
    const vencidos = await this.prisma.reporteVia.findMany({
      where: {
        estado: { in: ESTADOS_VISIBLES },
        vigenteHasta: { lte: new Date() },
      },
      select: { id: true },
    });
    let total = 0;
    for (const { id } of vencidos) {
      const { count } = await this.prisma.reporteVia.updateMany({
        // Se repite la condición: pudo renovarse entretanto.
        where: {
          id,
          estado: { in: ESTADOS_VISIBLES },
          vigenteHasta: { lte: new Date() },
        },
        data: { estado: 'archivado', causaArchivo: 'vencido' },
      });
      if (!count) continue;
      total += 1;
      await this.prisma.eventoReporte.create({
        data: { reporteId: id, accion: 'archivado', motivo: 'vencido' },
      });
    }
    return total;
  }

  // La foto se conserva DIAS_FOTO_TRAS_ARCHIVO días después de que el reporte
  // se archiva u oculta (así un moderador aún puede revisarla o restaurarlo con
  // ella). Pasado ese plazo se borra la foto; el reporte y su historial quedan.
  // Un reporte restaurado conserva su foto: cuenta desde el último cambio.
  async borrarFotosVencidas() {
    const limite = new Date(
      Date.now() - DIAS_FOTO_TRAS_ARCHIVO * 24 * 60 * 60 * 1000,
    );
    const candidatos = await this.prisma.reporteVia.findMany({
      where: {
        fotoUrl: { not: null },
        estado: { in: ['archivado', 'oculto'] },
      },
      select: {
        id: true,
        fotoUrl: true,
        fotoMiniUrl: true,
        eventos: {
          where: { accion: { in: ['archivado', 'ocultado', 'restaurado'] } },
          orderBy: { id: 'desc' },
          take: 1,
          select: { accion: true, creadoEn: true },
        },
      },
      take: 200,
    });
    let total = 0;
    for (const r of candidatos) {
      const ultimo = r.eventos[0];
      if (
        !ultimo ||
        ultimo.accion === 'restaurado' ||
        ultimo.creadoEn > limite
      ) {
        continue;
      }
      // Primero se quita la dirección del registro; luego el archivo, que solo
      // se borra si nadie más lo usa.
      const { count } = await this.prisma.reporteVia.updateMany({
        where: {
          id: r.id,
          fotoUrl: r.fotoUrl,
          estado: { in: ['archivado', 'oculto'] },
        },
        data: { fotoUrl: null, fotoMiniUrl: null },
      });
      if (!count) continue;
      total += 1;
      await this.prisma.eventoReporte.create({
        data: {
          reporteId: r.id,
          accion: 'foto_borrada',
          motivo: 'plazo cumplido',
        },
      });
      await borrarArchivoSiNadieLoUsa(this.prisma, r.fotoMiniUrl);
      await borrarArchivoSiNadieLoUsa(this.prisma, r.fotoUrl);
    }
    return total;
  }
}
