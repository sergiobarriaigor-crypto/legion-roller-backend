// Fotos de respaldo de los reportes: la limpieza general no las borra mientras el
// reporte las usa, y se borran 30 días después de archivar u ocultar el reporte.
// Usa el servicio real con una base SIMULADA y archivos en una carpeta temporal.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../notificaciones-push/notificaciones-push.service', () => ({
  NotificacionesPushService: class {},
}));

import { crearBase } from '../../test/base-simulada';
import { borrarArchivoSiNadieLoUsa } from '../common/archivos-en-uso';
import { nombreMarcado } from '../common/firma-archivos';
import { ReportesService, DIAS_FOTO_TRAS_ARCHIVO } from './reportes.service';

const AUTOR = 7;
const DIA = 24 * 60 * 60 * 1000;
const URL_BASE = 'https://backend.test/uploads/';

let carpeta: string;
let original: string;
let db: any;
let servicio: ReportesService;

beforeAll(() => {
  original = process.cwd();
  carpeta = mkdtempSync(join(tmpdir(), 'rep-fotos-'));
  process.chdir(carpeta);
});
afterAll(() => {
  process.chdir(original);
  rmSync(carpeta, { recursive: true, force: true });
});
beforeEach(() => {
  process.env.FIRMA_ARCHIVOS_CLAVE = 'clave-solo-para-pruebas-0123456789abcdef';
  rmSync(join(carpeta, 'uploads'), { recursive: true, force: true });
  mkdirSync(join(carpeta, 'uploads'));
  db = crearBase();
  servicio = new ReportesService(db, {
    enviarAMiembros: async () => {},
  } as any);
});

function foto() {
  const nombre = nombreMarcado(AUTOR, 'jpg');
  writeFileSync(join(carpeta, 'uploads', nombre), 'x');
  return { nombre, url: URL_BASE + nombre };
}
const existe = (nombre: string) => existsSync(join(carpeta, 'uploads', nombre));

// Un reporte con foto y su último cambio de estado hace `dias` días.
function sembrar(
  estado: string,
  ultimaAccion: string,
  dias: number,
): {
  mini: ReturnType<typeof foto>;
  grande: ReturnType<typeof foto>;
  id: number;
} {
  const mini = foto();
  const grande = foto();
  const r = db.reporteVia.sembrar({
    autorId: AUTOR,
    estado,
    fotoMiniUrl: mini.url,
    fotoUrl: grande.url,
    eventos: [
      { accion: ultimaAccion, creadoEn: new Date(Date.now() - dias * DIA) },
    ],
  });
  return { mini, grande, id: r.id };
}

describe('fotos de reportes', () => {
  it('la limpieza general no borra una foto que un reporte usa', async () => {
    const { mini, grande } = sembrar('confirmado', 'creado', 1);
    await borrarArchivoSiNadieLoUsa(db, mini.url);
    await borrarArchivoSiNadieLoUsa(db, grande.url);
    expect(existe(mini.nombre)).toBe(true);
    expect(existe(grande.nombre)).toBe(true);
  });

  it(`borra la foto ${DIAS_FOTO_TRAS_ARCHIVO} días después de archivar`, async () => {
    const { mini, grande, id } = sembrar(
      'archivado',
      'archivado',
      DIAS_FOTO_TRAS_ARCHIVO + 1,
    );
    expect(await servicio.borrarFotosVencidas()).toBe(1);
    expect(existe(mini.nombre)).toBe(false);
    expect(existe(grande.nombre)).toBe(false);
    const fila = db.reporteVia.filas.find((f: any) => f.id === id);
    expect(fila.fotoUrl).toBeNull();
    expect(fila.fotoMiniUrl).toBeNull();
    // El reporte queda y el hecho se registra.
    expect(
      db.eventoReporte.filas.some(
        (e: any) => e.reporteId === id && e.accion === 'foto_borrada',
      ),
    ).toBe(true);
  });

  it('también borra la de un reporte oculto por moderación', async () => {
    const { grande } = sembrar('oculto', 'ocultado', 45);
    expect(await servicio.borrarFotosVencidas()).toBe(1);
    expect(existe(grande.nombre)).toBe(false);
  });

  it('la conserva antes del plazo', async () => {
    const { mini, grande } = sembrar('archivado', 'archivado', 5);
    expect(await servicio.borrarFotosVencidas()).toBe(0);
    expect(existe(mini.nombre)).toBe(true);
    expect(existe(grande.nombre)).toBe(true);
  });

  it('la conserva si el reporte fue restaurado después de archivarse', async () => {
    const { grande } = sembrar('sin_confirmar', 'restaurado', 60);
    expect(await servicio.borrarFotosVencidas()).toBe(0);
    expect(existe(grande.nombre)).toBe(true);
  });

  it('no toca un reporte vigente aunque sea antiguo', async () => {
    const { grande } = sembrar('confirmado', 'creado', 200);
    expect(await servicio.borrarFotosVencidas()).toBe(0);
    expect(existe(grande.nombre)).toBe(true);
  });

  it('si otro registro usa el archivo, no se borra del disco', async () => {
    const { grande } = sembrar('archivado', 'archivado', 40);
    db.fotoGaleria.sembrar({ miembroId: AUTOR, url: grande.url });
    await servicio.borrarFotosVencidas();
    expect(existe(grande.nombre)).toBe(true);
  });
});
