import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { ChatService } from '../chat/chat.service';
import { NotificacionesPushService } from '../notificaciones-push/notificaciones-push.service';
import {
  ADVERTENCIAS_ANTES_DE_SUSPENDER,
  MAX_DENUNCIAS_POR_DIA,
  MS_DIA,
  TIPO_CONTENIDO_CHAT,
  etiquetaDeMotivo,
  type Accion,
} from './reglas';
import { DenunciarMensajeDto, ModerarMensajeDto } from './dto/convivencia.dto';

const SALA_GRUPAL = 'grupal';

interface CopiaMensaje {
  texto: string;
  adjuntoTipo: string | null;
  adjuntoUrl: string | null;
  autorNombre: string;
  creadoEn: string;
  detalle?: string;
}

@Injectable()
export class ConvivenciaService {
  private readonly logger = new Logger(ConvivenciaService.name);

  constructor(
    private prisma: PrismaService,
    private auth: AuthService,
    private chat: ChatService,
    private push: NotificacionesPushService,
  ) {}

  // ---- Para toda persona ----

  async estado(miembroId: number) {
    const [miembro, pendiente] = await Promise.all([
      this.prisma.miembro.findUnique({
        where: { id: miembroId },
        select: { normasChatAceptadasEn: true },
      }),
      this.prisma.sancionConvivencia.findFirst({
        where: { miembroId, tipo: 'advertencia', vistaEn: null },
        orderBy: { creadaEn: 'desc' },
      }),
    ]);
    return {
      normasAceptadas: !!miembro?.normasChatAceptadasEn,
      advertenciaPendiente: pendiente
        ? {
            id: pendiente.id,
            numero: pendiente.numero ?? 1,
            limite: ADVERTENCIAS_ANTES_DE_SUSPENDER,
            motivo: etiquetaDeMotivo(pendiente.motivo),
            detalle: pendiente.detalle,
            creadaEn: pendiente.creadaEn,
          }
        : null,
    };
  }

  async aceptarNormas(miembroId: number) {
    await this.prisma.miembro.updateMany({
      where: { id: miembroId, normasChatAceptadasEn: null },
      data: { normasChatAceptadasEn: new Date() },
    });
    return { ok: true };
  }

  async marcarAdvertenciaVista(miembroId: number, id: number) {
    await this.prisma.sancionConvivencia.updateMany({
      where: { id, miembroId, tipo: 'advertencia', vistaEn: null },
      data: { vistaEn: new Date() },
    });
    return { ok: true };
  }

  async denunciar(miembroId: number, dto: DenunciarMensajeDto) {
    const detalle = dto.detalle?.trim() || undefined;
    if (dto.motivo === 'otro' && (!detalle || detalle.length < 3)) {
      throw new BadRequestException('Cuéntanos brevemente qué pasó.');
    }

    const mensaje = await this.prisma.mensajeChat.findUnique({
      where: { id: dto.mensajeId },
      include: {
        autor: {
          select: { id: true, nombre: true, rol: true, eliminadoEn: true },
        },
      },
    });
    if (!mensaje) throw new NotFoundException('Mensaje no encontrado.');
    if (mensaje.sala !== SALA_GRUPAL) {
      throw new BadRequestException(
        'Solo se pueden denunciar mensajes del chat grupal.',
      );
    }
    if (mensaje.autorId === miembroId) {
      throw new ForbiddenException('No puedes denunciar tu propio mensaje.');
    }
    if (mensaje.autor.rol === 'admin') {
      throw new ForbiddenException(
        'No se puede denunciar a un administrador desde aquí.',
      );
    }

    const hoy = await this.prisma.denuncia.count({
      where: {
        denuncianteId: miembroId,
        contenidoTipo: TIPO_CONTENIDO_CHAT,
        creadaEn: { gte: new Date(Date.now() - MS_DIA) },
      },
    });
    if (hoy >= MAX_DENUNCIAS_POR_DIA) {
      throw new HttpException(
        `Llegaste al máximo de ${MAX_DENUNCIAS_POR_DIA} denuncias en 24 horas.`,
        429,
      );
    }

    // Una por persona y por mensaje: lo garantiza la clave única.
    const creada = await this.prisma.denuncia.createMany({
      data: {
        contenidoTipo: TIPO_CONTENIDO_CHAT,
        contenidoId: mensaje.id,
        denuncianteId: miembroId,
        denunciadoId: mensaje.autorId,
        motivo: dto.motivo,
        copia: this.copiaDe(
          mensaje,
          detalle,
        ) as unknown as Prisma.InputJsonValue,
      },
      skipDuplicates: true,
    });
    if (!creada.count) {
      throw new ConflictException('Ya denunciaste este mensaje.');
    }

    void this.avisarModeradores().catch((error) =>
      this.logger.warn(`No se pudo avisar a los moderadores: ${error}`),
    );
    return { ok: true };
  }

