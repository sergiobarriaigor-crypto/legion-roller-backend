import { FlyoverRenderService } from './flyover-render.service';
import { borrarArchivoSiNadieLoUsa } from '../common/archivos-en-uso';

jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('puppeteer', () => ({}));
jest.mock('ffmpeg-static', () => 'ffmpeg');
jest.mock('../common/archivos-en-uso', () => ({
  borrarArchivoSiNadieLoUsa: jest.fn().mockResolvedValue(undefined),
}));

describe('un solo video 3D por persona', () => {
  const borrar = borrarArchivoSiNadieLoUsa as jest.Mock;

  function armar(anteriores: { id: number; videoUrl: string }[]) {
    const orden: string[] = [];
    const prisma = {
      videoFlyover: {
        findMany: jest.fn().mockResolvedValue(anteriores),
        delete: jest
          .fn()
          .mockImplementation(({ where }: { where: { id: number } }) => {
            orden.push(`registro:${where.id}`);
            return Promise.resolve({});
          }),
      },
    };
    borrar.mockImplementation((_p: unknown, url: string) => {
      orden.push(`archivo:${url}`);
      return Promise.resolve();
    });
    const servicio = new FlyoverRenderService(prisma as never, {} as never);
    return { servicio, prisma, orden };
  }

  beforeEach(() => borrar.mockReset());

  it('borra los anteriores de la misma persona, primero el registro y después el archivo', async () => {
    const { servicio, prisma, orden } = armar([
      { id: 3, videoUrl: 'http://x/uploads/a.mp4' },
      { id: 5, videoUrl: 'http://x/uploads/b.mp4' },
    ]);
    const n = await servicio.reemplazarVideosAnteriores(7, 9);
    expect(n).toBe(2);
    expect(prisma.videoFlyover.findMany).toHaveBeenCalledWith({
      where: { miembroId: 7, estado: 'listo', id: { not: 9 } },
      select: { id: true, videoUrl: true },
    });
    // El registro se borra antes que el archivo: así borrarArchivoSiNadieLoUsa ya no lo ve en uso.
    expect(orden).toEqual([
      'registro:3',
      'archivo:http://x/uploads/a.mp4',
      'registro:5',
      'archivo:http://x/uploads/b.mp4',
    ]);
  });

  it('sin videos anteriores no borra nada', async () => {
    const { servicio, prisma } = armar([]);
    expect(await servicio.reemplazarVideosAnteriores(7, 9)).toBe(0);
    expect(prisma.videoFlyover.delete).not.toHaveBeenCalled();
    expect(borrar).not.toHaveBeenCalled();
  });
});
