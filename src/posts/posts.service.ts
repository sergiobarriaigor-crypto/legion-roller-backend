import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ChatService } from '../chat/chat.service';
import { BloqueosService } from '../bloqueos/bloqueos.service';
import { NotificacionesPushService } from '../notificaciones-push/notificaciones-push.service';
import {
  RegistroMeGusta,
  textoMeGusta,
} from '../notificaciones-push/avisos-me-gusta';
import { CrearPostDto } from './dto/crear-post.dto';
import { ActualizarPostDto } from './dto/actualizar-post.dto';
import {
  borrarArchivoSiNadieLoUsa,
  publicarConArchivos,
} from '../common/archivos-en-uso';
import {
  MAX_CARRUSELES_ACTIVOS,
  guardarEtiquetas,
  leerEtiquetas,
  problemaDeCarrusel,
  problemaDeEtiquetas,
} from './carrusel';
import { EtiquetaPostDto } from './dto/etiqueta-post.dto';

const DIAS_VIGENCIA_POST = 7;
const MAX_FOTOS_POR_POST = 3;
const MS_POR_DIA = 24 * 60 * 60 * 1000;
const MAX_DESTINATARIOS_COMPARTIR = 5;
const LARGO_PREVIA_PUSH = 80;

@Injectable()
export class PostsService {
  private meGustaAvisados = new RegistroMeGusta();

  constructor(
    private prisma: PrismaService,
    private chat: ChatService,
    private notificacionesPushService: NotificacionesPushService,
    private bloqueos: BloqueosService,
  ) {}