  // ---- Moderación (solo Admin) ----

  async cola() {
    const pendientes = await this.prisma.denuncia.findMany({
      where: { contenidoTipo: TIPO_CONTENIDO_CHAT, estado: 'pendiente' },
      orderBy: { creadaEn: 'asc' },
    });
    if (pendientes.length === 0) return { pendientes: [] };

    const mensajeIds = [...new Set(pendientes.map((d) => d.contenidoId))];
    const autorIds = [...new Set(pendientes.map((d) => d.denunciadoId))];
    const denuncianteIds = [...new Set(pendientes.map((d) => d.denuncianteId))];

    const [mensajes, autores, denunciantes, descartadas, sanciones] =
      await Promise.all([
        this.prisma.mensajeChat.findMany({
          where: { id: { in: mensajeIds } },
          select: { id: true },
        }),
        this.prisma.miembro.findMany({
          where: { id: { in: autorIds } },
          select: {
            id: true,
            nombre: true,
            eliminadoEn: true,
            bloqueadoHasta: true,
          },
        }),
        this.prisma.miembro.findMany({
          where: { id: { in: denuncianteIds } },
          select: { id: true, nombre: true },
        }),
        this.prisma.denuncia.groupBy({
          by: ['denuncianteId'],
          where: {
            contenidoTipo: TIPO_CONTENIDO_CHAT,
            denuncianteId: { in: denuncianteIds },
            resolucion: 'descartar',
          },
          _count: { _all: true },
        }),
        this.prisma.sancionConvivencia.groupBy({
          by: ['miembroId', 'tipo'],
          where: { miembroId: { in: autorIds } },
          _count: { _all: true },
        }),
      ]);

    const existentes = new Set(mensajes.map((m) => m.id));
    const nombreAutor = new Map(autores.map((a) => [a.id, a]));
    const nombreDenunciante = new Map(
      denunciantes.map((d) => [d.id, d.nombre]),
    );
    const descartadasDe = new Map(
      descartadas.map((d) => [d.denuncianteId, d._count._all]),
    );
    const contar = (miembroId: number, tipo: string) =>
      sanciones.find((s) => s.miembroId === miembroId && s.tipo === tipo)
        ?._count._all ?? 0;

    const porMensaje = new Map<number, typeof pendientes>();
    for (const d of pendientes) {
      porMensaje.set(d.contenidoId, [
        ...(porMensaje.get(d.contenidoId) ?? []),
        d,
      ]);
    }

    const fichas = [...porMensaje.entries()].map(([mensajeId, ds]) => {
      const copia = ds[0].copia as unknown as CopiaMensaje;
      const autorId = ds[0].denunciadoId;
      const autor = nombreAutor.get(autorId);
      const suspendido =
        !!autor?.bloqueadoHasta && autor.bloqueadoHasta > new Date();
      return {
        mensajeId,
        autorId,
        autorNombre: autor?.nombre ?? copia.autorNombre,
        autorEliminado: !!autor?.eliminadoEn,
        autorSuspendido: suspendido,
        texto: copia.texto,
        adjuntoTipo: copia.adjuntoTipo,
        adjuntoUrl: copia.adjuntoUrl,
        mensajeExiste: existentes.has(mensajeId),
        creadoEn: copia.creadoEn,
        historial: {
          advertencias: contar(autorId, 'advertencia'),
          suspensiones: contar(autorId, 'suspension'),
        },
        denuncias: ds.map((d) => ({
          id: d.id,
          motivo: d.motivo,
          etiqueta: etiquetaDeMotivo(d.motivo),
          detalle: (d.copia as unknown as CopiaMensaje).detalle ?? null,
          denunciante: nombreDenunciante.get(d.denuncianteId) ?? 'Alguien',
          descartadasAntes: descartadasDe.get(d.denuncianteId) ?? 0,
          creadaEn: d.creadaEn,
        })),
      };
    });

    // Primero lo que más personas denunciaron; a igualdad, lo más antiguo.
    fichas.sort(
      (a, b) =>
        b.denuncias.length - a.denuncias.length ||
        a.denuncias[0].creadaEn.getTime() - b.denuncias[0].creadaEn.getTime(),
    );
    return { pendientes: fichas };
  }

