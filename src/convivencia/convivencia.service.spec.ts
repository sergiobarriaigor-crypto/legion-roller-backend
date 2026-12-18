// Normas de convivencia del chat grupal: denuncias, advertencias, suspensión y
// eliminación. Todo simulado: no hay base de datos ni salen avisos a la red.
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument */
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../auth/auth.service', () => ({ AuthService: class {} }));
jest.mock('../chat/chat.service', () => ({ ChatService: class {} }));
jest.mock('../posts/posts.service', () => ({ PostsService: class {} }));
jest.mock('../historias/historias.service', () => ({
  HistoriasService: class {},
}));
jest.mock('../notificaciones-push/notificaciones-push.service', () => ({
  NotificacionesPushService: class {},
}));

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { ConvivenciaService } from './convivencia.service';

const MODERADOR = 1;
const DENUNCIANTE = 2;
const AUTOR = 3;

function mensajeDe(sobre: Record<string, unknown> = {}) {
  return {
    id: 50,
    sala: 'grupal',
    autorId: AUTOR,
    texto: 'texto del mensaje',
    adjuntoTipo: null,
    adjuntoUrl: null,
    createdAt: new Date('2026-12-17T12:00:00Z'),
    autor: { id: AUTOR, nombre: 'Mario', rol: 'usuario', eliminadoEn: null },
    ...sobre,
  };
}

