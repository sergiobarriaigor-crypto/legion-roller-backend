import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BloqueosService } from '../bloqueos/bloqueos.service';
import { MensajeDto } from './dto/mensaje.dto';
import { ChatGateway } from './chat.gateway';
import { ChatPresenceService } from './chat-presence.service';
import {
  borrarArchivoSiNadieLoUsa,
  copiarConArchivo,
  type Db,
  publicarConArchivos,
} from '../common/archivos-en-uso';
import { NotificacionesPushService } from '../notificaciones-push/notificaciones-push.service';

const LARGO_PREVIA_PUSH = 80;

const SALA_GRUPAL = 'grupal';
// Ajuste: vigencia diferenciada — el grupal se purga más seguido (mucho más
// volumen) que un DM, que conserva el criterio original.
const DIAS_VIGENCIA_GRUPAL = 15;
const DIAS_VIGENCIA_CHAT = 30;
const PATRON_SALA_INDIVIDUAL = /^dm-(\d+)-(\d+)$/;
const MAX_REENVIO_DESTINATARIOS = 5;
const MAX_FIJADOS_GRUPAL = 5;
const MAX_FIJADOS_DM = 1;

// Duplicada localmente (no importada de mapa.service.ts) — mismo criterio ya
// establecido en el proyecto de no compartir helpers pequeños entre módulos.
const HORAS_VIGENCIA_PATINANDO = 4;

@Injectable()
export class ChatService {
  constructor(
    private prisma: PrismaService,
    private gateway: ChatGateway,
    private presencia: ChatPresenceService,
    private notificacionesPushService: NotificacionesPushService,
    private bloqueos: BloqueosService,
  ) {}

  salaIndividual(id1: number, id2: number): string {
    const [a, b] = [id1, id2].sort((x, y) => x - y);
    return `dm-${a}-${b}`;
  }

  private parseSalaIndividual(sala: string): [number, number] | null {
    const match = PATRON_SALA_INDIVIDUAL.exec(sala);
    if (!match) return null;
    return [Number(match[1]), Number(match[2])];
  }

  private verificarAcceso(sala: string, miembroId: number) {
    if (sala === SALA_GRUPAL) return;
    const par = this.parseSalaIndividual(sala);
    if (!par || !par.includes(miembroId)) {
      throw new ForbiddenException('No tienes acceso a esta conversación');
    }
  }

  // Para escribir en el grupal hay que haber aceptado las normas de convivencia
  // (ver ConvivenciaService). Los chats 1 a 1 no lo piden.
  private async verificarNormasGrupal(miembroId: number) {
    const miembro = await this.prisma.miembro.findUnique({
      where: { id: miembroId },
      select: { normasChatAceptadasEn: true },
    });
    if (!miembro?.normasChatAceptadasEn) {
      throw new ForbiddenException(
        'Primero debes aceptar las normas de convivencia del chat grupal.',
      );
    }
  }

  // Chat privado con una persona bloqueada (en cualquier sentido): no se puede
  // escribir. El mensaje es neutro a propósito: no revela quién bloqueó.
  private async verificarSinBloqueo(sala: string, miembroId: number) {
    const par = this.parseSalaIndividual(sala);
    if (!par) return;
    const otroId = par[0] === miembroId ? par[1] : par[0];
    if (await this.bloqueos.hayBloqueoEntre(miembroId, otroId)) {
      throw new ForbiddenException('No se pudo enviar el mensaje.');
    }
  }

  private limiteVigencia(esGrupal: boolean) {
    const dias = esGrupal ? DIAS_VIGENCIA_GRUPAL : DIAS_VIGENCIA_CHAT;
    return new Date(Date.now() - dias * 24 * 60 * 60 * 1000);
  }

  async conversaciones(miembroId: number) {
    const limiteGrupal = this.limiteVigencia(true);
    const limiteDm = this.limiteVigencia(false);

    // Personas bloqueadas (en cualquier sentido): sus chats no aparecen y sus
    // mensajes del grupal no cuentan ni se muestran como «último mensaje».
    const ocultos = await this.bloqueos.ocultosPara(miembroId);

    const grupal = await this.resumenSala(
      SALA_GRUPAL,
      miembroId,
      limiteGrupal,
      ocultos,
    );

    const salasIndividuales = await this.prisma.mensajeChat.findMany({
      where: { sala: { startsWith: 'dm-' }, createdAt: { gte: limiteDm } },
      distinct: ['sala'],
      select: { sala: true },
    });

    const individuales: Array<
      Awaited<ReturnType<ChatService['resumenSala']>> & {
        otroMiembroId: number;
        otroNombre: string;
        otroFotoUrl: string | null;
        otroEnLinea: boolean;
      }
    > = [];
    for (const { sala } of salasIndividuales) {
      const par = this.parseSalaIndividual(sala);
      if (!par || !par.includes(miembroId)) continue;
      const otroId = par[0] === miembroId ? par[1] : par[0];
      if (ocultos.includes(otroId)) continue;
      const otro = await this.prisma.miembro.findUnique({
        where: { id: otroId },
        select: { nombre: true, fotoUrl: true },
      });
      const resumen = await this.resumenSala(sala, miembroId, limiteDm);
      individuales.push({
        ...resumen,
        otroMiembroId: otroId,
        otroNombre: otro?.nombre ?? '?',
        otroFotoUrl: otro?.fotoUrl ?? null,
        otroEnLinea: this.presencia.estaConectado(otroId),
      });
    }

    // Orden por actividad más reciente (el mensaje más nuevo primero) — la
    // consulta de origen no garantiza ningún orden en particular.
    individuales.sort((a, b) => {
      const ta = a.ultimoMensaje?.createdAt.getTime() ?? 0;
      const tb = b.ultimoMensaje?.createdAt.getTime() ?? 0;
      return tb - ta;
    });

    return { grupal, individuales };
  }