  // Un moderador actúa sobre un mensaje del grupal: tenga o no denuncias.
  async moderar(
    moderadorId: number,
    mensajeId: number,
    dto: ModerarMensajeDto,
  ) {
    const accion = dto.accion as Accion;
    const detalle = dto.detalle?.trim() || undefined;
    const sanciona =
      accion === 'advertir' || accion === 'suspender' || accion === 'eliminar';
    if (sanciona && !dto.motivo) {
      throw new BadRequestException('Elige el motivo.');
    }
    if (dto.motivo === 'otro' && sanciona && (!detalle || detalle.length < 3)) {
      throw new BadRequestException('Cuenta brevemente qué pasó.');
    }
    if (accion === 'suspender' && !dto.dias) {
      throw new BadRequestException('Elige por cuántos días.');
    }

    const pendientes = await this.prisma.denuncia.findMany({
      where: {
        contenidoTipo: TIPO_CONTENIDO_CHAT,
        contenidoId: mensajeId,
        estado: 'pendiente',
      },
    });
    const mensaje = await this.prisma.mensajeChat.findUnique({
      where: { id: mensajeId },
      include: {
        autor: {
          select: { id: true, nombre: true, rol: true, eliminadoEn: true },
        },
      },
    });
    if (!mensaje && pendientes.length === 0) {
      throw new NotFoundException('Mensaje no encontrado.');
    }
    if (mensaje && mensaje.sala !== SALA_GRUPAL) {
      throw new BadRequestException('Solo se modera el chat grupal.');
    }

    const autorId = mensaje?.autorId ?? pendientes[0].denunciadoId;
    const copia: CopiaMensaje = mensaje
      ? this.copiaDe(mensaje, detalle)
      : (pendientes[0].copia as unknown as CopiaMensaje);

    if (sanciona) {
      const autor =
        mensaje?.autor ??
        (await this.prisma.miembro.findUnique({
          where: { id: autorId },
          select: { id: true, nombre: true, rol: true, eliminadoEn: true },
        }));
      if (!autor || autor.eliminadoEn) {
        throw new BadRequestException('Esa cuenta ya fue eliminada.');
      }
      if (autor.rol === 'admin') {
        throw new ForbiddenException(
          'No se puede sancionar a un administrador.',
        );
      }
      await this.sancionar(moderadorId, autorId, accion, dto, detalle, copia);
    }

    if (dto.borrarMensaje || accion === 'solo_borrar') {
      if (mensaje) {
        try {
          await this.chat.eliminarMensaje(
            mensajeId,
            moderadorId,
            'todos',
            true,
          );
        } catch (error) {
          // Ya lo borró alguien: no impide el resto.
          if (!(error instanceof NotFoundException)) throw error;
        }
      }
    }

    if (pendientes.length > 0) {
      await this.prisma.denuncia.updateMany({
        where: {
          contenidoTipo: TIPO_CONTENIDO_CHAT,
          contenidoId: mensajeId,
          estado: 'pendiente',
        },
        data: {
          estado: 'resuelta',
          resueltaPorId: moderadorId,
          resolucion: accion,
          resueltaEn: new Date(),
        },
      });
    }
    return { ok: true };
  }