  async listar(autorId?: number, miembroIdActual?: number) {
    const limite = new Date(Date.now() - DIAS_VIGENCIA_POST * MS_POR_DIA);

    // Personas bloqueadas (en cualquier sentido): su contenido no se ve.
    const ocultos = await this.bloqueos.ocultosPara(miembroIdActual);
    if (autorId && ocultos.includes(autorId)) return [];

    const posts = await this.prisma.post.findMany({
      where: {
        createdAt: { gte: limite },
        ...(autorId ? { autorId } : {}),
        ...(ocultos.length > 0 && !autorId
          ? { autorId: { notIn: ocultos } }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      include: {
        autor: { select: { id: true, nombre: true, fotoUrl: true } },
        reacciones: true,
        _count: { select: { comentarios: true } },
      },
    });

    // Nombres de las personas etiquetadas, con una sola consulta para toda la lista.
    const etiquetasPorPost = new Map(
      posts.map((p) => [p.id, leerEtiquetas(p.etiquetas)]),
    );
    const idsEtiquetados = [
      ...new Set([...etiquetasPorPost.values()].flat().map((e) => e.m)),
    ];
    const nombres = new Map(
      (idsEtiquetados.length > 0
        ? await this.prisma.miembro.findMany({
            where: { id: { in: idsEtiquetados } },
            select: { id: true, nombre: true },
          })
        : []
      ).map((m) => [m.id, m.nombre]),
    );

    return posts.map((p) => {
      const venceEn = new Date(
        p.createdAt.getTime() + DIAS_VIGENCIA_POST * MS_POR_DIA,
      );
      const diasRestantes = Math.max(
        0,
        Math.ceil((venceEn.getTime() - Date.now()) / MS_POR_DIA),
      );

      return {
        id: p.id,
        autorId: p.autorId,
        autorNombre: p.autor.nombre,
        autorFotoUrl: p.autor.fotoUrl,
        titulo: p.titulo,
        resena: p.resena,
        ubicacion: p.ubicacion,
        tipo: p.tipo as 'foto' | 'video' | 'carrusel',
        fotos: p.fotos ? (JSON.parse(p.fotos) as string[]) : [],
        videoUrl: p.videoUrl,
        musicaId: p.musicaId,
        musicaInicioSeg: p.musicaInicioSeg,
        etiquetas: (etiquetasPorPost.get(p.id) ?? []).flatMap((e) => {
          const nombre = nombres.get(e.m);
          return nombre
            ? [{ indice: e.i, miembroId: e.m, nombre, x: e.x, y: e.y }]
            : [];
        }),
        createdAt: p.createdAt,
        diasRestantes,
        reaccionesCount: p.reacciones.length,
        comentariosCount: p._count.comentarios,
      };
    });
  }

  async misReacciones(miembroId: number) {
    const reacciones = await this.prisma.reaccionPost.findMany({
      where: { miembroId },
      select: { postId: true },
    });
    return reacciones.map((r) => r.postId);
  }

  // Cada persona puede tener un solo carrusel dentro de los días de vigencia.
  // Contar y crear van bajo un cerrojo por persona: dos pedidos a la vez no
  // pueden dejar dos carruseles.
  // Revisa las etiquetas de un carrusel: que alcancen los elementos y que cada
  // persona exista.
  private async validarEtiquetas(
    etiquetas: EtiquetaPostDto[],
    cantidadElementos: number,
  ) {
    const problema = problemaDeEtiquetas(etiquetas, cantidadElementos);
    if (problema) throw new ConflictException(problema);
    const ids = [...new Set(etiquetas.map((e) => e.miembroId))];
    if (ids.length === 0) return;
    const existen = await this.prisma.miembro.count({
      where: { id: { in: ids } },
    });
    if (existen !== ids.length) {
      throw new ConflictException('Una de las personas etiquetadas no existe.');
    }
  }

  private async crearCarrusel(
    autorId: number,
    datos: Omit<CrearPostDto, 'fotos' | 'tipo' | 'videoUrl'>,
    fotos: string[],
    videoUrl: string | undefined,
  ) {
    if (videoUrl) {
      throw new ConflictException(
        'Un carrusel guarda sus videos junto a las fotos.',
      );
    }
    const problema = problemaDeCarrusel(fotos);
    if (problema) throw new ConflictException(problema);
    const { etiquetas, musicaId, musicaInicioSeg, ...resto } = datos;
    await this.validarEtiquetas(etiquetas ?? [], fotos.length);
    return publicarConArchivos(
      this.prisma,
      { urls: fotos, dueno: autorId },
      async (db) => {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`carrusel:${autorId}`}, 0))`;
        const activos = await db.post.count({
          where: {
            autorId,
            tipo: 'carrusel',
            createdAt: {
              gte: new Date(Date.now() - DIAS_VIGENCIA_POST * MS_POR_DIA),
            },
          },
        });
        if (activos >= MAX_CARRUSELES_ACTIVOS) {
          throw new ConflictException(
            'Ya tienes un carrusel activo. Edítalo para cambiar sus fotos y videos.',
          );
        }
        return db.post.create({
          data: {
            ...resto,
            autorId,
            tipo: 'carrusel',
            fotos: JSON.stringify(fotos),
            musicaId: musicaId ?? null,
            musicaInicioSeg: musicaId ? (musicaInicioSeg ?? 0) : null,
            etiquetas: guardarEtiquetas(etiquetas ?? []),
          },
        });
      },
    );
  }

  crear(autorId: number, dto: CrearPostDto) {
    const { fotos, tipo, videoUrl, ...resto } = dto;
    if (tipo === 'carrusel') {
      return this.crearCarrusel(autorId, resto, fotos ?? [], videoUrl);
    }
    if (resto.musicaId || (resto.etiquetas?.length ?? 0) > 0) {
      throw new ConflictException(
        'Solo el carrusel admite música y etiquetas.',
      );
    }
    if (fotos && fotos.length > MAX_FOTOS_POR_POST) {
      throw new ConflictException(
        `Cada publicación admite un máximo de ${MAX_FOTOS_POR_POST} fotografías.`,
      );
    }
    const urls = tipo === 'video' ? [videoUrl] : (fotos ?? []);
    return publicarConArchivos(this.prisma, { urls, dueno: autorId }, (db) =>
      db.post.create({
        data: {
          titulo: resto.titulo,
          resena: resto.resena,
          ubicacion: resto.ubicacion,
          autorId,
          tipo: tipo ?? 'foto',
          fotos:
            tipo === 'video'
              ? undefined
              : fotos && fotos.length > 0
                ? JSON.stringify(fotos)
                : undefined,
          videoUrl: tipo === 'video' ? videoUrl : undefined,
        },
      }),
    );
  }

  async actualizar(id: number, autorId: number, dto: ActualizarPostDto) {
    const post = await this.obtenerOFallar(id);
    if (post.autorId !== autorId) {
      throw new ForbiddenException('Solo puedes editar tus propios posts');
    }
    const {
      fotos,
      tipo,
      videoUrl,
      etiquetas,
      musicaId,
      musicaInicioSeg,
      ...resto
    } = dto;
    const esCarrusel = post.tipo === 'carrusel';
    if (
      (tipo ?? post.tipo) !== post.tipo &&
      (tipo === 'carrusel' || esCarrusel)
    ) {
      throw new ConflictException(
        'Una publicación no se puede convertir en carrusel ni al revés.',
      );
    }
    if (esCarrusel) {
      if (videoUrl) {
        throw new ConflictException(
          'Un carrusel guarda sus videos junto a las fotos.',
        );
      }
      const problema = fotos ? problemaDeCarrusel(fotos) : null;
      if (problema) throw new ConflictException(problema);
      if (etiquetas) {
        const cantidad = fotos
          ? fotos.length
          : (JSON.parse(post.fotos ?? '[]') as string[]).length;
        await this.validarEtiquetas(etiquetas, cantidad);
      }
    } else {
      if (musicaId || (etiquetas?.length ?? 0) > 0) {
        throw new ConflictException(
          'Solo el carrusel admite música y etiquetas.',
        );
      }
      if (fotos && fotos.length > MAX_FOTOS_POR_POST) {
        throw new ConflictException(
          `Cada publicación admite un máximo de ${MAX_FOTOS_POR_POST} fotografías.`,
        );
      }
    }
    const antes = this.urlsArchivosPost(post);
    const editada = await publicarConArchivos(
      this.prisma,
      {
        urls: [...(fotos ?? []), videoUrl],
        dueno: autorId,
        actuales: async (db) => {
          const vigente = await db.post.findUnique({ where: { id } });
          if (!vigente) throw new NotFoundException('Post no encontrado');
          return this.urlsArchivosPost(vigente);
        },
      },
      (db) =>
        db.post.update({
          where: { id },
          data: {
            ...resto,
            ...(tipo ? { tipo } : {}),
            ...(fotos ? { fotos: JSON.stringify(fotos) } : {}),
            ...(videoUrl ? { videoUrl } : {}),
            ...(esCarrusel && musicaId !== undefined
              ? {
                  musicaId,
                  musicaInicioSeg: musicaId ? (musicaInicioSeg ?? 0) : null,
                }
              : {}),
            ...(esCarrusel && etiquetas !== undefined
              ? { etiquetas: guardarEtiquetas(etiquetas) }
              : {}),
          },
        }),
    );
    // Lo que se quitó al editar libera su espacio (si nadie más lo usa). La
    // fecha de creación no se toca: editar no reinicia los días de vigencia.
    const quedan = new Set(this.urlsArchivosPost(editada));
    for (const url of antes) {
      if (!quedan.has(url)) await borrarArchivoSiNadieLoUsa(this.prisma, url);
    }
    return editada;
  }

  // fotos es un JSON array de URLs (hasta MAX_FOTOS_POR_POST); videoUrl es un
  // único archivo aparte. Ambos son opcionales según el tipo del post.
  private urlsArchivosPost(post: {
    fotos: string | null;
    videoUrl: string | null;
  }): string[] {
    const urls: string[] = [];
    if (post.fotos) {
      try {
        const lista = JSON.parse(post.fotos) as string[];
        for (const url of lista) if (url) urls.push(url);
      } catch {
        // fotos corrupto/vacío: se ignora, no bloquea el borrado
      }
    }
    if (post.videoUrl) urls.push(post.videoUrl);
    return urls;
  }

  async eliminar(id: number, miembroId: number, rol: string) {
    const post = await this.obtenerOFallar(id);
    if (post.autorId !== miembroId && rol !== 'admin') {
      throw new ForbiddenException('No puedes eliminar este post');
    }
    const comentarios = await this.prisma.comentarioPost.findMany({
      where: { postId: id },
      select: { id: true },
    });
    await this.prisma.reaccionComentarioPost.deleteMany({
      where: { comentarioId: { in: comentarios.map((c) => c.id) } },
    });
    await this.prisma.comentarioPost.deleteMany({ where: { postId: id } });
    await this.prisma.reaccionPost.deleteMany({ where: { postId: id } });
    await this.prisma.post.delete({ where: { id } });
    for (const url of this.urlsArchivosPost(post)) {
      await borrarArchivoSiNadieLoUsa(this.prisma, url);
    }
    return { mensaje: 'Post eliminado' };
  }

  // Borrado real (no solo el filtro de vigencia que ya aplica listar()) de
  // los posts que superaron DIAS_VIGENCIA_POST — llamado por
  // PostsLimpiezaScheduler una vez al día, mismo patrón que
  // ChatService.purgarMensajesVencidos()/HistoriasService.purgarHistoriasVencidas().
  async purgarPostsVencidos(): Promise<number> {
    const limite = new Date(Date.now() - DIAS_VIGENCIA_POST * MS_POR_DIA);
    const vencidos = await this.prisma.post.findMany({
      where: { createdAt: { lt: limite } },
      select: { id: true, fotos: true, videoUrl: true },
    });
    if (vencidos.length === 0) return 0;

    const ids = vencidos.map((p) => p.id);
    const comentarios = await this.prisma.comentarioPost.findMany({
      where: { postId: { in: ids } },
      select: { id: true },
    });
    await this.prisma.reaccionComentarioPost.deleteMany({
      where: { comentarioId: { in: comentarios.map((c) => c.id) } },
    });
    await this.prisma.comentarioPost.deleteMany({
      where: { postId: { in: ids } },
    });
    await this.prisma.reaccionPost.deleteMany({
      where: { postId: { in: ids } },
    });
    await this.prisma.post.deleteMany({ where: { id: { in: ids } } });

    for (const post of vencidos) {
      for (const url of this.urlsArchivosPost(post)) {
        await borrarArchivoSiNadieLoUsa(this.prisma, url);
      }
    }
    return ids.length;
  }

  async toggleReaccion(postId: number, miembroId: number) {
    const post = await this.obtenerOFallar(postId);
    const existente = await this.prisma.reaccionPost.findUnique({
      where: { postId_miembroId: { postId, miembroId } },
    });

    if (existente) {
      await this.prisma.reaccionPost.delete({ where: { id: existente.id } });
    } else {
      await this.prisma.reaccionPost.create({ data: { postId, miembroId } });
    }

    const total = await this.prisma.reaccionPost.count({ where: { postId } });
    if (!existente) await this.avisarMeGusta(post, miembroId, total);
    return { reaccionesCount: total, miReaccion: !existente };
  }

  // Aviso fuera de la app al autor por cada «me gusta» nuevo (nunca por el
  // propio autor ni al volver a ponerlo). Los de una misma publicación se
  // juntan en un solo aviso que se actualiza. Un fallo del aviso no debe
  // impedir el «me gusta».
  private async avisarMeGusta(
    post: { id: number; autorId: number; titulo: string },
    miembroId: number,
    total: number,
  ) {
    if (post.autorId === miembroId) return;
    if (!this.meGustaAvisados.debeAvisar(`post:${post.id}:${miembroId}`))
      return;
    try {
      const recientes = await this.prisma.reaccionPost.findMany({
        where: { postId: post.id },
        orderBy: { id: 'desc' },
        take: 2,
        select: { miembro: { select: { nombre: true, fotoUrl: true } } },
      });
      await this.notificacionesPushService.enviarAMiembros([post.autorId], {
        titulo: textoMeGusta(
          recientes.map((r) => r.miembro.nombre),
          total,
          'tu publicación',
        ),
        cuerpo: post.titulo,
        url: `/post?post=${post.id}`,
        categoria: 'comunidad',
        remitente: recientes[0]?.miembro.nombre,
        avatarUrl: recientes[0]?.miembro.fotoUrl,
        glifo: 'megusta',
        grupo: `megusta:post:${post.id}`,
        reemplaza: true,
      });
    } catch {
      // el aviso es un extra: si falla, el «me gusta» ya quedó guardado
    }
  }

  async agregarComentario(
    postId: number,
    autorId: number,
    texto: string,
    respuestaAId?: number,
  ) {
    const post = await this.obtenerOFallar(postId);

    const original =
      respuestaAId !== undefined
        ? await this.prisma.comentarioPost.findUnique({
            where: { id: respuestaAId },
          })
        : null;
    if (respuestaAId !== undefined) {
      if (!original || original.postId !== postId) {
        throw new NotFoundException('El comentario que respondes no existe');
      }
      if (original.respuestaAId !== null) {
        throw new ConflictException(
          'No puedes responder a una respuesta (el hilo tiene un solo nivel)',
        );
      }
    }

    const comentario = await this.prisma.comentarioPost.create({
      data: { postId, autorId, texto, respuestaAId },
      include: { autor: { select: { id: true, nombre: true, fotoUrl: true } } },
    });

    const destinatarioId = original ? original.autorId : post.autorId;
    if (destinatarioId !== autorId) {
      const previa =
        texto.length > LARGO_PREVIA_PUSH
          ? `${texto.slice(0, LARGO_PREVIA_PUSH)}…`
          : texto;
      await this.notificacionesPushService.enviarAMiembros([destinatarioId], {
        titulo: original
          ? `${comentario.autor.nombre} respondió tu comentario`
          : `${comentario.autor.nombre} comentó tu publicación`,
        cuerpo: previa,
        url: `/post?post=${postId}&comentario=${comentario.id}`,
        categoria: 'comunidad',
        remitente: comentario.autor.nombre,
        avatarUrl: comentario.autor.fotoUrl,
      });
    }

    return {
      id: comentario.id,
      miembroId: comentario.autor.id,
      nombre: comentario.autor.nombre,
      fotoUrl: comentario.autor.fotoUrl,
      texto: comentario.texto,
      respuestaAId: comentario.respuestaAId,
      reaccionesCount: 0,
      miReaccion: false,
      createdAt: comentario.createdAt,
    };
  }

  // Visible para cualquiera, como los comentarios de una Historia — no es un
  // inbox privado del autor. `respuestaAId` deja armar el hilo en el cliente.
  async comentariosDe(postId: number, miembroIdActual: number) {
    await this.obtenerOFallar(postId);

    const ocultos = await this.bloqueos.ocultosPara(miembroIdActual);
    const comentarios = await this.prisma.comentarioPost.findMany({
      where: {
        postId,
        ...(ocultos.length > 0 ? { autorId: { notIn: ocultos } } : {}),
      },
      orderBy: { createdAt: 'asc' },
      include: {
        autor: { select: { id: true, nombre: true, fotoUrl: true } },
        reacciones: { select: { miembroId: true } },
      },
    });

    return comentarios.map((c) => ({
      id: c.id,
      miembroId: c.autor.id,
      nombre: c.autor.nombre,
      fotoUrl: c.autor.fotoUrl,
      texto: c.texto,
      respuestaAId: c.respuestaAId,
      reaccionesCount: c.reacciones.length,
      miReaccion: c.reacciones.some((r) => r.miembroId === miembroIdActual),
      createdAt: c.createdAt,
    }));
  }

  // Puede eliminarlo el propio autor del comentario, el dueño del post, o un
  // admin. Se borran también sus respuestas directas (el hilo solo tiene un
  // nivel, así que alcanza con eso).
  async eliminarComentario(
    postId: number,
    comentarioId: number,
    miembroId: number,
    rol: string,
  ) {
    const post = await this.obtenerOFallar(postId);
    const comentario = await this.prisma.comentarioPost.findUnique({
      where: { id: comentarioId },
    });
    if (!comentario || comentario.postId !== postId) {
      throw new NotFoundException('Comentario no encontrado');
    }
    const puedeEliminar =
      comentario.autorId === miembroId ||
      post.autorId === miembroId ||
      rol === 'admin';
    if (!puedeEliminar) {
      throw new ForbiddenException('No puedes eliminar este comentario');
    }

    await this.prisma.reaccionComentarioPost.deleteMany({
      where: { comentarioId: { in: [comentarioId] } },
    });
    const respuestas = await this.prisma.comentarioPost.findMany({
      where: { respuestaAId: comentarioId },
      select: { id: true },
    });
    if (respuestas.length > 0) {
      await this.prisma.reaccionComentarioPost.deleteMany({
        where: { comentarioId: { in: respuestas.map((r) => r.id) } },
      });
    }
    await this.prisma.comentarioPost.deleteMany({
      where: { respuestaAId: comentarioId },
    });
    await this.prisma.comentarioPost.delete({ where: { id: comentarioId } });
    return { mensaje: 'Comentario eliminado' };
  }

  // Corazón sobre un comentario puntual — interacción visual simple, sin
  // notificación de campana (a diferencia de la reacción al post).
  async toggleReaccionComentario(comentarioId: number, miembroId: number) {
    const comentario = await this.prisma.comentarioPost.findUnique({
      where: { id: comentarioId },
    });
    if (!comentario) throw new NotFoundException('Comentario no encontrado');

    const existente = await this.prisma.reaccionComentarioPost.findUnique({
      where: { comentarioId_miembroId: { comentarioId, miembroId } },
    });

    if (existente) {
      await this.prisma.reaccionComentarioPost.delete({
        where: { id: existente.id },
      });
    } else {
      await this.prisma.reaccionComentarioPost.create({
        data: { comentarioId, miembroId },
      });
    }

    const total = await this.prisma.reaccionComentarioPost.count({
      where: { comentarioId },
    });
    return { reaccionesCount: total, miReaccion: !existente };
  }

  // Visible para cualquiera (como "a quién le gustó" en Historias). Solo
  // cuando la consulta el propio autor se marcan como leídas (apaga la
  // notificación agrupada) — si la mira otra persona, no altera ese estado.
  async reaccionesDe(postId: number, miembroIdSolicitante: number) {
    const post = await this.obtenerOFallar(postId);

    const reacciones = await this.prisma.reaccionPost.findMany({
      where: { postId },
      orderBy: { createdAt: 'desc' },
      include: {
        miembro: { select: { id: true, nombre: true, fotoUrl: true } },
      },
    });

    if (post.autorId === miembroIdSolicitante) {
      await this.prisma.reaccionPost.updateMany({
        where: { postId, leida: false },
        data: { leida: true },
      });
    }

    return reacciones.map((r) => ({
      miembroId: r.miembro.id,
      nombre: r.miembro.nombre,
      fotoUrl: r.miembro.fotoUrl,
      createdAt: r.createdAt,
    }));
  }

  // Para la campana del header: comentarios que me incumben y todavía no vi.
  // Dos casos: (a) alguien respondió uno de MIS comentarios, o (b) alguien
  // dejó un comentario raíz en MI post. Solo cuenta posts que siguen
  // vigentes. No se cuenta un comentario/respuesta a uno mismo.
  async respuestasSinLeer(miembroId: number) {
    const limite = new Date(Date.now() - DIAS_VIGENCIA_POST * MS_POR_DIA);
    const comentarios = await this.prisma.comentarioPost.findMany({
      where: {
        leida: false,
        autorId: { not: miembroId },
        post: { createdAt: { gte: limite } },
        OR: [
          { respuestaA: { autorId: miembroId } },
          { respuestaAId: null, post: { autorId: miembroId } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      include: {
        autor: { select: { id: true, nombre: true, fotoUrl: true } },
      },
    });

    return comentarios.map((c) => ({
      id: c.id,
      postId: c.postId,
      autorNombre: c.autor.nombre,
      autorFotoUrl: c.autor.fotoUrl,
      texto: c.texto,
      createdAt: c.createdAt,
      esRespuesta: c.respuestaAId !== null,
    }));
  }

  // Para la campana: reacciones (corazón) sin leer en MIS posts, agrupadas
  // por post — si 20 personas reaccionan al mismo post no queremos 20 filas,
  // sino una sola con los primeros dos nombres (con foto) y "y otras N".
  async reaccionesSinLeerAgrupadas(miembroId: number) {
    const limite = new Date(Date.now() - DIAS_VIGENCIA_POST * MS_POR_DIA);
    const reacciones = await this.prisma.reaccionPost.findMany({
      where: {
        leida: false,
        miembroId: { not: miembroId },
        post: { autorId: miembroId, createdAt: { gte: limite } },
      },
      orderBy: { createdAt: 'desc' },
      include: { miembro: { select: { nombre: true, fotoUrl: true } } },
    });

    const porPost = new Map<number, typeof reacciones>();
    for (const r of reacciones) {
      const lista = porPost.get(r.postId) ?? [];
      lista.push(r);
      porPost.set(r.postId, lista);
    }

    return [...porPost.entries()]
      .map(([postId, lista]) => ({
        postId,
        total: lista.length,
        primeros: lista.slice(0, 2).map((r) => ({
          nombre: r.miembro.nombre,
          fotoUrl: r.miembro.fotoUrl,
        })),
        createdAt: lista[0].createdAt,
      }))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  // Solo quien recibe la notificación puede apagarla: quien le respondieron,
  // o el autor del post si es un comentario raíz.
  async marcarRespuestaLeida(comentarioId: number, miembroId: number) {
    const comentario = await this.prisma.comentarioPost.findUnique({
      where: { id: comentarioId },
      include: {
        respuestaA: { select: { autorId: true } },
        post: { select: { autorId: true } },
      },
    });
    const autorizado =
      comentario?.respuestaA?.autorId === miembroId ||
      (comentario?.respuestaAId === null &&
        comentario?.post.autorId === miembroId);
    if (!comentario || !autorizado) {
      throw new ForbiddenException('No puedes marcar esta notificación');
    }
    await this.prisma.comentarioPost.update({
      where: { id: comentarioId },
      data: { leida: true },
    });
    return { leida: true };
  }

  // Comparte el post puertas adentro de la app: un mensaje de chat por
  // destinatario (reusa MensajeChat.referenciaTipo/referenciaId, ya
  // habilitado en MensajeDto) en su sala DM. Tope de 5 por acción (validado
  // también en el DTO), sin duplicados ni auto-envío.
  async compartir(
    postId: number,
    remitenteId: number,
    destinatarioIds: number[],
  ) {
    await this.obtenerOFallar(postId);

    if (destinatarioIds.length > MAX_DESTINATARIOS_COMPARTIR) {
      throw new ConflictException(
        `Solo puedes compartir con hasta ${MAX_DESTINATARIOS_COMPARTIR} personas por vez.`,
      );
    }
    if (destinatarioIds.includes(remitenteId)) {
      throw new ConflictException(
        'No puedes compartirte una publicación a ti mismo.',
      );
    }
    const idsUnicos = new Set(destinatarioIds);
    if (idsUnicos.size !== destinatarioIds.length) {
      throw new ConflictException(
        'No puedes elegir a la misma persona más de una vez.',
      );
    }
    const existentes = await this.prisma.miembro.count({
      where: { id: { in: [...idsUnicos] } },
    });
    if (existentes !== idsUnicos.size) {
      throw new NotFoundException('Alguno de los destinatarios no existe');
    }

    for (const destinatarioId of idsUnicos) {
      const sala = this.chat.salaIndividual(remitenteId, destinatarioId);
      await this.chat.enviarMensaje(sala, remitenteId, {
        texto: '📌 Te compartió una publicación',
        referenciaTipo: 'post',
        referenciaId: postId,
      });
    }

    return { compartidoCon: idsUnicos.size };
  }

  private async obtenerOFallar(id: number) {
    const post = await this.prisma.post.findUnique({ where: { id } });
    if (!post) throw new NotFoundException('Post no encontrado');
    return post;
  }
}
