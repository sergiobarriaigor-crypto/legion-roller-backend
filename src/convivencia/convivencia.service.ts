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
import { PostsService } from '../posts/posts.service';
import { HistoriasService } from '../historias/historias.service';
import {
  ADVERTENCIAS_ANTES_DE_SUSPENDER,
  ETIQUETA_TIPO_CONTENIDO,
  MAX_DENUNCIAS_POR_DIA,
  MS_DIA,
  TIPOS_CONTENIDO_USUARIO,
  TIPO_CONTENIDO_CHAT,
  etiquetaDeMotivo,
  type Accion,
  type TipoContenidoUsuario,
} from './reglas';
import {
  DenunciarContenidoDto,
  DenunciarMensajeDto,
  ModerarMensajeDto,
} from './dto/convivencia.dto';

const SALA_GRUPAL = 'grupal';

interface CopiaMensaje {
  texto: string;
  adjuntoTipo: string | null;
  adjuntoUrl: string | null;
  autorNombre: string;
  creadoEn: string;
  detalle?: string;
  // Solo en denuncias de comentarios: dónde estaba, para poder ocultarlo.
  postId?: number;
  historiaId?: number;
}

// Textos de la sanción según dónde ocurrió (chat grupal o contenido).
interface DondeSanciona {
  suspension: string;
  advertencia: string;
  url: string;
}
const EN_CHAT_GRUPAL: DondeSanciona = {
  suspension: 'Convivencia en el chat grupal',
  advertencia: 'Un mensaje tuyo en el chat grupal no cumple las normas',
  url: '/chat/grupal',
};

@Injectable()
export class ConvivenciaService {
  private readonly logger = new Logger(ConvivenciaService.name);

