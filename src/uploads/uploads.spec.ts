import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import {
  docx,
  generarMedios,
  Medio,
  ole,
  pdf,
  xlsx,
} from '../../test/uploads-muestras';
import { JwtStrategy } from '../auth/jwt.strategy';
import { PrismaService } from '../prisma/prisma.service';
import { claveConexion, LIMITES, LimiteSubidas } from './limite-subidas';
import { servirUploads } from './servir-uploads';
import { UploadsController } from './uploads.controller';

// El cliente de Prisma generado no carga dentro de Jest; aquí no hay base de
// datos: solo la consulta de estado de cuenta, simulada más abajo.
jest.mock('../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

const MB = 1024 * 1024;

let medios: Record<Medio, Buffer>;
let carpeta: string;
let app: NestExpressApplication;
let limites: LimiteSubidas;
let token: string;
let tokenBloqueado: string;

const prisma = {
  miembro: {
    findUnique: ({ where }: { where: { id: number } }) =>
      Promise.resolve({
        eliminadoEn: null,
        bloqueadoHasta: where.id === 666 ? new Date('2999-01-01') : null,
        bloqueadoMotivo: null,
      }),
  },
};

const uploads = () => join(carpeta, 'uploads');
const publicados = () =>
  readdirSync(uploads()).filter((n) => n !== '.pendientes');
const pendientes = () =>
  existsSync(join(uploads(), '.pendientes'))
    ? readdirSync(join(uploads(), '.pendientes'))
    : [];

beforeAll(() => {
  medios = generarMedios();
  process.env.JWT_SECRET = 'solo-para-pruebas';
  process.env.FIRMA_ARCHIVOS_CLAVE = 'clave-solo-para-pruebas-0123456789abcdef';
  const jwt = new JwtService({ secret: 'solo-para-pruebas' });
  token = jwt.sign({ sub: 1 });
  tokenBloqueado = jwt.sign({ sub: 666 });
}, 180_000);

beforeEach(async () => {
  carpeta = mkdtempSync(join(tmpdir(), 'subidas-'));
  mkdirSync(uploads());
  jest.spyOn(process, 'cwd').mockReturnValue(carpeta);
  const modulo = await Test.createTestingModule({
    imports: [PassportModule],
    controllers: [UploadsController],
    providers: [
      LimiteSubidas,
      JwtStrategy,
      { provide: PrismaService, useValue: prisma },
    ],
  }).compile();
  app = modulo.createNestApplication<NestExpressApplication>({
    logger: false,
  });
  app.set('trust proxy', 1);
  app.enableCors();
  servirUploads(app);
  await app.init();
  limites = modulo.get(LimiteSubidas);
});

afterEach(async () => {
  await app.close();
  jest.restoreAllMocks();
  rmSync(carpeta, { recursive: true, force: true });
});

function subir(
  datos: Buffer,
  nombre: string,
  tipo = 'application/octet-stream',
) {
  return request(app.getHttpServer())
    .post('/uploads')
    .set('Authorization', `Bearer ${token}`)
    .attach('archivo', datos, { filename: nombre, contentType: tipo });
}

function registrar(
  datos: Buffer,
  nombre = 'foto.webp',
  ip = '203.0.113.1',
  tipo = 'image/webp',
) {
  return request(app.getHttpServer())
    .post('/uploads/registro')
    .set('X-Forwarded-For', ip)
    .attach('archivo', datos, { filename: nombre, contentType: tipo });
}

const cuerpo = (res: { body: unknown }) =>
  res.body as { url: string; message: string };
const rutaDe = (url: string) => new URL(url).pathname;
const binario = (ruta: string) =>
  request(app.getHttpServer())
    .get(ruta)
    .buffer(true)
    .parse((res, fin) => {
      const trozos: Buffer[] = [];
      res.on('data', (t: Buffer) => trozos.push(t));
      res.on('end', () => fin(null, Buffer.concat(trozos)));
    });

// Una foto válida del tamaño pedido (relleno después del final de imagen).
const fotoDe = (bytes: number) =>
  Buffer.concat([medios.jpg, Buffer.alloc(bytes - medios.jpg.length)]);

describe('sesión obligatoria fuera del registro', () => {
  it('sin token, con token falso o con cuenta bloqueada no se guarda nada', async () => {
    const enviar = (cabecera?: string) => {
      const r = request(app.getHttpServer()).post('/uploads');
      if (cabecera) void r.set('Authorization', cabecera);
      return r.attach('archivo', medios.jpg, 'a.jpg');
    };
    expect((await enviar()).status).toBe(401);
    expect((await enviar('Bearer falso')).status).toBe(401);
    expect((await enviar(`Bearer ${tokenBloqueado}`)).status).toBe(403);
    expect(publicados()).toEqual([]);
    expect(pendientes()).toEqual([]);
  });
});

describe('registro de usuarios nuevos', () => {
  it.each<[Medio, string]>([
    ['jpg', 'jpg'],
    ['png', 'png'],
    ['webp', 'webp'],
  ])('acepta %s sin sesión', async (muestra, extension) => {
    const res = await registrar(medios[muestra]);
    expect(res.status).toBe(201);
    expect(cuerpo(res).url).toMatch(
      new RegExp(
        `/uploads/\\d+-[0-9a-f]{24}-[0-9a-f]{32}\\.${extension}\\?reclamo=[0-9a-f]{32}$`,
      ),
    );
  });

  it('el nombre y la extensión los pone el servidor', async () => {
    const res = await registrar(
      medios.jpg,
      '../../x.html',
      undefined,
      'text/html',
    );
    expect(res.status).toBe(201);
    expect(cuerpo(res).url).toMatch(/\.jpg\?reclamo=/);
    expect(publicados()).toHaveLength(1);
    expect(pendientes()).toEqual([]);
  });

  it.each<[string, () => Buffer]>([
    ['GIF', () => medios.gif],
    ['video', () => medios.mp4],
    ['PDF', () => pdf()],
    ['HTML', () => Buffer.from('<h1>x</h1>')],
    ['SVG', () => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
  ])('rechaza %s aunque diga ser una imagen', async (_, datos) => {
    const res = await registrar(datos(), 'foto.png', undefined, 'image/png');
    expect(res.status).toBe(400);
    expect(publicados()).toEqual([]);
    expect(pendientes()).toEqual([]);
  });

  it('acepta justo 1 MB y rechaza más', async () => {
    expect((await registrar(fotoDe(MB - 1))).status).toBe(201);
    expect((await registrar(fotoDe(MB + 10))).status).toBe(413);
    expect(publicados()).toHaveLength(1);
    expect(pendientes()).toEqual([]);
  });

  it('10 intentos por hora y por conexión; las demás conexiones siguen', async () => {
    for (let i = 0; i < 10; i++) {
      const datos = i % 2 ? medios.webp : Buffer.from('basura');
      expect((await registrar(datos)).status).toBe(i % 2 ? 201 : 400);
    }
    const frenado = await registrar(medios.webp);
    expect(frenado.status).toBe(429);
    expect(Number(frenado.headers['retry-after'])).toBeGreaterThan(3500);
    expect(cuerpo(frenado).message).toContain('demasiados');
    expect((await registrar(medios.webp, 'f', '203.0.113.2')).status).toBe(201);
    expect(pendientes()).toEqual([]);
  });

  it('se libera al pasar la hora', async () => {
    const inicio = Date.now();
    for (let i = 0; i < 10; i++) await registrar(medios.webp);
    expect((await registrar(medios.webp)).status).toBe(429);
    jest.spyOn(Date, 'now').mockReturnValue(inicio + 61 * 60 * 1000);
    expect((await registrar(medios.webp)).status).toBe(201);
  });

  it('un ataque de volumen aprieta los límites sin bloquear a quien se registra', async () => {
    // Muchas conexiones distintas: el antiguo tope global de 60 las habría
    // bloqueado a todas.
    for (let i = 0; i < 80; i++) {
      const res = await registrar(medios.webp, 'f', `198.51.100.${i}`);
      expect(res.status).toBe(201);
    }
    limites.aceptadoRegistro(LIMITES.saturacion.bytesPorDia);
    const ip = '203.0.113.50';
    expect((await registrar(fotoDe(300 * 1024), 'f', ip)).status).toBe(413);
    expect((await registrar(medios.webp, 'f', ip)).status).toBe(201);
    expect((await registrar(medios.webp, 'f', ip)).status).toBe(429);
  });

  it('tope diario de disco para lo anónimo', async () => {
    limites.aceptadoRegistro(LIMITES.anonimoBytesPorDia);
    expect((await registrar(medios.webp)).status).toBe(429);
    // Quien tiene sesión no se ve afectado.
    expect((await subir(medios.jpg, 'a.jpg')).status).toBe(201);
  });
});

describe('un día de ataque anónimo (simulación del limitador)', () => {
  const HORA = 60 * 60 * 1000;

  // Cada conexión sube cada hora todo lo que se le permite, al peso máximo.
  function atacar(conexiones: number) {
    const limitador = new LimiteSubidas();
    const reloj = jest.spyOn(Date, 'now');
    const inicio = 1_800_000_000_000;
    let total = 0;
    for (let hora = 0; hora < 24; hora++) {
      reloj.mockReturnValue(inicio + hora * HORA + (hora ? 1 : 0));
      for (let c = 0; c < conexiones; c++) {
        while (limitador.intentoRegistro(`atacante-${c}`) === null) {
          const bytes = limitador.maximoRegistro();
          limitador.aceptadoRegistro(bytes);
          total += bytes;
        }
      }
    }
    reloj.mockReturnValue(inicio + 23 * HORA + 2);
    return {
      mb: total / MB,
      registroPosible: limitador.intentoRegistro('persona-real') === null,
    };
  }

  it.each([1, 2, 6, 15])(
    'con %i conexiones atacando, la gente real sigue pudiendo registrarse',
    (conexiones) => {
      const { mb, registroPosible } = atacar(conexiones);
      expect(registroPosible).toBe(true);
      expect(mb).toBeLessThan(200);
    },
  );

  it('límite conocido: 25 conexiones todo el día sí agotan el tope', () => {
    const { mb, registroPosible } = atacar(25);
    expect(registroPosible).toBe(false);
    expect(mb).toBeLessThanOrEqual(201);
  });
});

describe('flujos de la app con sesión', () => {
  it.each<[string, () => Buffer, string, string, string, string]>([
    // flujo, datos, nombre que envía la app, tipo que declara, extensión, MIME
    [
      'foto de perfil',
      () => medios.webp,
      'foto.webp',
      'image/webp',
      'webp',
      'image/webp',
    ],
    [
      'foto de galería',
      () => medios.png,
      'IMG.PNG',
      'image/png',
      'png',
      'image/png',
    ],
    [
      'foto de publicación',
      () => medios.jpg,
      'foto.jpg',
      'image/jpeg',
      'jpg',
      'image/jpeg',
    ],
    ['foto sin extensión', () => medios.jpg, 'blob', '', 'jpg', 'image/jpeg'],
    [
      'video de publicación',
      () => medios['vp9.webm'],
      'recorte.webm',
      'video/webm',
      'webm',
      'video/webm',
    ],
    [
      'video de historia',
      () => medios.webm,
      'historia-video-1.webm',
      'video/webm',
      'webm',
      'video/webm',
    ],
    [
      'video del teléfono',
      () => medios.mp4,
      'VID.mp4',
      'video/mp4',
      'mp4',
      'video/mp4',
    ],
    [
      'video de iPhone',
      () => medios.mov,
      'IMG.MOV',
      'video/quicktime',
      'mov',
      'video/quicktime',
    ],
    [
      'recorrido MP4 llamado .webm',
      () => medios.mp4,
      'recorrido.webm',
      'video/webm',
      'mp4',
      'video/mp4',
    ],
    ['sticker GIF', () => medios.gif, 's.gif', 'image/gif', 'gif', 'image/gif'],
    [
      'nota de voz',
      () => medios['voz.webm'],
      'nota-voz.webm',
      'audio/webm',
      'webm',
      'video/webm',
    ],
    [
      'nota de voz en MP4',
      () => medios.m4a,
      'nota-voz.webm',
      'audio/webm',
      'm4a',
      'audio/mp4',
    ],
    ['audio MP3', () => medios.mp3, 'a.mp3', 'audio/mpeg', 'mp3', 'audio/mpeg'],
  ])('%s', async (_, datos, nombre, tipo, extension, mime) => {
    const res = await subir(datos(), nombre, tipo || undefined);
    expect(res.status).toBe(201);
    expect(cuerpo(res).url.endsWith(`.${extension}`)).toBe(true);
    const archivo = await binario(rutaDe(cuerpo(res).url));
    expect(archivo.status).toBe(200);
    expect(archivo.headers['content-type']).toBe(mime);
    expect(archivo.headers['x-content-type-options']).toBe('nosniff');
    expect(archivo.headers['content-security-policy']).toContain(
      "default-src 'none'",
    );
    expect(archivo.headers['content-security-policy']).not.toContain('sandbox');
    expect(archivo.headers['content-disposition']).toBeUndefined();
    expect(archivo.headers['access-control-allow-origin']).toBe('*');
    expect(Buffer.compare(archivo.body as Buffer, datos())).toBe(0);
  });

  it.each<[string, () => Buffer, string]>([
    ['pdf', () => pdf(), 'application/pdf'],
    [
      'docx',
      () => docx(),
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
    [
      'xlsx',
      () => xlsx(),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ],
    ['doc', () => ole(['WordDocument']), 'application/msword'],
    ['xls', () => ole(['Workbook']), 'application/vnd.ms-excel'],
  ])(
    'documento %s por chat: se acepta y se descarga',
    async (ext, datos, mime) => {
      // Algunos teléfonos declaran los documentos como "octet-stream".
      const res = await subir(datos(), `lista.${ext}`);
      expect(res.status).toBe(201);
      const archivo = await binario(rutaDe(cuerpo(res).url));
      expect(archivo.headers['content-type']).toBe(mime);
      expect(archivo.headers['content-disposition']).toBe('attachment');
      expect(archivo.headers['content-security-policy']).toContain('sandbox');
      expect(Buffer.compare(archivo.body as Buffer, datos())).toBe(0);
    },
  );

  it('video por partes (para adelantar y retroceder)', async () => {
    const res = await subir(medios.mp4, 'v.mp4');
    const parte = await request(app.getHttpServer())
      .get(rutaDe(cuerpo(res).url))
      .set('Range', 'bytes=0-99');
    expect(parte.status).toBe(206);
    expect(parte.headers['content-type']).toBe('video/mp4');
    expect(parte.headers['content-length']).toBe('100');
  });

  it.each<[string, string, string]>([
    ['x.html', 'text/html', '<!doctype html><script>alert(1)</script>'],
    ['x.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['foto.jpg', 'image/jpeg', '<script>alert(1)</script>'],
    ['x.js', 'image/png', 'alert(1)'],
    ['lista.pdf', 'application/pdf', '<html><body>falso</body></html>'],
    ['setup.exe', 'video/mp4', 'MZ\x90\x00'],
  ])('rechaza %s (%s) y no deja rastro', async (nombre, tipo, contenido) => {
    const res = await subir(Buffer.from(contenido, 'latin1'), nombre, tipo);
    expect(res.status).toBe(400);
    expect(cuerpo(res).message).toContain('Formato no permitido');
    expect(publicados()).toEqual([]);
    expect(pendientes()).toEqual([]);
  });

  it('no admite dos archivos en una misma subida', async () => {
    const res = await subir(medios.jpg, 'a.jpg').attach(
      'archivo',
      medios.jpg,
      'b.jpg',
    );
    expect(res.status).toBe(400);
    expect(publicados()).toEqual([]);
    expect(pendientes()).toEqual([]);
  });

  it('límites de tamaño: foto 25 MB y video 40 MB', async () => {
    expect((await subir(fotoDe(26 * MB), 'grande.jpg')).status).toBe(413);
    expect((await subir(Buffer.alloc(41 * MB), 'v.mp4')).status).toBe(413);
    expect(publicados()).toEqual([]);
    expect(pendientes()).toEqual([]);
    expect((await subir(fotoDe(20 * MB), 'ok.jpg')).status).toBe(201);
  }, 60_000);

  it('límite de frecuencia y de volumen por miembro', async () => {
    for (let i = 1; i < LIMITES.miembro.intentosPorHora; i++) {
      limites.intentoMiembro(1);
    }
    expect((await subir(medios.jpg, 'a.jpg')).status).toBe(201);
    expect((await subir(medios.jpg, 'a.jpg')).status).toBe(429);

    const otro = Date.now() + 2 * 60 * 60 * 1000;
    jest.spyOn(Date, 'now').mockReturnValue(otro);
    limites.aceptadoMiembro(1, LIMITES.miembro.bytesPorHora);
    expect((await subir(medios.jpg, 'a.jpg')).status).toBe(429);
  });
});

describe('archivos subidos antes de este cambio', () => {
  const pagina = '<!doctype html><script>alert(1)</script>';
  const antiguos: [string, string | (() => Buffer), string, boolean][] = [
    // nombre, contenido, MIME entregado, ¿se fuerza la descarga?
    ['pagina.html', pagina, 'application/octet-stream', true],
    [
      'dibujo.svg',
      '<svg onload="alert(1)"/>',
      'application/octet-stream',
      true,
    ],
    ['codigo.js', 'alert(1)', 'application/octet-stream', true],
    ['sin-extension', () => medios.jpg, 'application/octet-stream', true],
    ['raro.constructor', pagina, 'application/octet-stream', true],
    ['IMG.JPG', () => medios.jpg, 'image/jpeg', false],
    ['foto.jfif', () => medios.jpg, 'image/jpeg', false],
    ['falsa.jpg', pagina, 'image/jpeg', false],
    ['video.webm', () => medios.webm, 'video/webm', false],
    ['acta.pdf', pagina, 'application/pdf', true],
  ];

  it('se entregan sin ejecutarse y sin modificarse en disco', async () => {
    const huella = (n: string) =>
      createHash('sha256')
        .update(readFileSync(join(uploads(), n)))
        .digest('hex');
    for (const [nombre, contenido] of antiguos) {
      writeFileSync(
        join(uploads(), nombre),
        typeof contenido === 'string' ? contenido : contenido(),
      );
    }
    const antes = antiguos.map(([n]) => huella(n));
    await subir(medios.jpg, 'IMG.JPG');
    await subir(Buffer.from(pagina), 'pagina.html');

    for (const [nombre, , mime, descarga] of antiguos) {
      const res = await binario(`/uploads/${nombre}`);
      expect([nombre, res.status]).toEqual([nombre, 200]);
      expect([nombre, res.headers['content-type']]).toEqual([nombre, mime]);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toContain(
        "default-src 'none'",
      );
      expect([
        nombre,
        res.headers['content-security-policy'].includes('sandbox'),
      ]).toEqual([nombre, descarga]);
      expect([nombre, res.headers['content-disposition']]).toEqual([
        nombre,
        descarga ? 'attachment' : undefined,
      ]);
    }
    expect(antiguos.map(([n]) => huella(n))).toEqual(antes);
  });

  it('la carpeta de archivos sin revisar no se publica', async () => {
    mkdirSync(join(uploads(), '.pendientes'), { recursive: true });
    writeFileSync(join(uploads(), '.pendientes', 'abc'), pagina);
    const servidor = request(app.getHttpServer());
    for (const ruta of [
      '/uploads/.pendientes/abc',
      '/uploads/%2Ependientes/abc',
    ]) {
      expect((await servidor.get(ruta)).status).toBe(404);
    }
  });
});

describe('identificación de la conexión', () => {
  const pedido = (ip: string, real?: string) =>
    ({
      ip,
      headers: real ? { 'x-real-ip': real } : {},
      socket: {},
    }) as never;

  afterEach(() => delete process.env.RAILWAY_PROJECT_ID);

  it('fuera de Railway ignora X-Real-IP (se puede inventar)', () => {
    delete process.env.RAILWAY_PROJECT_ID;
    expect(claveConexion(pedido('10.0.0.1', '1.2.3.4'))).toBe('10.0.0.1');
  });

  it('en Railway usa la IP del visitante', () => {
    process.env.RAILWAY_PROJECT_ID = 'x';
    expect(claveConexion(pedido('10.0.0.1', '1.2.3.4'))).toBe('1.2.3.4');
  });

  it('agrupa IPv6 por bloque y normaliza IPv4', () => {
    const a = claveConexion(pedido('2001:db8:1:2:aaaa::1'));
    expect(claveConexion(pedido('2001:0db8:0001:0002:bbbb::9'))).toBe(a);
    expect(claveConexion(pedido('2001:db8:1:3::1'))).not.toBe(a);
    expect(claveConexion(pedido('::ffff:1.2.3.4'))).toBe('1.2.3.4');
  });
});