function crear(
  opciones: {
    mensaje?: ReturnType<typeof mensajeDe> | null;
    pendientes?: Record<string, unknown>[];
    denunciasHoy?: number;
    creadas?: number;
    advertenciasPrevias?: number;
    falloBloqueo?: boolean;
  } = {},
) {
  const prisma = {
    mensajeChat: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          opciones.mensaje === undefined ? mensajeDe() : opciones.mensaje,
        ),
    },
    miembro: {
      findUnique: jest.fn().mockResolvedValue({
        id: AUTOR,
        nombre: 'Mario',
        rol: 'usuario',
        eliminadoEn: null,
        normasChatAceptadasEn: null,
      }),
      findMany: jest.fn().mockResolvedValue([{ id: MODERADOR }]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    denuncia: {
      count: jest.fn().mockResolvedValue(opciones.denunciasHoy ?? 0),
      createMany: jest.fn().mockResolvedValue({ count: opciones.creadas ?? 1 }),
      findMany: jest.fn().mockResolvedValue(opciones.pendientes ?? []),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    sancionConvivencia: {
      count: jest.fn().mockResolvedValue(opciones.advertenciasPrevias ?? 0),
      create: jest.fn().mockResolvedValue({ id: 900 }),
      delete: jest.fn().mockResolvedValue({}),
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const auth = {
    bloquearMiembro: opciones.falloBloqueo
      ? jest.fn().mockRejectedValue(new ForbiddenException('no'))
      : jest.fn().mockResolvedValue({}),
    eliminarMiembro: jest.fn().mockResolvedValue({}),
  };
  const chat = { eliminarMensaje: jest.fn().mockResolvedValue({ ok: true }) };
  const push = { enviarAMiembros: jest.fn().mockResolvedValue(undefined) };
  const servicio = new ConvivenciaService(
    prisma as any,
    auth as any,
    chat as any,
    push as any,
    {} as any,
    {} as any,
  );
  return { servicio, prisma, auth, chat, push };
}

describe('ConvivenciaService.denunciar', () => {
  it('guarda la denuncia con copia del mensaje y avisa a los moderadores', async () => {
    const { servicio, prisma, push } = crear();
    await servicio.denunciar(DENUNCIANTE, { mensajeId: 50, motivo: 'venta' });
    const datos = prisma.denuncia.createMany.mock.calls[0][0].data as Record<
      string,
      any
    >;
    expect(datos.contenidoTipo).toBe('mensaje_chat');
    expect(datos.contenidoId).toBe(50);
    expect(datos.denunciadoId).toBe(AUTOR);
    expect(datos.motivo).toBe('venta');
    expect(datos.copia.texto).toBe('texto del mensaje');
    await new Promise((r) => setImmediate(r));
    expect(push.enviarAMiembros).toHaveBeenCalledWith(
      [MODERADOR],
      expect.objectContaining({ categoria: 'admin', url: '/admin?ver=chat' }),
    );
  });

  it('no deja denunciar el propio mensaje', async () => {
    const { servicio, prisma } = crear();
    await expect(
      servicio.denunciar(AUTOR, { mensajeId: 50, motivo: 'spam' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.denuncia.createMany).not.toHaveBeenCalled();
  });

  it('no deja denunciar a un administrador', async () => {
    const { servicio } = crear({
      mensaje: mensajeDe({
        autor: { id: AUTOR, nombre: 'Admin', rol: 'admin', eliminadoEn: null },
      }),
    });
    await expect(
      servicio.denunciar(DENUNCIANTE, { mensajeId: 50, motivo: 'spam' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('solo acepta mensajes del chat grupal', async () => {
    const { servicio } = crear({ mensaje: mensajeDe({ sala: 'dm-2-3' }) });
    await expect(
      servicio.denunciar(DENUNCIANTE, { mensajeId: 50, motivo: 'spam' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('pide contar qué pasó cuando el motivo es «otro»', async () => {
    const { servicio } = crear();
    await expect(
      servicio.denunciar(DENUNCIANTE, { mensajeId: 50, motivo: 'otro' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      servicio.denunciar(DENUNCIANTE, {
        mensajeId: 50,
        motivo: 'otro',
        detalle: 'amenazó a otra persona',
      }),
    ).resolves.toEqual({ ok: true });
  });

  it('corta con 429 al llegar al tope diario', async () => {
    const { servicio, prisma } = crear({ denunciasHoy: 10 });
    const error = await servicio
      .denunciar(DENUNCIANTE, { mensajeId: 50, motivo: 'spam' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(429);
    expect(prisma.denuncia.createMany).not.toHaveBeenCalled();
  });

  it('avisa si ya había denunciado ese mensaje', async () => {
    const { servicio } = crear({ creadas: 0 });
    await expect(
      servicio.denunciar(DENUNCIANTE, { mensajeId: 50, motivo: 'spam' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('mensaje inexistente', async () => {
    const { servicio } = crear({ mensaje: null });
    await expect(
      servicio.denunciar(DENUNCIANTE, { mensajeId: 50, motivo: 'spam' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('ConvivenciaService.moderar', () => {
  const pendiente = {
    id: 7,
    denunciadoId: AUTOR,
    copia: {
      texto: 'copia',
      adjuntoTipo: null,
      adjuntoUrl: null,
      autorNombre: 'Mario',
      creadoEn: '2026-12-17T12:00:00.000Z',
    },
  };

  it('advertir: numera la advertencia, avisa en rojo y resuelve las denuncias', async () => {
    const { servicio, prisma, push } = crear({
      pendientes: [pendiente],
      advertenciasPrevias: 1,
    });
    await servicio.moderar(MODERADOR, 50, {
      accion: 'advertir',
      motivo: 'insultos',
    });
    const registro = prisma.sancionConvivencia.create.mock.calls[0][0]
      .data as Record<string, unknown>;
    expect(registro).toMatchObject({
      miembroId: AUTOR,
      tipo: 'advertencia',
      numero: 2,
      motivo: 'insultos',
      moderadorId: MODERADOR,
    });
    await new Promise((r) => setImmediate(r));
    expect(push.enviarAMiembros).toHaveBeenCalledWith(
      [AUTOR],
      expect.objectContaining({ categoria: 'seguridad' }),
    );
    expect(prisma.denuncia.updateMany.mock.calls[0][0].data).toMatchObject({
      estado: 'resuelta',
      resueltaPorId: MODERADOR,
      resolucion: 'advertir',
    });
  });

  it('suspender: reutiliza el bloqueo de cuenta con los días elegidos', async () => {
    const { servicio, auth, prisma } = crear();
    await servicio.moderar(MODERADOR, 50, {
      accion: 'suspender',
      motivo: 'venta',
      dias: 7,
    });
    expect(auth.bloquearMiembro).toHaveBeenCalledWith(
      AUTOR,
      7,
      expect.stringContaining('Venta de artículos'),
    );
    expect(
      prisma.sancionConvivencia.create.mock.calls[0][0].data,
    ).toMatchObject({ tipo: 'suspension', dias: 7, numero: null });
  });

  it('eliminar: anota primero y luego elimina la cuenta', async () => {
    const { servicio, auth, prisma } = crear();
    await servicio.moderar(MODERADOR, 50, {
      accion: 'eliminar',
      motivo: 'inapropiado',
    });
    expect(prisma.sancionConvivencia.create).toHaveBeenCalled();
    expect(auth.eliminarMiembro).toHaveBeenCalledWith(AUTOR);
  });

  it('si el bloqueo falla, retira la anotación del historial', async () => {
    const { servicio, prisma } = crear({ falloBloqueo: true });
    await expect(
      servicio.moderar(MODERADOR, 50, {
        accion: 'suspender',
        motivo: 'spam',
        dias: 3,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.sancionConvivencia.delete).toHaveBeenCalledWith({
      where: { id: 900 },
    });
  });

  it('descartar: no sanciona a nadie y deja la denuncia como descartada', async () => {
    const { servicio, prisma, auth, chat } = crear({ pendientes: [pendiente] });
    await servicio.moderar(MODERADOR, 50, { accion: 'descartar' });
    expect(prisma.sancionConvivencia.create).not.toHaveBeenCalled();
    expect(auth.bloquearMiembro).not.toHaveBeenCalled();
    expect(chat.eliminarMensaje).not.toHaveBeenCalled();
    expect(prisma.denuncia.updateMany.mock.calls[0][0].data.resolucion).toBe(
      'descartar',
    );
  });

  it('solo_borrar y borrarMensaje borran el mensaje para todos', async () => {
    const a = crear();
    await a.servicio.moderar(MODERADOR, 50, { accion: 'solo_borrar' });
    expect(a.chat.eliminarMensaje).toHaveBeenCalledWith(
      50,
      MODERADOR,
      'todos',
      true,
    );
    const b = crear();
    await b.servicio.moderar(MODERADOR, 50, {
      accion: 'advertir',
      motivo: 'spam',
      borrarMensaje: true,
    });
    expect(b.chat.eliminarMensaje).toHaveBeenCalled();
    expect(b.prisma.sancionConvivencia.create).toHaveBeenCalled();
  });

  it('un mensaje ya borrado se puede sancionar con la copia de la denuncia', async () => {
    const { servicio, prisma, chat } = crear({
      mensaje: null,
      pendientes: [pendiente],
    });
    await servicio.moderar(MODERADOR, 50, {
      accion: 'advertir',
      motivo: 'insultos',
    });
    expect(
      prisma.sancionConvivencia.create.mock.calls[0][0].data.copia,
    ).toEqual(pendiente.copia);
    expect(chat.eliminarMensaje).not.toHaveBeenCalled();
  });

  it('no sanciona a un administrador ni a una cuenta ya eliminada', async () => {
    const admin = crear({
      mensaje: mensajeDe({
        autor: { id: AUTOR, nombre: 'A', rol: 'admin', eliminadoEn: null },
      }),
    });
    await expect(
      admin.servicio.moderar(MODERADOR, 50, {
        accion: 'advertir',
        motivo: 'spam',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const borrada = crear({
      mensaje: mensajeDe({
        autor: {
          id: AUTOR,
          nombre: 'X',
          rol: 'usuario',
          eliminadoEn: new Date(),
        },
      }),
    });
    await expect(
      borrada.servicio.moderar(MODERADOR, 50, {
        accion: 'suspender',
        motivo: 'spam',
        dias: 1,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(admin.prisma.sancionConvivencia.create).not.toHaveBeenCalled();
  });

  it('exige motivo, días y detalle cuando corresponde', async () => {
    const { servicio } = crear();
    await expect(
      servicio.moderar(MODERADOR, 50, { accion: 'advertir' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      servicio.moderar(MODERADOR, 50, { accion: 'suspender', motivo: 'spam' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      servicio.moderar(MODERADOR, 50, { accion: 'advertir', motivo: 'otro' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('sin mensaje ni denuncias no hay nada que moderar', async () => {
    const { servicio } = crear({ mensaje: null });
    await expect(
      servicio.moderar(MODERADOR, 50, { accion: 'descartar' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('ConvivenciaService.estado y normas', () => {
  it('sin aceptar y sin advertencia', async () => {
    const { servicio } = crear();
    await expect(servicio.estado(AUTOR)).resolves.toEqual({
      normasAceptadas: false,
      advertenciaPendiente: null,
    });
  });

  it('muestra la advertencia por confirmar con «1 de 2»', async () => {
    const { servicio, prisma } = crear();
    prisma.sancionConvivencia.findFirst.mockResolvedValue({
      id: 12,
      numero: 1,
      motivo: 'insultos',
      detalle: null,
      creadaEn: new Date(),
    });
    const estado = await servicio.estado(AUTOR);
    expect(estado.advertenciaPendiente).toMatchObject({
      id: 12,
      numero: 1,
      limite: 2,
      motivo: 'Insultos o acoso',
    });
  });

  it('aceptar las normas solo marca si faltaba y confirmar la advertencia es solo de su dueño', async () => {
    const { servicio, prisma } = crear();
    await servicio.aceptarNormas(AUTOR);
    expect(prisma.miembro.updateMany.mock.calls[0][0].where).toEqual({
      id: AUTOR,
      normasChatAceptadasEn: null,
    });
    await servicio.marcarAdvertenciaVista(AUTOR, 12);
    expect(prisma.sancionConvivencia.updateMany.mock.calls[0][0].where).toEqual(
      {
        id: 12,
        miembroId: AUTOR,
        tipo: 'advertencia',
        vistaEn: null,
      },
    );
  });
});