  private async resumenSala(
    sala: string,
    miembroId: number,
    limite: Date,
    ocultos: number[] = [],
  ) {
    const ultimoMensaje = await this.prisma.mensajeChat.findFirst({
      where: {
        sala,
        createdAt: { gte: limite },
        ...(ocultos.length > 0 ? { autorId: { notIn: ocultos } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      include: { autor: { select: { nombre: true } } },
    });

    const lectura = await this.prisma.lecturaChat.findUnique({
      where: { miembroId_sala: { miembroId, sala } },
    });
    const leidoHasta = lectura?.leidoHasta ?? new Date(0);

    const noLeidos = await this.prisma.mensajeChat.count({
      where: {
        sala,
        createdAt: { gte: limite, gt: leidoHasta },
        autorId: {
          not: miembroId,
          ...(ocultos.length ? { notIn: ocultos } : {}),
        },
      },
    });

    return {
      sala,
      ultimoMensaje: ultimoMensaje
        ? {
            autorNombre: ultimoMensaje.autor.nombre,
            texto: ultimoMensaje.texto,
            createdAt: ultimoMensaje.createdAt,
          }
        : null,
      noLeidos,
    };
  }

  async mensajes(sala: string, miembroId: number) {
    this.verificarAcceso(sala, miembroId);
    const limite = this.limiteVigencia(sala === SALA_GRUPAL);

    // Personas bloqueadas (en cualquier sentido): sus mensajes no se ven. En un
    // chat privado con una de ellas la conversación aparece vacía.
    const ocultos = await this.bloqueos.ocultosPara(miembroId);
    const parDm = this.parseSalaIndividual(sala);
    if (
      parDm &&
      ocultos.includes(parDm[0] === miembroId ? parDm[1] : parDm[0])
    ) {
      return [];
    }

    const [mensajes, totalMiembros] = await Promise.all([
      this.prisma.mensajeChat.findMany({
        where: {
          sala,
          createdAt: { gte: limite },
          ocultamientos: { none: { miembroId } },
          ...(ocultos.length > 0 ? { autorId: { notIn: ocultos } } : {}),
        },
        orderBy: { createdAt: 'asc' },
        include: {
          autor: { select: { id: true, nombre: true, fotoUrl: true } },
          respuestaA: { include: { autor: { select: { nombre: true } } } },
          reacciones: { select: { miembroId: true, emoji: true } },
          encuesta: {
            include: {
              opciones: {
                include: {
                  votos: {
                    select: {
                      miembro: {
                        select: { id: true, nombre: true, fotoUrl: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      }),
      this.prisma.miembro.count(),
    ]);

    const lecturaPrevia = await this.prisma.lecturaChat.findUnique({
      where: { miembroId_sala: { miembroId, sala } },
    });
    const ultimoCreatedAt = mensajes.at(-1)?.createdAt;
    const huboAvance =
      !!ultimoCreatedAt &&
      (!lecturaPrevia || ultimoCreatedAt > lecturaPrevia.leidoHasta);

    const ahora = new Date();
    await this.prisma.lecturaChat.upsert({
      where: { miembroId_sala: { miembroId, sala } },
      create: { miembroId, sala, leidoHasta: ahora },
      update: { leidoHasta: ahora },
    });
    if (huboAvance) {
      this.gateway.emitir(sala, 'chat:leido', {
        sala,
        miembroId,
        hasta: ahora.toISOString(),
      });
    }

    return mensajes.map((m) =>
      this.serializarMensaje(m, miembroId, totalMiembros),
    );
  }

  // Álbum: no es un dato nuevo a guardar, solo una vista filtrada de los
  // adjuntos ya enviados en la sala, agrupados por tipo — mismo criterio de
  // acceso/vigencia/ocultamiento que mensajes().
  async adjuntosDeSala(
    sala: string,
    miembroId: number,
    tipo: 'foto' | 'video' | 'archivo',
  ) {
    this.verificarAcceso(sala, miembroId);
    const limite = this.limiteVigencia(sala === SALA_GRUPAL);

    const mensajes = await this.prisma.mensajeChat.findMany({
      where: {
        sala,
        adjuntoTipo: tipo,
        createdAt: { gte: limite },
        ocultamientos: { none: { miembroId } },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        adjuntoUrl: true,
        adjuntoArchivoNombre: true,
        adjuntoArchivoTamanoKb: true,
        createdAt: true,
        autor: { select: { nombre: true } },
      },
    });

    return mensajes.map((m) => ({
      id: m.id,
      url: m.adjuntoUrl,
      nombre: m.adjuntoArchivoNombre,
      tamanoKb: m.adjuntoArchivoTamanoKb,
      createdAt: m.createdAt,
      autorNombre: m.autor.nombre,
    }));
  }

  private serializarMensaje(
    m: {
      id: number;
      sala: string;
      autor: { id: number; nombre: string; fotoUrl: string | null };
      texto: string;
      referenciaTipo: string | null;
      referenciaId: number | null;
      createdAt: Date;
      respuestaAId: number | null;
      respuestaA: { texto: string; autor: { nombre: string } } | null;
      reenviadoDeId: number | null;
      adjuntoTipo: string | null;
      adjuntoUrl: string | null;
      adjuntoUbicacionNombre: string | null;
      adjuntoUbicacionLat: number | null;
      adjuntoUbicacionLon: number | null;
      adjuntoRutaDistanciaKm: number | null;
      adjuntoRutaDuracionSeg: number | null;
      adjuntoRutaPuntos: string | null;
      adjuntoArchivoNombre: string | null;
      adjuntoArchivoTamanoKb: number | null;
      adjuntoAudioDuracionSeg: number | null;
      fijado: boolean;
      reacciones: { miembroId: number; emoji: string }[];
      encuesta: {
        id: number;
        anonima: boolean;
        opciones: {
          id: number;
          texto: string;
          votos: {
            miembro: { id: number; nombre: string; fotoUrl: string | null };
          }[];
        }[];
      } | null;
    },
    miembroId: number,
    totalMiembros: number,
  ) {
    return {
      id: m.id,
      sala: m.sala,
      autorId: m.autor.id,
      autorNombre: m.autor.nombre,
      autorFotoUrl: m.autor.fotoUrl,
      texto: m.texto,
      referenciaTipo: m.referenciaTipo,
      referenciaId: m.referenciaId,
      createdAt: m.createdAt,
      respuestaAId: m.respuestaAId,
      respuestaA: m.respuestaA
        ? { texto: m.respuestaA.texto, autorNombre: m.respuestaA.autor.nombre }
        : null,
      reenviado: m.reenviadoDeId !== null,
      adjuntoTipo: m.adjuntoTipo,
      adjuntoUrl: m.adjuntoUrl,
      adjuntoUbicacionNombre: m.adjuntoUbicacionNombre,
      adjuntoUbicacionLat: m.adjuntoUbicacionLat,
      adjuntoUbicacionLon: m.adjuntoUbicacionLon,
      adjuntoRutaDistanciaKm: m.adjuntoRutaDistanciaKm,
      adjuntoRutaDuracionSeg: m.adjuntoRutaDuracionSeg,
      adjuntoRutaPuntos: m.adjuntoRutaPuntos,
      adjuntoArchivoNombre: m.adjuntoArchivoNombre,
      adjuntoArchivoTamanoKb: m.adjuntoArchivoTamanoKb,
      adjuntoAudioDuracionSeg: m.adjuntoAudioDuracionSeg,
      fijado: m.fijado,
      reacciones: m.reacciones,
      encuesta: m.encuesta
        ? {
            id: m.encuesta.id,
            anonima: m.encuesta.anonima,
            opciones: m.encuesta.opciones.map((o) => ({
              id: o.id,
              texto: o.texto,
              votos: o.votos.length,
              votantes: m.encuesta!.anonima
                ? []
                : o.votos.map((v) => v.miembro),
            })),
            totalVotos: m.encuesta.opciones.reduce(
              (acc, o) => acc + o.votos.length,
              0,
            ),
            totalMiembros,
            miVotoOpcionId:
              m.encuesta.opciones.find((o) =>
                o.votos.some((v) => v.miembro.id === miembroId),
              )?.id ?? null,
          }
        : null,
    };
  }

  // marcar-leido explícito, sin re-listar los mensajes — para cuando el motor
  // de chat en vivo ya tiene los mensajes vía socket y solo necesita bajar el
  // cursor de lectura.
  async marcarLeido(sala: string, miembroId: number) {
    this.verificarAcceso(sala, miembroId);
    const ahora = new Date();
    await this.prisma.lecturaChat.upsert({
      where: { miembroId_sala: { miembroId, sala } },
      create: { miembroId, sala, leidoHasta: ahora },
      update: { leidoHasta: ahora },
    });
    this.gateway.emitir(sala, 'chat:leido', {
      sala,
      miembroId,
      hasta: ahora.toISOString(),
    });
    return { ok: true };
  }

  // Silenciar solo afecta el push del sistema (ver notificarPush) — el
  // mensaje en vivo por WebSocket sigue llegando igual mientras la app está
  // abierta, exactamente como el "silenciar" de WhatsApp.
  async actualizarSilenciado(
    sala: string,
    miembroId: number,
    silenciado: boolean,
  ) {
    this.verificarAcceso(sala, miembroId);
    await this.prisma.lecturaChat.upsert({
      where: { miembroId_sala: { miembroId, sala } },
      create: { miembroId, sala, leidoHasta: new Date(0), silenciado },
      update: { silenciado },
    });
    return { ok: true, silenciado };
  }

  async obtenerSilenciado(sala: string, miembroId: number) {
    this.verificarAcceso(sala, miembroId);
    const lectura = await this.prisma.lecturaChat.findUnique({
      where: { miembroId_sala: { miembroId, sala } },
      select: { silenciado: true },
    });
    return { silenciado: lectura?.silenciado ?? false };
  }

  async enviarMensaje(
    sala: string,
    autorId: number,
    dto: MensajeDto,
    reenviadoDeId?: number,
  ) {
    this.verificarAcceso(sala, autorId);
    if (sala === SALA_GRUPAL) await this.verificarNormasGrupal(autorId);
    await this.verificarSinBloqueo(sala, autorId);

    const texto = dto.texto?.trim() ?? '';
    if (!texto && !dto.adjuntoTipo) {
      throw new BadRequestException('El mensaje necesita texto o un adjunto');
    }

    let respuestaAId: number | null = null;
    if (dto.respuestaAId) {
      const objetivo = await this.prisma.mensajeChat.findUnique({
        where: { id: dto.respuestaAId },
      });
      // Hilo de un solo nivel (mismo criterio que ComentarioPost/ComentarioHistoria):
      // se ignora en silencio si el objetivo no es de esta sala o ya es a su vez una respuesta.
      if (objetivo && objetivo.sala === sala && !objetivo.respuestaAId) {
        respuestaAId = objetivo.id;
      }
    }

    // Un reenvío es una copia del servidor; todo lo demás lo envía el teléfono
    // y debe tener permiso sobre el adjunto.
    const crear = (db: Db) =>
      db.mensajeChat.create({
        data: {
          sala,
          autorId,
          texto,
          referenciaTipo: dto.referenciaTipo,
          referenciaId: dto.referenciaId,
          respuestaAId,
          reenviadoDeId: reenviadoDeId ?? null,
          adjuntoTipo: dto.adjuntoTipo,
          adjuntoUrl: dto.adjuntoUrl,
          adjuntoUbicacionNombre: dto.adjuntoUbicacionNombre,
          adjuntoUbicacionLat: dto.adjuntoUbicacionLat,
          adjuntoUbicacionLon: dto.adjuntoUbicacionLon,
          adjuntoRutaDistanciaKm: dto.adjuntoRutaDistanciaKm,
          adjuntoRutaDuracionSeg: dto.adjuntoRutaDuracionSeg,
          adjuntoRutaPuntos: dto.adjuntoRutaPuntos,
          adjuntoArchivoNombre: dto.adjuntoArchivoNombre,
          adjuntoArchivoTamanoKb: dto.adjuntoArchivoTamanoKb,
          adjuntoAudioDuracionSeg: dto.adjuntoAudioDuracionSeg,
        },
        include: {
          autor: { select: { id: true, nombre: true, fotoUrl: true } },
          respuestaA: { include: { autor: { select: { nombre: true } } } },
          reacciones: { select: { miembroId: true, emoji: true } },
          encuesta: {
            include: {
              opciones: {
                include: {
                  votos: {
                    select: {
                      miembro: {
                        select: { id: true, nombre: true, fotoUrl: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      });

    const [mensaje, totalMiembros] = await Promise.all([
      reenviadoDeId
        ? copiarConArchivo(
            this.prisma,
            dto.adjuntoUrl,
            (db) =>
              db.mensajeChat.findUnique({
                where: { id: reenviadoDeId },
              }),
            crear,
          )
        : publicarConArchivos(
            this.prisma,
            { urls: [dto.adjuntoUrl], dueno: autorId },
            crear,
          ),
      this.prisma.miembro.count(),
    ]);

    await this.prisma.lecturaChat.upsert({
      where: { miembroId_sala: { miembroId: autorId, sala } },
      create: { miembroId: autorId, sala, leidoHasta: mensaje.createdAt },
      update: { leidoHasta: mensaje.createdAt },
    });

    const resultado = this.serializarMensaje(mensaje, autorId, totalMiembros);
    this.gateway.emitir(sala, 'chat:mensaje', resultado);

    // Si el destinatario ya está conectado en este preciso momento, se marca
    // "entregado" de inmediato en vez de esperar a que abra/entre a la sala.
    const par = this.parseSalaIndividual(sala);
    if (par) {
      const otroId = par[0] === autorId ? par[1] : par[0];
      if (this.presencia.estaConectado(otroId)) {
        await this.prisma.lecturaChat.upsert({
          where: { miembroId_sala: { miembroId: otroId, sala } },
          create: {
            miembroId: otroId,
            sala,
            leidoHasta: new Date(0),
            entregadoHasta: mensaje.createdAt,
          },
          update: { entregadoHasta: mensaje.createdAt },
        });
        this.gateway.emitir(sala, 'chat:entregado', {
          sala,
          miembroId: otroId,
          hasta: mensaje.createdAt.toISOString(),
        });
      }
    }

    await this.notificarPush(
      sala,
      autorId,
      mensaje.autor.nombre,
      texto,
      mensaje.autor.fotoUrl,
    );

    return resultado;
  }

  // Push real (llega con la app cerrada/pantalla bloqueada) — solo a quien
  // no tenga el socket conectado ahora mismo (ya le llegó en vivo) ni tenga
  // esta sala silenciada.
  private async notificarPush(
    sala: string,
    autorId: number,
    autorNombre: string,
    texto: string,
    autorFotoUrl: string | null = null,
  ) {
    let destinatarios: number[];
    const par = this.parseSalaIndividual(sala);
    if (par) {
      destinatarios = [par[0] === autorId ? par[1] : par[0]];
    } else if (sala === SALA_GRUPAL) {
      const miembros = await this.prisma.miembro.findMany({
        where: { id: { not: autorId } },
        select: { id: true },
      });
      destinatarios = miembros.map((m) => m.id);
    } else {
      return;
    }

    const candidatos = destinatarios.filter(
      (id) => !this.presencia.estaConectado(id),
    );
    if (candidatos.length === 0) return;

    const lecturas = await this.prisma.lecturaChat.findMany({
      where: { sala, miembroId: { in: candidatos } },
      select: { miembroId: true, silenciado: true },
    });
    const silenciados = new Set(
      lecturas.filter((l) => l.silenciado).map((l) => l.miembroId),
    );
    const finales = candidatos.filter((id) => !silenciados.has(id));
    if (finales.length === 0) return;

    const previa =
      texto.length > LARGO_PREVIA_PUSH
        ? `${texto.slice(0, LARGO_PREVIA_PUSH)}…`
        : texto;

    await this.notificacionesPushService.enviarAMiembros(finales, {
      titulo: sala === SALA_GRUPAL ? `${autorNombre} (grupal)` : autorNombre,
      cuerpo: previa || 'Te envió un adjunto',
      url: `/chat/${sala}`,
      categoria: 'chat',
      remitente: autorNombre,
      avatarUrl: autorFotoUrl,
      grupo: `chat:${sala}`,
    });
  }

  async reaccionar(mensajeId: number, miembroId: number, emoji: string) {
    const mensaje = await this.prisma.mensajeChat.findUnique({
      where: { id: mensajeId },
    });
    if (!mensaje) throw new NotFoundException('Mensaje no encontrado');
    this.verificarAcceso(mensaje.sala, miembroId);

    const existente = await this.prisma.reaccionMensajeChat.findUnique({
      where: { mensajeId_miembroId: { mensajeId, miembroId } },
    });

    let emojiFinal: string | null;
    if (existente && existente.emoji === emoji) {
      await this.prisma.reaccionMensajeChat.delete({
        where: { id: existente.id },
      });
      emojiFinal = null;
    } else {
      await this.prisma.reaccionMensajeChat.upsert({
        where: { mensajeId_miembroId: { mensajeId, miembroId } },
        create: { mensajeId, miembroId, emoji },
        update: { emoji },
      });
      emojiFinal = emoji;
    }

    this.gateway.emitir(mensaje.sala, 'chat:reaccion', {
      mensajeId,
      sala: mensaje.sala,
      miembroId,
      emoji: emojiFinal,
    });
    return { emoji: emojiFinal };
  }

  async eliminarMensaje(
    mensajeId: number,
    miembroId: number,
    modo: 'todos' | 'mi',
    esAdmin: boolean,
  ) {
    const mensaje = await this.prisma.mensajeChat.findUnique({
      where: { id: mensajeId },
    });
    if (!mensaje) throw new NotFoundException('Mensaje no encontrado');
    this.verificarAcceso(mensaje.sala, miembroId);

    if (modo === 'mi') {
      await this.prisma.mensajeChatOculto.upsert({
        where: { mensajeId_miembroId: { mensajeId, miembroId } },
        create: { mensajeId, miembroId },
        update: {},
      });
      return { ok: true };
    }

    if (mensaje.autorId !== miembroId && !esAdmin) {
      throw new ForbiddenException(
        'Solo el autor puede eliminar el mensaje para todos',
      );
    }

    // Una respuesta/reenvío que apuntaba a este mensaje sobrevive, solo pierde
    // la cita (no se borra en cascada — es contenido real de la conversación).
    await this.prisma.mensajeChat.updateMany({
      where: { respuestaAId: mensajeId },
      data: { respuestaAId: null },
    });
    await this.prisma.mensajeChat.updateMany({
      where: { reenviadoDeId: mensajeId },
      data: { reenviadoDeId: null },
    });
    await this.prisma.reaccionMensajeChat.deleteMany({
      where: { mensajeId },
    });
    await this.prisma.mensajeChatOculto.deleteMany({ where: { mensajeId } });
    const encuesta = await this.prisma.encuestaChat.findUnique({
      where: { mensajeId },
    });
    if (encuesta) {
      await this.prisma.votoEncuestaChat.deleteMany({
        where: { encuestaId: encuesta.id },
      });
      await this.prisma.opcionEncuestaChat.deleteMany({
        where: { encuestaId: encuesta.id },
      });
      await this.prisma.encuestaChat.delete({ where: { id: encuesta.id } });
    }
    await this.prisma.mensajeChat.delete({ where: { id: mensajeId } });
    await borrarArchivoSiNadieLoUsa(this.prisma, mensaje.adjuntoUrl);

    this.gateway.emitir(mensaje.sala, 'chat:mensaje-eliminado', {
      mensajeId,
      sala: mensaje.sala,
    });
    return { ok: true };
  }

  // Fijar/desfijar (toggle). En el grupal, hasta MAX_FIJADOS_GRUPAL, solo el
  // admin global; en un DM, hasta MAX_FIJADOS_DM (1), cualquiera de los 2
  // participantes (ya garantizado por verificarAcceso). Desfijar no tiene
  // tope que validar, así que se resuelve antes de revisar el cupo.
  async fijarMensaje(mensajeId: number, miembroId: number, esAdmin: boolean) {
    const mensaje = await this.prisma.mensajeChat.findUnique({
      where: { id: mensajeId },
    });
    if (!mensaje) throw new NotFoundException('Mensaje no encontrado');
    this.verificarAcceso(mensaje.sala, miembroId);

    const esGrupal = mensaje.sala === SALA_GRUPAL;
    if (esGrupal && !esAdmin) {
      throw new ForbiddenException(
        'Solo el admin puede fijar mensajes en el chat grupal',
      );
    }

    if (mensaje.fijado) {
      await this.prisma.mensajeChat.update({
        where: { id: mensajeId },
        data: { fijado: false, fijadoEn: null },
      });
      this.gateway.emitir(mensaje.sala, 'chat:fijado', {
        mensajeId,
        sala: mensaje.sala,
        fijado: false,
      });
      return { fijado: false };
    }

    const max = esGrupal ? MAX_FIJADOS_GRUPAL : MAX_FIJADOS_DM;
    const cantidadActual = await this.prisma.mensajeChat.count({
      where: { sala: mensaje.sala, fijado: true },
    });
    if (cantidadActual >= max) {
      throw new BadRequestException(
        esGrupal
          ? `Ya hay ${MAX_FIJADOS_GRUPAL} mensajes fijados. Desfija uno para poder fijar este.`
          : 'Ya hay un mensaje fijado en esta conversación. Desfíjalo para poder fijar este.',
      );
    }

    await this.prisma.mensajeChat.update({
      where: { id: mensajeId },
      data: { fijado: true, fijadoEn: new Date() },
    });
    this.gateway.emitir(mensaje.sala, 'chat:fijado', {
      mensajeId,
      sala: mensaje.sala,
      fijado: true,
    });
    return { fijado: true };
  }

  async mensajesFijados(sala: string, miembroId: number) {
    this.verificarAcceso(sala, miembroId);
    const mensajes = await this.prisma.mensajeChat.findMany({
      where: { sala, fijado: true },
      orderBy: { fijadoEn: 'desc' },
      include: { autor: { select: { nombre: true, fotoUrl: true } } },
    });
    return mensajes.map((m) => ({
      id: m.id,
      texto: m.texto,
      autorNombre: m.autor.nombre,
      autorFotoUrl: m.autor.fotoUrl,
      createdAt: m.createdAt,
      adjuntoTipo: m.adjuntoTipo,
    }));
  }

  // Encuesta: solo en el chat grupal, cualquiera puede crearla. Se guarda
  // como un MensajeChat normal (adjuntoTipo:"encuesta", pregunta = texto) con
  // un EncuestaChat colgado — eliminarla es eliminarMensaje(modo:"todos")
  // sobre ese mensaje, mismo permiso (autor o admin) que ya existe ahí.
  async crearEncuesta(
    sala: string,
    autorId: number,
    pregunta: string,
    opciones: string[],
    anonima: boolean,
  ) {
    this.verificarAcceso(sala, autorId);
    if (sala !== SALA_GRUPAL) {
      throw new ForbiddenException(
        'Las encuestas solo están disponibles en el chat grupal',
      );
    }
    await this.verificarNormasGrupal(autorId);

    const preguntaLimpia = pregunta.trim();
    const opcionesLimpias = opciones
      .map((o) => o.trim())
      .filter((o) => o.length > 0);
    if (!preguntaLimpia) {
      throw new BadRequestException('La encuesta necesita una pregunta');
    }
    if (opcionesLimpias.length < 2 || opcionesLimpias.length > 10) {
      throw new BadRequestException('Elige entre 2 y 10 opciones');
    }

    const [mensaje, totalMiembros] = await Promise.all([
      this.prisma.mensajeChat.create({
        data: {
          sala,
          autorId,
          texto: preguntaLimpia,
          adjuntoTipo: 'encuesta',
          encuesta: {
            create: {
              anonima,
              opciones: { create: opcionesLimpias.map((texto) => ({ texto })) },
            },
          },
        },
        include: {
          autor: { select: { id: true, nombre: true, fotoUrl: true } },
          respuestaA: { include: { autor: { select: { nombre: true } } } },
          reacciones: { select: { miembroId: true, emoji: true } },
          encuesta: {
            include: {
              opciones: {
                include: {
                  votos: {
                    select: {
                      miembro: {
                        select: { id: true, nombre: true, fotoUrl: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      }),
      this.prisma.miembro.count(),
    ]);

    await this.prisma.lecturaChat.upsert({
      where: { miembroId_sala: { miembroId: autorId, sala } },
      create: { miembroId: autorId, sala, leidoHasta: mensaje.createdAt },
      update: { leidoHasta: mensaje.createdAt },
    });

    const resultado = this.serializarMensaje(mensaje, autorId, totalMiembros);
    this.gateway.emitir(sala, 'chat:mensaje', resultado);
    return resultado;
  }

  async votarEncuesta(mensajeId: number, miembroId: number, opcionId: number) {
    const mensaje = await this.prisma.mensajeChat.findUnique({
      where: { id: mensajeId },
      include: { encuesta: { include: { opciones: true } } },
    });
    if (!mensaje || !mensaje.encuesta) {
      throw new NotFoundException('Encuesta no encontrada');
    }
    this.verificarAcceso(mensaje.sala, miembroId);

    const opcionValida = mensaje.encuesta.opciones.some(
      (o) => o.id === opcionId,
    );
    if (!opcionValida) {
      throw new BadRequestException('Esa opción no pertenece a esta encuesta');
    }

    await this.prisma.votoEncuestaChat.upsert({
      where: {
        encuestaId_miembroId: { encuestaId: mensaje.encuesta.id, miembroId },
      },
      create: { encuestaId: mensaje.encuesta.id, opcionId, miembroId },
      update: { opcionId },
    });

    const [opcionesConVotos, totalMiembros] = await Promise.all([
      this.prisma.opcionEncuestaChat.findMany({
        where: { encuestaId: mensaje.encuesta.id },
        include: {
          votos: {
            select: {
              miembro: { select: { id: true, nombre: true, fotoUrl: true } },
            },
          },
        },
      }),
      this.prisma.miembro.count(),
    ]);
    const anonima = mensaje.encuesta.anonima;
    const resultadoOpciones = opcionesConVotos.map((o) => ({
      id: o.id,
      texto: o.texto,
      votos: o.votos.length,
      votantes: anonima ? [] : o.votos.map((v) => v.miembro),
    }));
    const totalVotos = resultadoOpciones.reduce((acc, o) => acc + o.votos, 0);

    this.gateway.emitir(mensaje.sala, 'chat:encuesta', {
      mensajeId,
      sala: mensaje.sala,
      opciones: resultadoOpciones,
      totalVotos,
      totalMiembros,
    });

    return {
      id: mensaje.encuesta.id,
      anonima,
      opciones: resultadoOpciones,
      totalVotos,
      totalMiembros,
      miVotoOpcionId: opcionId,
    };
  }

  // Borrado real (no "oculto para mí") de los mensajes que ya superaron su
  // vigencia — DIAS_VIGENCIA_GRUPAL para el grupal, DIAS_VIGENCIA_CHAT para
  // un DM — llamado por ChatLimpiezaScheduler una vez al día. Mismo orden de
  // borrado que eliminarMensaje() (limpiar referencias antes de borrar), pero
  // en lote por antigüedad en vez de por id puntual.
  async purgarMensajesVencidos(): Promise<number> {
    const limiteGrupal = this.limiteVigencia(true);
    const limiteDm = this.limiteVigencia(false);
    const vencidos = await this.prisma.mensajeChat.findMany({
      where: {
        OR: [
          { sala: SALA_GRUPAL, createdAt: { lt: limiteGrupal } },
          { sala: { not: SALA_GRUPAL }, createdAt: { lt: limiteDm } },
        ],
      },
      select: { id: true, adjuntoUrl: true },
    });
    if (vencidos.length === 0) return 0;

    const ids = vencidos.map((m) => m.id);
    const urlsAdjuntos = [
      ...new Set(
        vencidos.map((m) => m.adjuntoUrl).filter((url): url is string => !!url),
      ),
    ];
    await this.prisma.mensajeChat.updateMany({
      where: { respuestaAId: { in: ids } },
      data: { respuestaAId: null },
    });
    await this.prisma.mensajeChat.updateMany({
      where: { reenviadoDeId: { in: ids } },
      data: { reenviadoDeId: null },
    });
    await this.prisma.reaccionMensajeChat.deleteMany({
      where: { mensajeId: { in: ids } },
    });
    await this.prisma.mensajeChatOculto.deleteMany({
      where: { mensajeId: { in: ids } },
    });
    const encuestas = await this.prisma.encuestaChat.findMany({
      where: { mensajeId: { in: ids } },
      select: { id: true },
    });
    if (encuestas.length > 0) {
      const encuestaIds = encuestas.map((e) => e.id);
      await this.prisma.votoEncuestaChat.deleteMany({
        where: { encuestaId: { in: encuestaIds } },
      });
      await this.prisma.opcionEncuestaChat.deleteMany({
        where: { encuestaId: { in: encuestaIds } },
      });
      await this.prisma.encuestaChat.deleteMany({
        where: { id: { in: encuestaIds } },
      });
    }
    await this.prisma.mensajeChat.deleteMany({ where: { id: { in: ids } } });
    for (const url of urlsAdjuntos) {
      await borrarArchivoSiNadieLoUsa(this.prisma, url);
    }

    return ids.length;
  }

  // Server-side, un solo request con loop interno por destinatario — mismo
  // patrón que PostsService.compartir(), no el patrón cliente-hace-loop que
  // hoy usa el flujo de compartir emprendedor desde Impulsa.
  async reenviarMensaje(
    mensajeId: number,
    autorId: number,
    destinatarioIds: number[],
  ) {
    const original = await this.prisma.mensajeChat.findUnique({
      where: { id: mensajeId },
    });
    if (!original) throw new NotFoundException('Mensaje no encontrado');
    this.verificarAcceso(original.sala, autorId);
    if (original.adjuntoTipo === 'encuesta') {
      throw new BadRequestException('No se puede reenviar una encuesta');
    }

    const idsUnicos = [...new Set(destinatarioIds)].filter(
      (id) => id !== autorId,
    );
    if (
      idsUnicos.length === 0 ||
      idsUnicos.length > MAX_REENVIO_DESTINATARIOS
    ) {
      throw new BadRequestException(
        `Elige entre 1 y ${MAX_REENVIO_DESTINATARIOS} destinatarios`,
      );
    }
    const destinatarios = await this.prisma.miembro.findMany({
      where: { id: { in: idsUnicos } },
    });
    if (destinatarios.length !== idsUnicos.length) {
      throw new BadRequestException('Uno de los destinatarios no existe');
    }

    for (const destinatarioId of idsUnicos) {
      const sala = this.salaIndividual(autorId, destinatarioId);
      await this.enviarMensaje(
        sala,
        autorId,
        {
          texto: original.texto,
          adjuntoTipo: original.adjuntoTipo as MensajeDto['adjuntoTipo'],
          adjuntoUrl: original.adjuntoUrl ?? undefined,
          adjuntoUbicacionNombre: original.adjuntoUbicacionNombre ?? undefined,
          adjuntoUbicacionLat: original.adjuntoUbicacionLat ?? undefined,
          adjuntoUbicacionLon: original.adjuntoUbicacionLon ?? undefined,
          adjuntoRutaDistanciaKm: original.adjuntoRutaDistanciaKm ?? undefined,
          adjuntoRutaDuracionSeg: original.adjuntoRutaDuracionSeg ?? undefined,
          adjuntoRutaPuntos: original.adjuntoRutaPuntos ?? undefined,
          adjuntoArchivoNombre: original.adjuntoArchivoNombre ?? undefined,
          adjuntoArchivoTamanoKb: original.adjuntoArchivoTamanoKb ?? undefined,
          adjuntoAudioDuracionSeg:
            original.adjuntoAudioDuracionSeg ?? undefined,
        },
        mensajeId,
      );
    }
    return { reenviadoA: idsUnicos.length };
  }

  // Cursores de lectura/entrega de una sala — usado por el frontend para
  // calcular los checks de enviado/entregado/leído de sus propios mensajes
  // (con quién comparar depende de sala, ver useConversacion.ts).
  async lecturaDeSala(sala: string, miembroId: number) {
    this.verificarAcceso(sala, miembroId);
    const lecturas = await this.prisma.lecturaChat.findMany({
      where: { sala },
    });
    return lecturas.map((l) => ({
      miembroId: l.miembroId,
      leidoHasta: l.leidoHasta,
      entregadoHasta: l.entregadoHasta,
    }));
  }

  // Estado combinado para el encabezado del chat 1 a 1 (prioridad de mayor a
  // menor): patinando ahora/en ruta > en línea > última conexión.
  async estadoDeMiembro(otroId: number, miembroIdActual: number) {
    if (await this.bloqueos.hayBloqueoEntre(otroId, miembroIdActual)) {
      return { patinando: null, enLinea: false, ultimaConexion: null };
    }
    const limite = new Date(
      Date.now() - HORAS_VIGENCIA_PATINANDO * 60 * 60 * 1000,
    );
    const ubicacion = await this.prisma.ubicacionActiva.findUnique({
      where: { miembroId: otroId },
    });
    const patinando =
      ubicacion && ubicacion.actualizadoEn >= limite
        ? (ubicacion.modo as 'patinando' | 'ruta')
        : null;

    const enLinea = this.presencia.estaConectado(otroId);
    const miembro = await this.prisma.miembro.findUnique({
      where: { id: otroId },
      select: { ultimaConexion: true },
    });

    return {
      patinando,
      enLinea,
      ultimaConexion: miembro?.ultimaConexion ?? null,
    };
  }

  async miembros(miembroIdActual: number) {
    const ocultos = await this.bloqueos.ocultosPara(miembroIdActual);
    return this.prisma.miembro.findMany({
      where: ocultos.length > 0 ? { id: { notIn: ocultos } } : undefined,
      orderBy: { nombre: 'asc' },
      select: { id: true, nombre: true, fotoUrl: true, categoria: true },
    });
  }

  // Mismo criterio que `conversaciones()`: no hay forma de indexar las salas
  // DM por participante, así que se traen todos los mensajes de tipo "post" o
  // "emprendedor" no míos y se filtra en memoria cuáles salas me incluyen.
  async compartidosSinLeer(miembroId: number) {
    // Esta consulta ya está acotada a salas "dm-*" más abajo, así que siempre
    // usa la vigencia de DM.
    const limite = this.limiteVigencia(false);

    const ocultos = await this.bloqueos.ocultosPara(miembroId);
    const mensajes = await this.prisma.mensajeChat.findMany({
      where: {
        referenciaTipo: { in: ['post', 'emprendedor'] },
        autorId: {
          not: miembroId,
          ...(ocultos.length > 0 ? { notIn: ocultos } : {}),
        },
        sala: { startsWith: 'dm-' },
        createdAt: { gte: limite },
      },
      orderBy: { createdAt: 'desc' },
      include: { autor: { select: { nombre: true, fotoUrl: true } } },
    });

    const propias = mensajes.filter((m) => {
      const par = this.parseSalaIndividual(m.sala);
      return par !== null && par.includes(miembroId);
    });
    if (propias.length === 0) return [];

    const salas = [...new Set(propias.map((m) => m.sala))];
    const lecturas = await this.prisma.lecturaChat.findMany({
      where: { miembroId, sala: { in: salas } },
    });
    const leidoHastaPorSala = new Map(
      lecturas.map((l) => [l.sala, l.leidoHasta]),
    );

    return propias
      .filter(
        (m) => m.createdAt > (leidoHastaPorSala.get(m.sala) ?? new Date(0)),
      )
      .map((m) => ({
        mensajeId: m.id,
        sala: m.sala,
        tipo: m.referenciaTipo as 'post' | 'emprendedor',
        referenciaId: m.referenciaId as number,
        autorNombre: m.autor.nombre,
        autorFotoUrl: m.autor.fotoUrl,
        createdAt: m.createdAt,
      }));
  }
}
