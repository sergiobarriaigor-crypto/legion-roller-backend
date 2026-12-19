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

describe('NotificacionesPushService (app nueva que arma el aviso)', () => {
  function crearConDispositivos(
    dispositivos: { token: string; avisosNativos?: boolean }[],
  ) {
    const prisma = {
      suscripcionPush: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn(),
      },
      tokenPushNativo: {
        findMany: jest.fn().mockResolvedValue(dispositivos),
        deleteMany: jest.fn(),
        upsert: jest.fn(),
      },
    };
    return { servicio: new NotificacionesPushService(prisma as any), prisma };
  }

  beforeEach(() => {
    sendEachForMulticast.mockReset().mockResolvedValue({ responses: [] });
    sendNotification.mockReset().mockResolvedValue({});
  });

  it('a la app nueva le manda solo datos y a la antigua el aviso de siempre', async () => {
    const { servicio } = crearConDispositivos([
      { token: 'viejo', avisosNativos: false },
      { token: 'sinmarca' },
      { token: 'nuevo', avisosNativos: true },
    ]);
    await servicio.enviarAMiembros([1], {
      titulo: 'Camila',
      cuerpo: 'Hola',
      url: '/chat/x',
      categoria: 'chat',
    });
    expect(sendEachForMulticast).toHaveBeenCalledTimes(2);
    const mensajes = sendEachForMulticast.mock.calls.map((c) => c[0]);
    const clasico = mensajes.find((m) => m.notification);
    const nuevo = mensajes.find((m) => !m.notification);
    expect(clasico.tokens).toEqual(['viejo', 'sinmarca']);
    expect(nuevo.tokens).toEqual(['nuevo']);
    expect(nuevo).not.toHaveProperty('notification');
    expect(nuevo.android.priority).toBe('high');
  });

  it('el mensaje de solo datos lleva canal, color, insignia, foto y grupo', async () => {
    const { servicio } = crearConDispositivos([
      { token: 'n', avisosNativos: true },
    ]);
    await servicio.enviarAMiembros([1], {
      titulo: 'A Camila le gusta tu publicación',
      cuerpo: 'Ruta del sábado',
      url: '/post?post=1',
      categoria: 'comunidad',
      remitente: 'Camila',
      avatarUrl: 'https://x.test/uploads/c.jpg',
      glifo: 'megusta',
      grupo: 'post:1',
    });
    const { data } = sendEachForMulticast.mock.calls[0][0] as {
      data: Record<string, string>;
    };
    expect(data).toEqual({
      v: '2',
      titulo: 'A Camila le gusta tu publicación',
      cuerpo: 'Ruta del sábado',
      canal: 'legion_comunidad',
      color: DORADO,
      glifo: 'megusta',
      url: '/post?post=1',
      grupo: 'post:1',
      remitente: 'Camila',
      avatar: 'https://x.test/uploads/c.jpg',
    });
    // FCM exige que todos los valores de "data" sean texto.
    expect(Object.values(data).every((v) => typeof v === 'string')).toBe(true);
  });

  it('sin insignia indicada usa la de la categoría y no manda campos vacíos', async () => {
    const { servicio } = crearConDispositivos([
      { token: 'n', avisosNativos: true },
    ]);
    await servicio.enviarAMiembros([1], {
      titulo: 'Actividad mañana',
      cuerpo: 'Salida nocturna',
      categoria: 'agenda',
      avatarUrl: null,
    });
    const { data } = sendEachForMulticast.mock.calls[0][0] as {
      data: Record<string, string>;
    };
    expect(data.glifo).toBe('agenda');
    expect(data).not.toHaveProperty('avatar');
    expect(data).not.toHaveProperty('url');
    expect(data).not.toHaveProperty('grupo');
  });

  it('si el aviso pide reemplazo, la app nueva lo sabe y la antigua usa etiqueta', async () => {
    const { servicio } = crearConDispositivos([
      { token: 'viejo', avisosNativos: false },
      { token: 'nuevo', avisosNativos: true },
    ]);
    await servicio.enviarAMiembros([1], {
      titulo: 'A Camila y Pedro les gusta tu publicación',
      cuerpo: 'Ruta',
      categoria: 'comunidad',
      grupo: 'megusta:post:7',
      reemplaza: true,
    });
    const mensajes = sendEachForMulticast.mock.calls.map((c) => c[0]);
    const nuevo = mensajes.find((m) => !m.notification);
    const clasico = mensajes.find((m) => m.notification);
    expect(nuevo.data.grupo).toBe('megusta:post:7');
    expect(nuevo.data.reemplaza).toBe('1');
    expect(clasico.android.notification.tag).toBe('megusta:post:7');
  });

  it('sin pedir reemplazo (chat) no manda esa marca ni etiqueta', async () => {
    const { servicio } = crearConDispositivos([
      { token: 'viejo', avisosNativos: false },
      { token: 'nuevo', avisosNativos: true },
    ]);
    await servicio.enviarAMiembros([1], {
      titulo: 'Camila',
      cuerpo: 'Hola',
      categoria: 'chat',
      grupo: 'chat:grupal',
    });
    const mensajes = sendEachForMulticast.mock.calls.map((c) => c[0]);
    const nuevo = mensajes.find((m) => !m.notification);
    const clasico = mensajes.find((m) => m.notification);
    expect(nuevo.data.grupo).toBe('chat:grupal');
    expect(nuevo.data).not.toHaveProperty('reemplaza');
    expect(clasico.android.notification).not.toHaveProperty('tag');
  });

  it('limpia el token inválido también en el formato nuevo', async () => {
    const { servicio, prisma } = crearConDispositivos([
      { token: 'muerto', avisosNativos: true },
    ]);
    sendEachForMulticast.mockResolvedValue({
      responses: [
        {
          success: false,
          error: { code: 'messaging/registration-token-not-registered' },
        },
      ],
    });
    await servicio.enviarAMiembros([1], { titulo: 'a', cuerpo: 'b' });
    expect(prisma.tokenPushNativo.deleteMany).toHaveBeenCalledWith({
      where: { token: { in: ['muerto'] } },
    });
  });

  it('guarda si el teléfono sabe armar el aviso (y por defecto no)', async () => {
    const { servicio, prisma } = crearConDispositivos([]);
    await servicio.guardarTokenNativo(5, 'tok');
    await servicio.guardarTokenNativo(5, 'tok', true);
    expect(prisma.tokenPushNativo.upsert).toHaveBeenNthCalledWith(1, {
      where: { token: 'tok' },
      create: { miembroId: 5, token: 'tok', avisosNativos: false },
      update: { miembroId: 5, avisosNativos: false },
    });
    expect(prisma.tokenPushNativo.upsert).toHaveBeenNthCalledWith(2, {
      where: { token: 'tok' },
      create: { miembroId: 5, token: 'tok', avisosNativos: true },
      update: { miembroId: 5, avisosNativos: true },
    });
  });
});
