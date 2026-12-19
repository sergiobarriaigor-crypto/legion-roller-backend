import { Injectable, Logger } from '@nestjs/common';
import * as webpush from 'web-push';
import {
  getApps,
  initializeApp,
  cert,
  type ServiceAccount,
} from 'firebase-admin/app';
import { getMessaging, type MulticastMessage } from 'firebase-admin/messaging';
import { PrismaService } from '../prisma/prisma.service';
import { PushSuscripcionDto } from './dto/push-suscripcion.dto';
import {
  CATEGORIAS_PUSH,
  GLIFO_POR_CATEGORIA,
  type CategoriaPush,
  type GlifoPush,
} from './categorias-push';

interface PayloadPush {
  titulo: string;
  cuerpo: string;
  url?: string;
  // Sin categoría, el aviso sale por el canal general de siempre.
  categoria?: CategoriaPush;
  // Color del círculo del ícono (por defecto, el de la categoría).
  color?: string;
  // Solo para la app nueva (el resto lo ignora): quien interactúa (su foto o,
  // si no tiene, su inicial), el dibujito de la insignia y la clave para
  // juntar varios avisos en uno (p. ej. los mensajes de un mismo chat).
  remitente?: string;
  avatarUrl?: string | null;
  glifo?: GlifoPush;
  grupo?: string;
  // Con `grupo`: cada aviso nuevo REEMPLAZA al anterior del mismo grupo en vez
  // de sumarse a él (p. ej. «me gusta» de una misma publicación: el título ya
  // trae a todos, no hay una lista de mensajes). Sin esto, `grupo` junta los
  // textos en una lista, como el chat.
  reemplaza?: boolean;
}

@Injectable()
export class NotificacionesPushService {
  private readonly logger = new Logger(NotificacionesPushService.name);

  constructor(private prisma: PrismaService) {
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT ?? 'mailto:admin@legionroller.local',
      process.env.VAPID_PUBLIC_KEY ?? '',
      process.env.VAPID_PRIVATE_KEY ?? '',
    );

