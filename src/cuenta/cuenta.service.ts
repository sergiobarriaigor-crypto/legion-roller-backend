import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import type { Prisma } from '../../generated/prisma/client';
import { borrarArchivoSiNadieLoUsa } from '../common/archivos-en-uso';
import { PrismaService } from '../prisma/prisma.service';

type Tx = Prisma.TransactionClient;
type Anotar = (...valores: (string | null | undefined)[]) => void;

export class ClaveIncorrectaException extends ForbiddenException {
  constructor() {
    super('La contraseña no es correcta.');
  }
}

// Una columna guarda una dirección, un JSON de direcciones o un JSON de {url}.
export function direccionesGuardadas(valor: string | null | undefined) {
  if (!valor) return [];
  if (!/^\s*[[{]/.test(valor)) return [valor];
  try {
    const lista: unknown = JSON.parse(valor);
    if (!Array.isArray(lista)) return [];
    return lista
      .map((e: unknown) =>
        typeof e === 'string' ? e : (e as { url?: unknown } | null)?.url,
      )
      .filter((u): u is string => typeof u === 'string' && u.length > 0);
  } catch {
    return [];
  }
}

const unicos = (...listas: number[][]) => [...new Set(listas.flat())];

// Eliminación de cuentas (Google Play, H-07/H-37). Se hace en una sola
// transacción: o se borra todo lo privado y se anonimiza la fila, o no cambia
// nada. Los archivos subidos se borran después, con la utilidad que comprueba
// que nadie más los use.
//
// Siempre se borra lo privado (ubicación, recorridos, SOS, avisos del teléfono,
// foto, solicitud de registro, negocio, galería, agenda, reacciones y vistas).
// Lo que la persona publicó (publicaciones, comentarios, historias, mensajes,
// reseñas, reportes y rutas de la comunidad) se borra solo si lo pide; si no,
// queda como «Usuario eliminado», sin nombre ni foto.
@Injectable()
export class CuentaService {
  constructor(private prisma: PrismaService) {}

  async eliminarConClave(
    miembroId: number,
    clave: string,
    borrarContenido: boolean,
  ) {
    const miembro = await this.prisma.miembro.findUnique({
      where: { id: miembroId },
      select: { id: true, rol: true, passwordHash: true, eliminadoEn: true },
    });
    if (!miembro || miembro.eliminadoEn) {
      throw new NotFoundException('Cuenta no encontrada.');
    }
    if (miembro.rol === 'admin') {
      throw new ForbiddenException(
        'Las cuentas de administración no se pueden eliminar desde la app.',
      );
    }
    if (!(await bcrypt.compare(clave, miembro.passwordHash))) {
      throw new ClaveIncorrectaException();
    }
    await this.eliminar(miembroId, { borrarContenido });
    return { mensaje: 'Cuenta eliminada' };
  }

  // Sin pedir la clave: lo usa la moderación (un admin elimina una cuenta). Allí
  // el contenido se conserva como anónimo, igual que antes.
  async eliminar(id: number, opciones: { borrarContenido: boolean }) {
    const archivos = new Set<string>();
    const anotar: Anotar = (...valores) => {
      for (const v of valores) {
        for (const u of direccionesGuardadas(v)) archivos.add(u);
      }
    };
    const claveInutil = await bcrypt.hash(randomBytes(16).toString('hex'), 10);

    await this.prisma.$transaction(
      async (tx) => {
        const miembro = await tx.miembro.findUnique({ where: { id } });
        if (!miembro || miembro.rol === 'admin') {
          throw new ForbiddenException('No se puede eliminar a este miembro.');
        }
        anotar(miembro.fotoUrl);
        await this.borrarPrivado(tx, id, miembro, anotar);
        if (opciones.borrarContenido)
          await this.borrarContenido(tx, id, anotar);
        await tx.miembro.update({
          where: { id },
          data: {
            nombre: 'Usuario eliminado',
            correo: `eliminado-${id}@legion-roller.local`,
            telefono: null,
            fotoUrl: null,
            ciudad: null,
            fechaNacimiento: null,
            passwordHash: claveInutil,
            debeCambiarClave: false,
            bloqueadoHasta: null,
            bloqueadoMotivo: null,
            estadoTexto: null,
            estadoSetAt: null,
            ultimaConexion: null,
            mejorDistanciaRuta: 0,
            kmTotalesAcumulados: 0,
            kmOficialesAcumulados: 0,
            duracionSegAcumulada: 0,
            numRutasAcumuladas: 0,
            eliminadoEn: new Date(),
          },
        });
      },
      { timeout: 60_000, maxWait: 10_000 },
    );

    // Ya sin registro que los use: se borran los archivos que nadie más tenga.
    for (const url of archivos) {
      await borrarArchivoSiNadieLoUsa(this.prisma, url);
    }
  }

  private async borrarPrivado(
    tx: Tx,
    id: number,
    miembro: { correo: string; telefono: string | null },
    anotar: Anotar,
  ) {
    // Recorridos y videos 3D (el video 3D cuelga del recorrido).
    const videos = await tx.videoFlyover.findMany({
      where: { miembroId: id },
      select: { videoUrl: true },
    });
    anotar(...videos.map((v) => v.videoUrl));
    await tx.videoFlyover.deleteMany({ where: { miembroId: id } });
    const recorridos = (
      await tx.recorrido.findMany({
        where: { miembroId: id },
        select: { id: true },
      })
    ).map((r) => r.id);
    await tx.asistenciaRodada.deleteMany({
      where: { OR: [{ miembroId: id }, { recorridoId: { in: recorridos } }] },
    });
    await tx.recorrido.deleteMany({ where: { miembroId: id } });

    // Ubicación en vivo, SOS y avisos del teléfono.
    await tx.ubicacionActiva.deleteMany({ where: { miembroId: id } });
    await tx.emergencia.deleteMany({ where: { miembroId: id } });
    await tx.suscripcionPush.deleteMany({ where: { miembroId: id } });
    await tx.tokenPushNativo.deleteMany({ where: { miembroId: id } });

    // Actividad propia: reacciones, votos, vistas, lecturas y asistencias.
    await tx.reaccionPublicacion.deleteMany({ where: { miembroId: id } });
    await tx.reaccionPost.deleteMany({ where: { miembroId: id } });
    await tx.reaccionComentarioPost.deleteMany({ where: { miembroId: id } });
    await tx.reaccionEmprendedor.deleteMany({ where: { miembroId: id } });
    await tx.reaccionResenaEmprendedor.deleteMany({ where: { miembroId: id } });
    await tx.reaccionMensajeChat.deleteMany({ where: { miembroId: id } });
    await tx.reaccionHistoria.deleteMany({ where: { miembroId: id } });
    await tx.reaccionFotoGaleria.deleteMany({ where: { miembroId: id } });
    await tx.votoEncuestaChat.deleteMany({ where: { miembroId: id } });
    await tx.vistaHistoria.deleteMany({ where: { miembroId: id } });
    await tx.mencionHistoria.deleteMany({ where: { miembroId: id } });
    await tx.lecturaChat.deleteMany({ where: { miembroId: id } });
    await tx.mensajeChatOculto.deleteMany({ where: { miembroId: id } });
    await tx.asistenciaEvento.deleteMany({ where: { miembroId: id } });
    await tx.rsvpRespuesta.deleteMany({ where: { miembroId: id } });
    await tx.miembroTecnica.deleteMany({ where: { miembroId: id } });
    await tx.favoritoRuta.deleteMany({ where: { miembroId: id } });
    await tx.votoReporte.deleteMany({ where: { miembroId: id } });
    await tx.reconocimientoRecibido.deleteMany({
      where: { OR: [{ deId: id }, { paraId: id }] },
    });
    await tx.bloqueoUsuario.deleteMany({
      where: { OR: [{ bloqueadorId: id }, { bloqueadoId: id }] },
    });

    // Galería de fotos.
    const fotos = await tx.fotoGaleria.findMany({
      where: { miembroId: id },
      select: { id: true, url: true },
    });
    anotar(...fotos.map((f) => f.url));
    await tx.reaccionFotoGaleria.deleteMany({
      where: { fotoId: { in: fotos.map((f) => f.id) } },
    });
    await tx.fotoGaleria.deleteMany({ where: { miembroId: id } });

    // Agenda: las actividades que creó y sus invitaciones.
    const actividades = await tx.actividadCalendario.findMany({
      where: { creadorId: id },
      select: { id: true, fotoUrl: true },
    });
    anotar(...actividades.map((a) => a.fotoUrl));
    await tx.invitacionActividad.deleteMany({
      where: {
        OR: [
          { miembroId: id },
          { actividadId: { in: actividades.map((a) => a.id) } },
        ],
      },
    });
    await tx.actividadCalendario.deleteMany({ where: { creadorId: id } });

    // Su negocio (Impulsa) con todo lo que cuelga de él.
    const negocio = await tx.emprendedor.findUnique({
      where: { miembroId: id },
      select: { id: true, fotos: true },
    });
    if (negocio) {
      anotar(negocio.fotos);
      const resenas = (
        await tx.resenaEmprendedor.findMany({
          where: { emprendedorId: negocio.id },
          select: { id: true },
        })
      ).map((r) => r.id);
      await tx.resenaEmprendedor.updateMany({
        where: { id: { in: resenas } },
        data: { respuestaAId: null },
      });
      await tx.reaccionResenaEmprendedor.deleteMany({
        where: { resenaId: { in: resenas } },
      });
      await tx.resenaEmprendedor.deleteMany({ where: { id: { in: resenas } } });
      await tx.reaccionEmprendedor.deleteMany({
        where: { emprendedorId: negocio.id },
      });
      await tx.anuncioEmprendedor.deleteMany({
        where: { emprendedorId: negocio.id },
      });
      await tx.emprendedor.delete({ where: { id: negocio.id } });
    }

    // Su solicitud de registro (nombre, correo, teléfono, fecha de nacimiento,
    // foto y clave). No tiene vínculo con la cuenta: se busca por correo y teléfono.
    const solicitudes = await tx.solicitudRegistro.findMany({
      where: {
        OR: [
          { correo: miembro.correo },
          ...(miembro.telefono ? [{ telefono: miembro.telefono }] : []),
        ],
      },
      select: { id: true, fotoUrl: true },
    });
    anotar(...solicitudes.map((s) => s.fotoUrl));
    await tx.solicitudRegistro.deleteMany({
      where: { id: { in: solicitudes.map((s) => s.id) } },
    });
  }

  // Todo lo que la persona publicó. Las respuestas de otras personas a sus
  // comentarios quedan sueltas (sin «respuesta a»), no se borran.
  private async borrarContenido(tx: Tx, id: number, anotar: Anotar) {
    // Publicaciones y comentarios.
    const posts = await tx.post.findMany({
      where: { autorId: id },
      select: { id: true, fotos: true, videoUrl: true },
    });
    for (const p of posts) anotar(p.fotos, p.videoUrl);
    const postIds = posts.map((p) => p.id);
    const comentariosPost = unicos(
      (
        await tx.comentarioPost.findMany({
          where: { OR: [{ postId: { in: postIds } }, { autorId: id }] },
          select: { id: true },
        })
      ).map((c) => c.id),
    );
    await tx.comentarioPost.updateMany({
      where: { respuestaAId: { in: comentariosPost } },
      data: { respuestaAId: null },
    });
    await tx.reaccionComentarioPost.deleteMany({
      where: { comentarioId: { in: comentariosPost } },
    });
    await tx.comentarioPost.deleteMany({
      where: { id: { in: comentariosPost } },
    });
    await tx.reaccionPost.deleteMany({ where: { postId: { in: postIds } } });
    await tx.post.deleteMany({ where: { id: { in: postIds } } });

    // Historias, comentarios y ecos.
    const historias = await tx.historia.findMany({
      where: { autorId: id },
      select: { id: true, mediaUrl: true, fotosSticker: true },
    });
    for (const h of historias) anotar(h.mediaUrl, h.fotosSticker);
    const historiaIds = historias.map((h) => h.id);
    const comentariosHistoria = unicos(
      (
        await tx.comentarioHistoria.findMany({
          where: { OR: [{ historiaId: { in: historiaIds } }, { autorId: id }] },
          select: { id: true },
        })
      ).map((c) => c.id),
    );
    await tx.comentarioHistoria.updateMany({
      where: { respuestaAId: { in: comentariosHistoria } },
      data: { respuestaAId: null },
    });
    await tx.comentarioHistoria.deleteMany({
      where: { id: { in: comentariosHistoria } },
    });
    await tx.ecoHistoria.deleteMany({
      where: { OR: [{ historiaId: { in: historiaIds } }, { autorId: id }] },
    });
    await tx.vistaHistoria.deleteMany({
      where: { historiaId: { in: historiaIds } },
    });
    await tx.reaccionHistoria.deleteMany({
      where: { historiaId: { in: historiaIds } },
    });
    await tx.mencionHistoria.deleteMany({
      where: { historiaId: { in: historiaIds } },
    });
    await tx.historia.deleteMany({ where: { id: { in: historiaIds } } });

    // Mensajes de chat (grupal y privados) con sus encuestas.
    const mensajes = await tx.mensajeChat.findMany({
      where: { autorId: id },
      select: { id: true, adjuntoUrl: true },
    });
    anotar(...mensajes.map((m) => m.adjuntoUrl));
    const mensajeIds = mensajes.map((m) => m.id);
    await tx.mensajeChat.updateMany({
      where: { respuestaAId: { in: mensajeIds } },
      data: { respuestaAId: null },
    });
    await tx.mensajeChat.updateMany({
      where: { reenviadoDeId: { in: mensajeIds } },
      data: { reenviadoDeId: null },
    });
    await tx.reaccionMensajeChat.deleteMany({
      where: { mensajeId: { in: mensajeIds } },
    });
    await tx.mensajeChatOculto.deleteMany({
      where: { mensajeId: { in: mensajeIds } },
    });
    const encuestas = (
      await tx.encuestaChat.findMany({
        where: { mensajeId: { in: mensajeIds } },
        select: { id: true },
      })
    ).map((e) => e.id);
    await tx.votoEncuestaChat.deleteMany({
      where: { encuestaId: { in: encuestas } },
    });
    await tx.opcionEncuestaChat.deleteMany({
      where: { encuestaId: { in: encuestas } },
    });
    await tx.encuestaChat.deleteMany({ where: { id: { in: encuestas } } });
    await tx.mensajeChat.deleteMany({ where: { id: { in: mensajeIds } } });

    // Reseñas que escribió en negocios de otras personas.
    const resenas = (
      await tx.resenaEmprendedor.findMany({
        where: { autorId: id },
        select: { id: true },
      })
    ).map((r) => r.id);
    await tx.resenaEmprendedor.updateMany({
      where: { respuestaAId: { in: resenas } },
      data: { respuestaAId: null },
    });
    await tx.reaccionResenaEmprendedor.deleteMany({
      where: { resenaId: { in: resenas } },
    });
    await tx.resenaEmprendedor.deleteMany({ where: { id: { in: resenas } } });

    // Reportes del mapa.
    const reportes = await tx.reporteVia.findMany({
      where: { autorId: id },
      select: { id: true, fotoUrl: true, fotoMiniUrl: true },
    });
    for (const r of reportes) anotar(r.fotoUrl, r.fotoMiniUrl);
    const reporteIds = reportes.map((r) => r.id);
    await tx.votoReporte.deleteMany({
      where: { reporteId: { in: reporteIds } },
    });
    await tx.eventoReporte.deleteMany({
      where: { reporteId: { in: reporteIds } },
    });
    await tx.reporteVia.deleteMany({ where: { id: { in: reporteIds } } });

    // Rutas de la comunidad y sus valoraciones.
    const rutas = await tx.rutaComunidad.findMany({
      where: { autorId: id },
      select: { id: true, fotoUrl: true, fotoMiniUrl: true },
    });
    for (const r of rutas) anotar(r.fotoUrl, r.fotoMiniUrl);
    const rutaIds = rutas.map((r) => r.id);
    await tx.eventoRutaComunidad.deleteMany({
      where: { rutaId: { in: rutaIds } },
    });
    await tx.favoritoRuta.deleteMany({ where: { rutaId: { in: rutaIds } } });
    await tx.valoracionRuta.deleteMany({
      where: { OR: [{ rutaId: { in: rutaIds } }, { autorId: id }] },
    });
    await tx.rutaComunidad.deleteMany({ where: { id: { in: rutaIds } } });
  }
}
