// Prueba del envío con Firebase y Web Push SIMULADOS: no sale nada a la red.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return */
const sendEachForMulticast = jest.fn();
const sendNotification = jest.fn();

jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('web-push', () => ({
  setVapidDetails: jest.fn(),
  sendNotification: (...args: unknown[]) => sendNotification(...args),
}));
jest.mock('firebase-admin/app', () => ({
  getApps: () => [{}],
  initializeApp: jest.fn(),
  cert: jest.fn(),
}));
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: () => ({
    sendEachForMulticast: (...args: unknown[]) => sendEachForMulticast(...args),
  }),
}));

import { NotificacionesPushService } from './notificaciones-push.service';
import { AZUL, DORADO, ROJO } from './categorias-push';

function crearServicio() {
  const prisma = {
    suscripcionPush: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ endpoint: 'e1', p256dh: 'p', auth: 'a' }]),
      deleteMany: jest.fn(),
    },
    tokenPushNativo: {
      findMany: jest.fn().mockResolvedValue([{ token: 't1' }]),
      deleteMany: jest.fn(),
    },
  };
  return new NotificacionesPushService(prisma as any);
}

describe('NotificacionesPushService (aviso fuera de la app)', () => {
  beforeEach(() => {
    sendEachForMulticast.mockReset().mockResolvedValue({ responses: [] });
    sendNotification.mockReset().mockResolvedValue({});
  });

  it('usa el canal y el color de la categoría, sin imagen grande', async () => {
    await crearServicio().enviarAMiembros([1], {
      titulo: 'Camila',
      cuerpo: 'Hola',
      categoria: 'chat',
    });
    const mensaje = sendEachForMulticast.mock.calls[0][0] as {
      android: { notification: Record<string, unknown> };
    };
    expect(mensaje.android.notification).toMatchObject({
      channelId: 'legion_chat',
      color: AZUL,
    });
    expect(mensaje.android.notification).not.toHaveProperty('imageUrl');
  });

  it('el color del aviso pisa al de la categoría', async () => {
    await crearServicio().enviarAMiembros([1], {
      titulo: 'Actividad cancelada',
      cuerpo: 'x',
      categoria: 'agenda',
      color: ROJO,
    });
    const mensaje = sendEachForMulticast.mock.calls[0][0] as {
      android: { notification: Record<string, unknown> };
    };
    expect(mensaje.android.notification).toMatchObject({
      channelId: 'legion_agenda',
      color: ROJO,
    });
  });

  it('sin categoría sale por el canal general de siempre', async () => {
    await crearServicio().enviarAMiembros([1], { titulo: 'a', cuerpo: 'b' });
    const mensaje = sendEachForMulticast.mock.calls[0][0] as {
      android: { notification: Record<string, unknown> };
    };
    expect(mensaje.android.notification).toMatchObject({
      channelId: 'legion_alertas',
      color: DORADO,
    });
  });

  it('a la web solo le llega título, texto y dirección', async () => {
    await crearServicio().enviarAMiembros([1], {
      titulo: 'T',
      cuerpo: 'C',
      url: '/perfil',
      categoria: 'agenda',
      color: ROJO,
    });
    const cuerpoWeb = JSON.parse(sendNotification.mock.calls[0][1]);
    expect(cuerpoWeb).toEqual({ titulo: 'T', cuerpo: 'C', url: '/perfil' });
  });
});