    // Push nativo (app Android vía Capacitor) usa Firebase Cloud Messaging,
    // un mecanismo de envío totalmente aparte de Web Push/VAPID de arriba.
    // FIREBASE_SERVICE_ACCOUNT_JSON contiene el contenido completo del
    // archivo de cuenta de servicio (descargado desde Firebase Console >
    // Configuración del proyecto > Cuentas de servicio > Generar nueva
    // clave privada) como una sola variable de entorno -- nunca se commitea
    // al repo, es una credencial con permiso para enviar push a cualquier
    // dispositivo del proyecto. Si no está configurada, se omite el envío
    // nativo en silencio (mismo criterio que las VAPID keys vacías arriba)
    // en vez de tumbar el arranque del backend.
    if (!getApps().length) {
      const credencialJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      if (credencialJson) {
        try {
          initializeApp({
            credential: cert(JSON.parse(credencialJson) as ServiceAccount),
          });
        } catch (err) {
          this.logger.warn(`No se pudo inicializar Firebase Admin: ${err}`);
        }
      } else {
        this.logger.warn(
          'FIREBASE_SERVICE_ACCOUNT_JSON no configurada -- el push nativo (app Android) está desactivado.',
        );
      }
    }
  }

  async guardarSuscripcion(miembroId: number, dto: PushSuscripcionDto) {
    await this.prisma.suscripcionPush.upsert({
      where: { endpoint: dto.endpoint },
      create: {
        miembroId,
        endpoint: dto.endpoint,
        p256dh: dto.keys.p256dh,
        auth: dto.keys.auth,
      },
      update: {
        miembroId,
        p256dh: dto.keys.p256dh,
        auth: dto.keys.auth,
      },
    });
    return { mensaje: 'Suscripción guardada' };
  }

  async eliminarSuscripcion(endpoint: string) {
    await this.prisma.suscripcionPush.deleteMany({ where: { endpoint } });
    return { mensaje: 'Suscripción eliminada' };
  }

  // Registra (o refresca) el token FCM de un dispositivo Android nativo. Un
  // mismo token puede reasignarse a otro miembro (reinstalación, logout +
  // login con otra cuenta en el mismo teléfono) -- upsert por token, igual
  // criterio que guardarSuscripcion() por endpoint.
  async guardarTokenNativo(
    miembroId: number,
    token: string,
    avisosNativos = false,
  ) {
    await this.prisma.tokenPushNativo.upsert({
      where: { token },
      create: { miembroId, token, avisosNativos },
      update: { miembroId, avisosNativos },
    });
    return { mensaje: 'Token nativo guardado' };
  }

  async eliminarTokenNativo(token: string) {
    await this.prisma.tokenPushNativo.deleteMany({ where: { token } });
    return { mensaje: 'Token nativo eliminado' };
  }

  // Envía el push a todos los dispositivos suscritos (broadcast a "todos los
  // usuarios de la Legión", sin filtrar por RSVP/interés).
  async enviarATodos(payload: PayloadPush) {
    const [suscripciones, tokensNativos] = await Promise.all([
      this.prisma.suscripcionPush.findMany(),
      this.prisma.tokenPushNativo.findMany(),
    ]);
    await Promise.all([
      this.enviarASuscripciones(suscripciones, payload),
      this.enviarATokensNativos(tokensNativos, payload),
    ]);
  }

  // Envía el push solo a los dispositivos de los miembros indicados (ver
  // RecordatoriosScheduler: solo quienes respondieron "Voy"/"Tal vez").
  async enviarAMiembros(miembroIds: number[], payload: PayloadPush) {
    if (miembroIds.length === 0) return;
    const [suscripciones, tokensNativos] = await Promise.all([
      this.prisma.suscripcionPush.findMany({
        where: { miembroId: { in: miembroIds } },
      }),
      this.prisma.tokenPushNativo.findMany({
        where: { miembroId: { in: miembroIds } },
      }),
    ]);
    await Promise.all([
      this.enviarASuscripciones(suscripciones, payload),
      this.enviarATokensNativos(tokensNativos, payload),
    ]);
  }

  // Si Firebase Admin no quedó inicializado (sin FIREBASE_SERVICE_ACCOUNT_JSON
  // configurada), se omite en silencio -- mismo criterio que las VAPID keys
  // vacías arriba, no debe tumbar el resto del envío (Web Push).
  private async enviarATokensNativos(
    dispositivos: { token: string; avisosNativos?: boolean }[],
    payload: PayloadPush,
  ) {
    if (dispositivos.length === 0 || !getApps().length) return;

    // Dos formatos según lo que sepa hacer la app de cada teléfono: la nueva
    // arma ella misma el aviso (necesita un mensaje «solo datos»); las
    // anteriores solo muestran el aviso que arma el sistema.
    const nuevos = dispositivos
      .filter((d) => d.avisosNativos === true)
      .map((d) => d.token);
    const clasicos = dispositivos
      .filter((d) => d.avisosNativos !== true)
      .map((d) => d.token);

    await Promise.all([
      this.enviarClasicos(clasicos, payload),
      this.enviarNuevos(nuevos, payload),
    ]);
  }

  private async enviarClasicos(tokens: string[], payload: PayloadPush) {
    if (tokens.length === 0) return;
    const categoria = CATEGORIAS_PUSH[payload.categoria ?? 'general'];
    await this.enviarLote(tokens, {
      notification: { title: payload.titulo, body: payload.cuerpo },
      data: payload.url ? { url: payload.url } : undefined,
      android: {
        priority: 'high',
        notification: {
          channelId: categoria.canal,
          color: payload.color ?? categoria.color,
          priority: 'max',
          visibility: 'public',
          // Misma etiqueta = el sistema reemplaza el aviso anterior en vez de
          // apilar otro (solo para los avisos que piden reemplazo).
          ...(payload.reemplaza && payload.grupo ? { tag: payload.grupo } : {}),
        },
      },
    });
  }

  // Mensaje «solo datos»: no trae bloque de notificación, así que el sistema
  // no muestra nada por su cuenta y la app (AvisosFirebaseService.java) arma
  // el aviso con foto, cuadro de color, insignia y agrupado. Todos los
  // valores van como texto (regla de FCM).
  private async enviarNuevos(tokens: string[], payload: PayloadPush) {
    if (tokens.length === 0) return;
    const categoriaId = payload.categoria ?? 'general';
    const categoria = CATEGORIAS_PUSH[categoriaId];
    const data: Record<string, string> = {
      v: '2',
      titulo: payload.titulo,
      cuerpo: payload.cuerpo,
      canal: categoria.canal,
      color: payload.color ?? categoria.color,
      glifo: payload.glifo ?? GLIFO_POR_CATEGORIA[categoriaId],
    };
    if (payload.url) data.url = payload.url;
    if (payload.grupo) data.grupo = payload.grupo;
    if (payload.grupo && payload.reemplaza) data.reemplaza = '1';
    if (payload.remitente) data.remitente = payload.remitente;
    if (payload.avatarUrl) data.avatar = payload.avatarUrl;
    await this.enviarLote(tokens, { data, android: { priority: 'high' } });
  }

  private async enviarLote(
    tokens: string[],
    mensaje: Omit<MulticastMessage, 'tokens'>,
  ) {
    try {
      const respuesta = await getMessaging().sendEachForMulticast({
        tokens,
        ...mensaje,
      });

      const tokensInvalidos: string[] = [];
      respuesta.responses.forEach((r, i) => {
        if (!r.success && r.error) {
          const codigo = r.error.code;
          if (
            codigo === 'messaging/registration-token-not-registered' ||
            codigo === 'messaging/invalid-registration-token'
          ) {
            tokensInvalidos.push(tokens[i]);
          } else {
            this.logger.warn(
              `Error enviando push nativo a ${tokens[i]}: ${r.error.message}`,
            );
          }
        }
      });
      if (tokensInvalidos.length > 0) {
        await this.prisma.tokenPushNativo.deleteMany({
          where: { token: { in: tokensInvalidos } },
        });
      }
    } catch (err) {
      this.logger.warn(`Error enviando push nativo (FCM): ${err}`);
    }
  }

  // Si un endpoint ya no es válido (dispositivo desinstaló la app / permiso
  // revocado), web-push responde 404/410 y se limpia esa fila (patrón
  // estándar de la librería).
  private async enviarASuscripciones(
    suscripciones: { endpoint: string; p256dh: string; auth: string }[],
    payload: PayloadPush,
  ) {
    // Web Push solo necesita lo que lee sw.js: la categoría y el color son de
    // la app Android.
    const cuerpo = JSON.stringify({
      titulo: payload.titulo,
      cuerpo: payload.cuerpo,
      url: payload.url,
    });

    await Promise.all(
      suscripciones.map(async (s) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: s.endpoint,
              keys: { p256dh: s.p256dh, auth: s.auth },
            },
            cuerpo,
          );
        } catch (err) {
          const statusCode = (err as { statusCode?: number }).statusCode;
          if (statusCode === 404 || statusCode === 410) {
            await this.eliminarSuscripcion(s.endpoint);
          } else {
            this.logger.warn(`Error enviando push a ${s.endpoint}: ${err}`);
          }
        }
      }),
    );
  }
}
