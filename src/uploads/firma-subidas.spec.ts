// SEG-02, de extremo a extremo: se sube por HTTP con el controlador real y se
// publica con los servicios reales. La base de datos es SIMULADA.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call */
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { crearBase } from '../../test/base-simulada';
import { generarMedios } from '../../test/uploads-muestras';
import { AuthService } from '../auth/auth.service';
import { JwtStrategy } from '../auth/jwt.strategy';
import { PerfilService } from '../perfil/perfil.service';
import { PrismaService } from '../prisma/prisma.service';
import { LimiteSubidas } from './limite-subidas';
import { servirUploads } from './servir-uploads';
import { UploadsController } from './uploads.controller';

jest.mock('../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

const CLAVE = 'clave-solo-para-pruebas-0123456789abcdef';
const ANA = 1;
const BRUNO = 2;
const HISTORICO = '1700000000000-123456789.jpg';

let foto: Buffer;
let carpeta: string;
let app: NestExpressApplication;
let db: any;

beforeAll(() => {
  foto = generarMedios().jpg;
  process.env.JWT_SECRET = 'solo-para-pruebas';
}, 180_000);

const subidos = () =>
  readdirSync(join(carpeta, 'uploads')).filter((n) => n !== '.pendientes');
const pendientes = () => {
  const ruta = join(carpeta, 'uploads', '.pendientes');
  return existsSync(ruta) ? readdirSync(ruta) : [];
};

async function arrancar() {
  const modulo = await Test.createTestingModule({
    imports: [PassportModule],
    controllers: [UploadsController],
    providers: [
      LimiteSubidas,
      JwtStrategy,
      { provide: PrismaService, useValue: db },
    ],
  }).compile();
  app = modulo.createNestApplication<NestExpressApplication>({ logger: false });
  servirUploads(app);
  await app.init();
}

beforeEach(async () => {
  process.env.FIRMA_ARCHIVOS_CLAVE = CLAVE;
  carpeta = mkdtempSync(join(tmpdir(), 'firma-'));
  mkdirSync(join(carpeta, 'uploads'));
  writeFileSync(join(carpeta, 'uploads', HISTORICO), foto);
  jest.spyOn(process, 'cwd').mockReturnValue(carpeta);
  db = crearBase();
  db.miembro.sembrar({ id: ANA });
  db.miembro.sembrar({ id: BRUNO });
  await arrancar();
});

afterEach(async () => {
  await app.close();
  jest.restoreAllMocks();
  rmSync(carpeta, { recursive: true, force: true });
});

const enviar = (ruta: string) =>
  request(app.getHttpServer()).post(ruta).attach('archivo', foto, 'a.jpg');
const comoMiembro = (id: number) =>
  enviar('/uploads').set(
    'Authorization',
    `Bearer ${new JwtService({ secret: 'solo-para-pruebas' }).sign({ sub: id })}`,
  );
async function urlDe(peticion: ReturnType<typeof enviar>): Promise<string> {
  const res = await peticion;
  expect(res.status).toBe(201);
  return (res.body as { url: string }).url;
}
const descargar = (url: string) => {
  const { pathname, search } = new URL(url, 'http://x');
  return request(app.getHttpServer()).get(pathname + search);
};

const perfil = () =>
  new PerfilService(db, {
    ocultosPara: async () => [],
    hayBloqueoEntre: async () => false,
  } as any);
const registrar = (fotoUrl: string) =>
  new AuthService(db, {} as any, {} as any).registrar({
    nombre: 'Nuevo',
    correo: 'nuevo@test.cl',
    clave: 'Clave-de-prueba',
    fechaNacimiento: '2000-01-01',
    ciudad: 'x',
    fotoUrl,
  });
const rechazado = { status: 400 };

it('quien sube publica su foto; otro no, aunque tenga la dirección', async () => {
  const url = await urlDe(comoMiembro(ANA));
  await expect(perfil().setFoto(BRUNO, url)).rejects.toMatchObject(rechazado);
  await expect(perfil().agregarFotoGaleria(BRUNO, url)).rejects.toMatchObject(
    rechazado,
  );
  await expect(perfil().setFoto(ANA, url)).resolves.toBeDefined();
});

it('registro completo: vista previa, envío y dirección pública sin código', async () => {
  const url = await urlDe(enviar('/uploads/registro'));
  const publica = url.split('?')[0];
  expect((await descargar(url)).status).toBe(200);
  for (const intento of [url, publica]) {
    await expect(
      perfil().agregarFotoGaleria(BRUNO, intento),
    ).rejects.toMatchObject(rechazado);
  }
  await expect(registrar(publica)).rejects.toMatchObject(rechazado);
  await registrar(url);
  expect(db.solicitudRegistro.filas[0].fotoUrl).toBe(publica);
  expect((await descargar(publica)).status).toBe(200);
});

it('los archivos antiguos siguen disponibles y no se le asignan a nadie', async () => {
  const url = `https://backend.test/uploads/${HISTORICO}`;
  expect((await descargar(url)).status).toBe(200);
  await expect(perfil().agregarFotoGaleria(BRUNO, url)).rejects.toMatchObject(
    rechazado,
  );
  // Quien ya lo tenía en su perfil lo sigue usando.
  db.miembro.filas[0].fotoUrl = url;
  await expect(perfil().agregarFotoGaleria(ANA, url)).resolves.toBeDefined();
  expect((await descargar(url)).status).toBe(200);
});

it('reiniciar el backend con la misma clave no invalida lo ya subido', async () => {
  const deAna = await urlDe(comoMiembro(ANA));
  const deRegistro = await urlDe(enviar('/uploads/registro'));
  await app.close();
  await arrancar();
  await expect(perfil().setFoto(ANA, deAna)).resolves.toBeDefined();
  await expect(registrar(deRegistro)).resolves.toBeDefined();
});

it.each([
  ['sin clave', undefined],
  ['con una clave corta', 'corta'],
])(
  '%s: no se sube nada, y lo ya publicado se sigue entregando',
  async (_, valor) => {
    await app.close();
    if (valor === undefined) delete process.env.FIRMA_ARCHIVOS_CLAVE;
    else process.env.FIRMA_ARCHIVOS_CLAVE = valor;
    await arrancar();
    expect((await comoMiembro(ANA)).status).toBe(503);
    expect((await enviar('/uploads/registro')).status).toBe(503);
    expect(subidos()).toEqual([HISTORICO]);
    expect(pendientes()).toEqual([]);
    expect((await descargar(`/uploads/${HISTORICO}`)).status).toBe(200);
  },
);
