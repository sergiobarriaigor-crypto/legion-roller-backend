import { ChatGateway } from './chat.gateway';

jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));

// H-49: la conexión en vivo solo deja entrar a quien participa en la sala.
function preparar(miembroId = 3) {
  const upsert = jest.fn().mockResolvedValue({});
  const prisma = {
    lecturaChat: { upsert },
    miembro: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ bloqueadoHasta: null, eliminadoEn: null }),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const jwt = {
    verify: jest.fn().mockReturnValue({ sub: miembroId, nombre: 'Prueba' }),
  };
  const presencia = { conectar: jest.fn(), desconectar: jest.fn() };
  const gateway = new ChatGateway(
    jwt as never,
    prisma as never,
    presencia as never,
  );
  const emitir = jest.fn();
  gateway.server = { emit: jest.fn(), to: () => ({ emit: emitir }) } as never;
  const haciaOtros = jest.fn();
  const cliente = {
    id: 's1',
    data: {},
    handshake: { auth: { token: 't' } },
    join: jest.fn(),
    leave: jest.fn(),
    disconnect: jest.fn(),
    to: jest.fn(() => ({ emit: haciaOtros })),
  };
  return { gateway, cliente, upsert, haciaOtros };
}

describe('ChatGateway: acceso a las salas en vivo', () => {
  it.each(['dm-1-2', 'dm-31-32', 'otra', 'dm-1-2-3', '', 'GRUPAL'])(
    'no deja entrar a la sala ajena o inválida %p',
    async (sala) => {
      const { gateway, cliente, upsert } = preparar(3);
      await gateway.handleConnection(cliente as never);
      cliente.join.mockClear();
      await gateway.unirse(cliente as never, sala);
      expect(cliente.join).not.toHaveBeenCalled();
      expect(upsert).not.toHaveBeenCalled();
    },
  );

  it('ignora un valor que no es texto', async () => {
    const { gateway, cliente, upsert } = preparar(3);
    await gateway.handleConnection(cliente as never);
    cliente.join.mockClear();
    await gateway.unirse(cliente as never, ['dm-1-3'] as never);
    expect(cliente.join).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it.each(['grupal', 'dm-1-3', 'dm-3-9'])('deja entrar a %p', async (sala) => {
    const { gateway, cliente, upsert } = preparar(3);
    await gateway.handleConnection(cliente as never);
    await gateway.unirse(cliente as never, sala);
    expect(cliente.join).toHaveBeenCalledWith(`chat-${sala}`);
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it('espera la identificación si el pedido llega antes', async () => {
    const { gateway, cliente } = preparar(3);
    const conexion = gateway.handleConnection(cliente as never);
    const union = gateway.unirse(cliente as never, 'dm-1-3');
    await Promise.all([conexion, union]);
    expect(cliente.join).toHaveBeenCalledWith('chat-dm-1-3');
  });

  it('no avisa «escribiendo» en una sala ajena y sí en la propia', async () => {
    const { gateway, cliente, haciaOtros } = preparar(3);
    await gateway.handleConnection(cliente as never);
    gateway.escribiendo(cliente as never, {
      sala: 'dm-1-2',
      escribiendo: true,
    });
    expect(haciaOtros).not.toHaveBeenCalled();
    gateway.escribiendo(cliente as never, {
      sala: 'dm-1-3',
      escribiendo: true,
    });
    expect(haciaOtros).toHaveBeenCalledTimes(1);
  });
});
