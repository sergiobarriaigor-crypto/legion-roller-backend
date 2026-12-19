// Prueba que dar «me gusta» a una publicación o historia avisa al autor fuera
// de la app solo cuando corresponde. Todo simulado: no sale nada a la red.
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument */
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../chat/chat.service', () => ({ ChatService: class {} }));
jest.mock('../historias/historias.gateway', () => ({
  HistoriasGateway: class {},
}));
jest.mock('./notificaciones-push.service', () => ({
  NotificacionesPushService: class {},
}));

import { PostsService } from '../posts/posts.service';
import { HistoriasService } from '../historias/historias.service';

const AUTOR = 1;

function crearPosts(opciones: { total: number; yaExiste?: boolean }) {
  const enviar = jest.fn().mockResolvedValue(undefined);
  const prisma = {
    post: {
      findUnique: jest.fn().mockResolvedValue({
        id: 7,
        autorId: AUTOR,
        titulo: 'Ruta del sábado',
      }),
    },
    reaccionPost: {
      findUnique: jest
        .fn()
        .mockResolvedValue(opciones.yaExiste ? { id: 99 } : null),
      delete: jest.fn(),
      create: jest.fn(),
      count: jest.fn().mockResolvedValue(opciones.total),
      findMany: jest.fn().mockResolvedValue([
        {
          miembro: {
            nombre: 'Camila Rojas',
            fotoUrl: 'https://x.test/c.jpg',
          },
        },
        { miembro: { nombre: 'Pedro Soto', fotoUrl: null } },
      ]),
    },
  };
  const servicio = new PostsService(
    prisma as any,
    {} as any,
    { enviarAMiembros: enviar } as any,
    { ocultosPara: jest.fn().mockResolvedValue([]) } as any,
  );
  return { servicio, enviar, prisma };
}

function crearHistorias(opciones: { total: number; yaExiste?: boolean }) {
  const enviar = jest.fn().mockResolvedValue(undefined);
  const prisma = {
    historia: {
      findUnique: jest.fn().mockResolvedValue({ id: 5, autorId: AUTOR }),
    },
    reaccionHistoria: {
      findUnique: jest
        .fn()
        .mockResolvedValue(opciones.yaExiste ? { id: 99 } : null),
      delete: jest.fn(),
      create: jest.fn(),
      count: jest.fn().mockResolvedValue(opciones.total),
      findMany: jest.fn().mockResolvedValue([
        {
          miembro: {
            nombre: 'Camila Rojas',
            fotoUrl: 'https://x.test/c.jpg',
          },
        },
      ]),
    },
  };
  const gateway = { emitirReaccion: jest.fn().mockResolvedValue(undefined) };
  const servicio = new HistoriasService(
    prisma as any,
    gateway as any,
    { enviarAMiembros: enviar } as any,
    { ocultosPara: jest.fn().mockResolvedValue([]) } as any,
  );
  return { servicio, enviar, prisma };
}

describe('aviso de «me gusta» en publicaciones', () => {
  it('avisa al autor con el primer «me gusta», en Comunidad', async () => {
    const { servicio, enviar } = crearPosts({ total: 1 });
    await servicio.toggleReaccion(7, 20);
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(enviar).toHaveBeenCalledWith([AUTOR], {
      titulo: 'A Camila le gusta tu publicación',
      cuerpo: 'Ruta del sábado',
      url: '/post?post=7',
      categoria: 'comunidad',
      remitente: 'Camila Rojas',
      avatarUrl: 'https://x.test/c.jpg',
      glifo: 'megusta',
      grupo: 'megusta:post:7',
      reemplaza: true,
    });
  });

  it('avisa con «y otras N personas» cuando ya son varias', async () => {
    const { servicio, enviar } = crearPosts({ total: 5 });
    await servicio.toggleReaccion(7, 21);
    expect(enviar.mock.calls[0][1].titulo).toBe(
      'A Camila, Pedro y otras 3 personas les gusta tu publicación',
    );
  });

  it('avisa también con el 2.º, 3.º y 4.º «me gusta» (ya no hay hitos)', async () => {
    for (const total of [2, 3, 4]) {
      const { servicio, enviar } = crearPosts({ total });
      await servicio.toggleReaccion(7, 100 + total);
      expect(enviar).toHaveBeenCalledTimes(1);
    }
  });

  it('el aviso de una misma publicación va siempre en el mismo grupo y reemplaza', async () => {
    const a = crearPosts({ total: 2 });
    await a.servicio.toggleReaccion(7, 40);
    const b = crearPosts({ total: 3 });
    await b.servicio.toggleReaccion(7, 41);
    expect(a.enviar.mock.calls[0][1].grupo).toBe('megusta:post:7');
    expect(b.enviar.mock.calls[0][1].grupo).toBe('megusta:post:7');
    expect(a.enviar.mock.calls[0][1].reemplaza).toBe(true);
  });

  it('no avisa al quitar el «me gusta»', async () => {
    const { servicio, enviar } = crearPosts({ total: 0, yaExiste: true });
    await servicio.toggleReaccion(7, 23);
    expect(enviar).not.toHaveBeenCalled();
  });

  it('no avisa si el autor se da «me gusta» a sí mismo', async () => {
    const { servicio, enviar } = crearPosts({ total: 1 });
    await servicio.toggleReaccion(7, AUTOR);
    expect(enviar).not.toHaveBeenCalled();
  });

  it('quitar y volver a poner no repite el aviso', async () => {
    const { servicio, enviar } = crearPosts({ total: 1 });
    await servicio.toggleReaccion(7, 24);
    await servicio.toggleReaccion(7, 24);
    expect(enviar).toHaveBeenCalledTimes(1);
  });

  it('si el aviso falla, el «me gusta» igual se guarda y se responde', async () => {
    const { servicio, enviar, prisma } = crearPosts({ total: 1 });
    enviar.mockRejectedValue(new Error('sin red'));
    const r = await servicio.toggleReaccion(7, 25);
    expect(prisma.reaccionPost.create).toHaveBeenCalled();
    expect(r).toEqual({ reaccionesCount: 1, miReaccion: true });
  });
});

describe('aviso de «me gusta» en historias', () => {
  it('avisa al autor con el primer «me gusta»', async () => {
    const { servicio, enviar } = crearHistorias({ total: 1 });
    await servicio.toggleReaccion(5, 30, 'Camila Rojas');
    expect(enviar).toHaveBeenCalledWith([AUTOR], {
      titulo: 'A Camila le gusta tu historia',
      cuerpo: 'Toca para verla',
      url: '/post?historia=5&reacciones=1',
      categoria: 'comunidad',
      remitente: 'Camila Rojas',
      avatarUrl: 'https://x.test/c.jpg',
      glifo: 'megusta',
      grupo: 'megusta:historia:5',
      reemplaza: true,
    });
  });

  it('avisa también con el 2.º «me gusta» (ya no hay hitos)', async () => {
    const { servicio, enviar } = crearHistorias({ total: 2 });
    await servicio.toggleReaccion(5, 31, 'Pedro');
    expect(enviar).toHaveBeenCalledTimes(1);
  });

  it('no avisa al quitar ni por el propio autor', async () => {
    const b = crearHistorias({ total: 0, yaExiste: true });
    await b.servicio.toggleReaccion(5, 32, 'Pedro');
    const c = crearHistorias({ total: 1 });
    await c.servicio.toggleReaccion(5, AUTOR, 'Autor');
    expect(b.enviar).not.toHaveBeenCalled();
    expect(c.enviar).not.toHaveBeenCalled();
  });
});