  async historial(miembroId: number) {
    const sanciones = await this.prisma.sancionConvivencia.findMany({
      where: { miembroId },
      orderBy: { creadaEn: 'desc' },
      take: 50,
    });
    return {
      advertencias: sanciones.filter((s) => s.tipo === 'advertencia').length,
      suspensiones: sanciones.filter((s) => s.tipo === 'suspension').length,
      sanciones: sanciones.map((s) => ({
        id: s.id,
        tipo: s.tipo,
        numero: s.numero,
        motivo: etiquetaDeMotivo(s.motivo),
        detalle: s.detalle,
        dias: s.dias,
        creadaEn: s.creadaEn,
      })),
    };
  }

  // ---- Internos ----

  private async sancionar(
    moderadorId: number,
    miembroId: number,
    accion: 'advertir' | 'suspender' | 'eliminar',
    dto: ModerarMensajeDto,
    detalle: string | undefined,
    copia: CopiaMensaje,
  ) {
    const motivo = dto.motivo as string;
    const etiqueta = etiquetaDeMotivo(motivo);
    const tipo = {
      advertir: 'advertencia',
      suspender: 'suspension',
      eliminar: 'eliminacion',
    }[accion];

    const numero =
      accion === 'advertir'
        ? (await this.prisma.sancionConvivencia.count({
            where: { miembroId, tipo: 'advertencia' },
          })) + 1
        : null;

    // Se anota primero (con la copia del mensaje) y, si el efecto falla, se
    // retira la anotación: el historial nunca dice algo que no ocurrió.
    const registro = await this.prisma.sancionConvivencia.create({
      data: {
        miembroId,
        tipo,
        numero,
        motivo,
        detalle: detalle ?? null,
        dias: accion === 'suspender' ? (dto.dias ?? null) : null,
        copia: copia as unknown as Prisma.InputJsonValue,
        moderadorId,
      },
    });

    try {
      if (accion === 'suspender') {
        await this.auth.bloquearMiembro(
          miembroId,
          dto.dias as number,
          `Convivencia en el chat grupal: ${etiqueta}`,
        );
      } else if (accion === 'eliminar') {
        await this.auth.eliminarMiembro(miembroId);
      }
    } catch (error) {
      await this.prisma.sancionConvivencia.delete({
        where: { id: registro.id },
      });
      throw error;
    }

    if (accion === 'advertir') {
      void this.push
        .enviarAMiembros([miembroId], {
          titulo: 'Advertencia del equipo',
          cuerpo: `Un mensaje tuyo en el chat grupal no cumple las normas: ${etiqueta}.`,
          url: '/chat/grupal',
          categoria: 'seguridad',
        })
        .catch((error) =>
          this.logger.warn(`No se pudo avisar de la advertencia: ${error}`),
        );
    }
  }

  private copiaDe(
    mensaje: {
      texto: string;
      adjuntoTipo: string | null;
      adjuntoUrl: string | null;
      createdAt: Date;
      autor: { nombre: string };
    },
    detalle?: string,
  ): CopiaMensaje {
    return {
      texto: mensaje.texto,
      adjuntoTipo: mensaje.adjuntoTipo,
      adjuntoUrl: mensaje.adjuntoUrl,
      autorNombre: mensaje.autor.nombre,
      creadoEn: mensaje.createdAt.toISOString(),
      ...(detalle ? { detalle } : {}),
    };
  }

  private async avisarModeradores() {
    const admins = await this.prisma.miembro.findMany({
      where: { rol: 'admin', eliminadoEn: null },
      select: { id: true },
    });
    await this.push.enviarAMiembros(
      admins.map((a) => a.id),
      {
        titulo: 'Denuncia del chat grupal',
        cuerpo: 'Hay un mensaje denunciado esperando revisión.',
        url: '/admin?ver=chat',
        categoria: 'admin',
      },
    );
  }
}