  constructor(
    private prisma: PrismaService,
    private auth: AuthService,
    private chat: ChatService,
    private push: NotificacionesPushService,
    private posts: PostsService,
    private historias: HistoriasService,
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
    donde: DondeSanciona = EN_CHAT_GRUPAL,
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
          `${donde.suspension}: ${etiqueta}`,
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
          cuerpo: `${donde.advertencia}: ${etiqueta}.`,
          url: donde.url,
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

  private async avisarModeradores(
    aviso: { titulo: string; cuerpo: string; url: string } = {
      titulo: 'Denuncia del chat grupal',
      cuerpo: 'Hay un mensaje denunciado esperando revisión.',
      url: '/admin?ver=chat',
    },
  ) {
    const admins = await this.prisma.miembro.findMany({
      where: { rol: 'admin', eliminadoEn: null },
      select: { id: true },
    });
    await this.push.enviarAMiembros(
      admins.map((a) => a.id),
      { ...aviso, categoria: 'admin' },
    );
  }

  // ---- Denuncias de publicaciones, comentarios, historias y perfiles ----

  // Copia de lo denunciado (para que la cola siga sirviendo aunque se borre) y
  // quién es su autora. Lanza NotFound si ya no existe.
  private async resolverContenido(
    tipo: TipoContenidoUsuario,
    id: number,
  ): Promise<{
    autor: {
      id: number;
      nombre: string;
      rol: string;
      eliminadoEn: Date | null;
    };
    copia: CopiaMensaje;
  }> {
    const autorSel = {
      select: { id: true, nombre: true, rol: true, eliminadoEn: true },
    } as const;
    const base = (texto: string, creado: Date, nombre: string) => ({
      texto,
      adjuntoTipo: null as string | null,
      adjuntoUrl: null as string | null,
      autorNombre: nombre,
      creadoEn: creado.toISOString(),
    });
    const noExiste = () => new NotFoundException('Eso ya no está disponible.');

    if (tipo === 'post') {
      const p = await this.prisma.post.findUnique({
        where: { id },
        include: { autor: autorSel },
      });
      if (!p) throw noExiste();
      const fotos = p.fotos ? (JSON.parse(p.fotos) as string[]) : [];
      const titulo = [p.titulo, p.resena].filter(Boolean).join(' — ');
      return {
        autor: p.autor,
        copia: {
          ...base(titulo, p.createdAt, p.autor.nombre),
          adjuntoTipo: p.tipo,
          adjuntoUrl: p.videoUrl ?? fotos[0] ?? null,
        },
      };
    }
    if (tipo === 'comentario_post') {
      const c = await this.prisma.comentarioPost.findUnique({
        where: { id },
        include: { autor: autorSel },
      });
      if (!c) throw noExiste();
      return {
        autor: c.autor,
        copia: {
          ...base(c.texto, c.createdAt, c.autor.nombre),
          postId: c.postId,
        },
      };
    }
    if (tipo === 'historia') {
      const h = await this.prisma.historia.findUnique({
        where: { id },
        include: { autor: autorSel },
      });
      if (!h) throw noExiste();
      return {
        autor: h.autor,
        copia: {
          ...base(h.texto ?? '', h.createdAt, h.autor.nombre),
          adjuntoTipo: h.tipo,
          adjuntoUrl: h.mediaUrl,
        },
      };
    }
    if (tipo === 'comentario_historia') {
      const c = await this.prisma.comentarioHistoria.findUnique({
        where: { id },
        include: { autor: autorSel },
      });
      if (!c) throw noExiste();
      return {
        autor: c.autor,
        copia: {
          ...base(c.texto, c.createdAt, c.autor.nombre),
          historiaId: c.historiaId,
        },
      };
    }
    const m = await this.prisma.miembro.findUnique({
      where: { id },
      select: {
        id: true,
        nombre: true,
        rol: true,
        eliminadoEn: true,
        ciudad: true,
        fotoUrl: true,
        createdAt: true,
      },
    });
    if (!m || m.eliminadoEn) throw noExiste();
    return {
      autor: m,
      copia: {
        ...base(
          [m.nombre, m.ciudad].filter(Boolean).join(' · '),
          m.createdAt,
          m.nombre,
        ),
        adjuntoTipo: m.fotoUrl ? 'foto' : null,
        adjuntoUrl: m.fotoUrl,
      },
    };
  }

  async denunciarContenido(miembroId: number, dto: DenunciarContenidoDto) {
    const tipo = dto.tipo as TipoContenidoUsuario;
    if (!TIPOS_CONTENIDO_USUARIO.includes(tipo)) {
      throw new BadRequestException('No se puede denunciar eso.');
    }
    const detalle = dto.detalle?.trim() || undefined;
    if (dto.motivo === 'otro' && (!detalle || detalle.length < 3)) {
      throw new BadRequestException('Cuéntanos brevemente qué pasó.');
    }

    const { autor, copia } = await this.resolverContenido(
      tipo,
      dto.contenidoId,
    );
    if (autor.id === miembroId) {
      throw new ForbiddenException('No puedes denunciar tu propio contenido.');
    }
    if (autor.rol === 'admin') {
      throw new ForbiddenException(
        'No se puede denunciar a un administrador desde aquí.',
      );
    }

    // El tope de 24 h cuenta TODAS las denuncias de la persona (chat y contenido).
    const hoy = await this.prisma.denuncia.count({
      where: {
        denuncianteId: miembroId,
        creadaEn: { gte: new Date(Date.now() - MS_DIA) },
      },
    });
    if (hoy >= MAX_DENUNCIAS_POR_DIA) {
      throw new HttpException(
        `Llegaste al máximo de ${MAX_DENUNCIAS_POR_DIA} denuncias en 24 horas.`,
        429,
      );
    }

    // Una por persona y por contenido: lo garantiza la clave única.
    const creada = await this.prisma.denuncia.createMany({
      data: {
        contenidoTipo: tipo,
        contenidoId: dto.contenidoId,
        denuncianteId: miembroId,
        denunciadoId: autor.id,
        motivo: dto.motivo,
        copia: {
          ...copia,
          ...(detalle ? { detalle } : {}),
        },
      },
      skipDuplicates: true,
    });
    if (!creada.count) {
      throw new ConflictException('Ya denunciaste esto.');
    }

    void this.avisarModeradores({
      titulo: 'Denuncia de contenido',
      cuerpo: `Hay una denuncia esperando revisión: ${ETIQUETA_TIPO_CONTENIDO[tipo].toLowerCase()}.`,
      url: '/admin?ver=contenido',
    }).catch((error) =>
      this.logger.warn(`No se pudo avisar a los moderadores: ${error}`),
    );
    return { ok: true };
  }

  // Cola de denuncias de contenido (Admin): una ficha por contenido denunciado.
  async colaContenido() {
    const pendientes = await this.prisma.denuncia.findMany({
      where: {
        contenidoTipo: { in: [...TIPOS_CONTENIDO_USUARIO] },
        estado: 'pendiente',
      },
      orderBy: { creadaEn: 'asc' },
    });
    if (pendientes.length === 0) return { pendientes: [] };

    const autorIds = [...new Set(pendientes.map((d) => d.denunciadoId))];
    const denuncianteIds = [...new Set(pendientes.map((d) => d.denuncianteId))];
    const idsDe = (t: TipoContenidoUsuario) => [
      ...new Set(
        pendientes
          .filter((d) => d.contenidoTipo === t)
          .map((d) => d.contenidoId),
      ),
    ];

    const [autores, denunciantes, sanciones, posts, cPosts, hist, cHist] =
      await Promise.all([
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
        this.prisma.sancionConvivencia.groupBy({
          by: ['miembroId', 'tipo'],
          where: { miembroId: { in: autorIds } },
          _count: { _all: true },
        }),
        this.prisma.post.findMany({
          where: { id: { in: idsDe('post') } },
          select: { id: true },
        }),
        this.prisma.comentarioPost.findMany({
          where: { id: { in: idsDe('comentario_post') } },
          select: { id: true },
        }),
        this.prisma.historia.findMany({
          where: { id: { in: idsDe('historia') } },
          select: { id: true },
        }),
        this.prisma.comentarioHistoria.findMany({
          where: { id: { in: idsDe('comentario_historia') } },
          select: { id: true },
        }),
      ]);

    const existen: Record<string, Set<number>> = {
      post: new Set(posts.map((x) => x.id)),
      comentario_post: new Set(cPosts.map((x) => x.id)),
      historia: new Set(hist.map((x) => x.id)),
      comentario_historia: new Set(cHist.map((x) => x.id)),
    };
    const autorPorId = new Map(autores.map((a) => [a.id, a]));
    const nombreDenunciante = new Map(
      denunciantes.map((d) => [d.id, d.nombre]),
    );
    const contar = (miembroId: number, tipo: string) =>
      sanciones.find((s) => s.miembroId === miembroId && s.tipo === tipo)
        ?._count._all ?? 0;

    const grupos = new Map<string, typeof pendientes>();
    for (const d of pendientes) {
      const clave = `${d.contenidoTipo}:${d.contenidoId}`;
      grupos.set(clave, [...(grupos.get(clave) ?? []), d]);
    }

    const fichas = [...grupos.values()].map((ds) => {
      const tipo = ds[0].contenidoTipo as TipoContenidoUsuario;
      const copia = ds[0].copia as unknown as CopiaMensaje;
      const autorId = ds[0].denunciadoId;
      const autor = autorPorId.get(autorId);
      return {
        tipo,
        etiquetaTipo: ETIQUETA_TIPO_CONTENIDO[tipo],
        contenidoId: ds[0].contenidoId,
        autorId,
        autorNombre: autor?.nombre ?? copia.autorNombre,
        autorEliminado: !!autor?.eliminadoEn,
        autorSuspendido:
          !!autor?.bloqueadoHasta && autor.bloqueadoHasta > new Date(),
        texto: copia.texto,
        adjuntoTipo: copia.adjuntoTipo,
        adjuntoUrl: copia.adjuntoUrl,
        // Un perfil no se "oculta": solo se puede sancionar a la persona.
        contenidoExiste:
          tipo === 'perfil'
            ? !!autor && !autor.eliminadoEn
            : (existen[tipo]?.has(ds[0].contenidoId) ?? false),
        puedeOcultar: tipo !== 'perfil',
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
          creadaEn: d.creadaEn,
        })),
      };
    });

    fichas.sort(
      (a, b) =>
        b.denuncias.length - a.denuncias.length ||
        a.denuncias[0].creadaEn.getTime() - b.denuncias[0].creadaEn.getTime(),
    );
    return { pendientes: fichas };
  }

  // Un moderador resuelve una denuncia de contenido: descartar, ocultar el
  // contenido (se borra), advertir, suspender o eliminar la cuenta.
  async moderarContenido(
    moderadorId: number,
    tipoTexto: string,
    contenidoId: number,
    dto: ModerarMensajeDto,
  ) {
    const tipo = tipoTexto as TipoContenidoUsuario;
    if (!TIPOS_CONTENIDO_USUARIO.includes(tipo)) {
      throw new BadRequestException('Tipo de contenido no válido.');
    }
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
      where: { contenidoTipo: tipo, contenidoId, estado: 'pendiente' },
    });
    if (pendientes.length === 0) {
      throw new NotFoundException('No hay denuncias pendientes de esto.');
    }
    const autorId = pendientes[0].denunciadoId;
    const copia = pendientes[0].copia as unknown as CopiaMensaje;

    if (sanciona) {
      const autor = await this.prisma.miembro.findUnique({
        where: { id: autorId },
        select: { id: true, rol: true, eliminadoEn: true },
      });
      if (!autor || autor.eliminadoEn) {
        throw new BadRequestException('Esa cuenta ya fue eliminada.');
      }
      if (autor.rol === 'admin') {
        throw new ForbiddenException(
          'No se puede sancionar a un administrador.',
        );
      }
      await this.sancionar(moderadorId, autorId, accion, dto, detalle, copia, {
        suspension: 'Convivencia en la comunidad',
        advertencia: 'Algo que publicaste no cumple las normas',
        url: '/comunidad',
      });
    }

    if ((dto.borrarMensaje || accion === 'solo_borrar') && tipo !== 'perfil') {
      try {
        await this.ocultarContenido(moderadorId, tipo, contenidoId, copia);
      } catch (error) {
        // Ya lo borró alguien: no impide el resto.
        if (!(error instanceof NotFoundException)) throw error;
      }
    }

    await this.prisma.denuncia.updateMany({
      where: { contenidoTipo: tipo, contenidoId, estado: 'pendiente' },
      data: {
        estado: 'resuelta',
        resueltaPorId: moderadorId,
        resolucion: accion,
        resueltaEn: new Date(),
      },
    });
    return { ok: true };
  }

  private async ocultarContenido(
    moderadorId: number,
    tipo: TipoContenidoUsuario,
    contenidoId: number,
    copia: CopiaMensaje,
  ) {
    if (tipo === 'post') {
      await this.posts.eliminar(contenidoId, moderadorId, 'admin');
    } else if (tipo === 'comentario_post' && copia.postId) {
      await this.posts.eliminarComentario(
        copia.postId,
        contenidoId,
        moderadorId,
        'admin',
      );
    } else if (tipo === 'historia') {
      await this.historias.eliminar(contenidoId, moderadorId, 'admin');
    } else if (tipo === 'comentario_historia' && copia.historiaId) {
      await this.historias.eliminarComentario(
        copia.historiaId,
        contenidoId,
        moderadorId,
        'admin',
      );
    }
  }
}
