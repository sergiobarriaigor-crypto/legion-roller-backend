// Sin haber aceptado las normas de convivencia no se puede escribir en el chat
// grupal; los chats 1 a 1 no lo piden. Todo simulado.
/* eslint-disable @typescript-eslint/no-unsafe-argument */
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('./chat.gateway', () => ({ ChatGateway: class {} }));
jest.mock('../common/archivos-en-uso', () => ({}));
jest.mock('../notificaciones-push/notificaciones-push.service', () => ({
  NotificacionesPushService: class {},
}));

import { ForbiddenException } from '@nestjs/common';
import { ChatService } from './chat.service';

function crear(aceptadas: Date | null) {
  const prisma = {
    miembro: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ normasChatAceptadasEn: aceptadas }),
    },
    mensajeChat: { findUnique: jest.fn(), create: jest.fn() },
  };
  const servicio = new ChatService(
    prisma as any,
    {} as any,
    {} as any,
    {} as any,
    { hayBloqueoEntre: jest.fn().mockResolvedValue(false) } as any,
  );
  return { servicio, prisma };
}

describe('Normas del chat grupal', () => {
  it('no deja escribir en el grupal sin haberlas aceptado', async () => {
    const { servicio, prisma } = crear(null);
    await expect(
      servicio.enviarMensaje('grupal', 5, { texto: 'hola' } as any),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.mensajeChat.create).not.toHaveBeenCalled();
  });

  it('tampoco deja crear una encuesta', async () => {
    const { servicio } = crear(null);
    await expect(
      servicio.crearEncuesta('grupal', 5, '¿Salimos?', ['Sí', 'No'], false),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('un chat 1 a 1 no pide las normas', async () => {
    const { servicio, prisma } = crear(null);
    // Falla más adelante por la maqueta incompleta, pero nunca por las normas.
    await servicio
      .enviarMensaje('dm-5-9', 5, { texto: 'hola' } as any)
      .catch(() => undefined);
    expect(prisma.miembro.findUnique).not.toHaveBeenCalled();
  });
});
