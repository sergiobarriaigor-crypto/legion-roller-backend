// SEG-02: nadie borra ni reutiliza archivos ajenos. Usa los servicios reales con
// una base de datos SIMULADA en memoria y archivos en una carpeta temporal; no
// reemplaza la comprobación con PostgreSQL antes de publicar.
/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-require-imports */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHmac } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../notificaciones-push/notificaciones-push.service', () => ({
  NotificacionesPushService: class {},
}));

import { AuthService } from '../auth/auth.service';
import { CalendarioLimpiezaScheduler } from '../calendario/calendario-limpieza.scheduler';
import { CalendarioService } from '../calendario/calendario.service';
import { ChatService } from '../chat/chat.service';
import { EmprendedoresService } from '../emprendedores/emprendedores.service';
import { FlyoverLimpiezaScheduler } from '../flyover/flyover-limpieza.scheduler';
import { HistoriasService } from '../historias/historias.service';
import { PerfilService } from '../perfil/perfil.service';
import { PostsService } from '../posts/posts.service';
import { PublicacionesService } from '../publicaciones/publicaciones.service';
import { crearBase, type Fila } from '../../test/base-simulada';
import {
  codigoDeReclamo,
  type Firmante,
  loSubio,
  nombreMarcado,
  reclamoValido,
} from './firma-archivos';

// ---------------------------------------------------------------- entorno
const VICTIMA = 1;
const ATACANTE = 2;
const ADMIN = 9;
const CLAVE = 'clave-solo-para-pruebas-0123456789abcdef';
const HACE_40_DIAS = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);

let carpeta: string;
let original: string;
let db: any;
let s: ReturnType<typeof servicios>;
let n = 0;

function servicios() {
  const push: any = {
    enviarAMiembros: async () => {},
    enviarATodos: async () => {},
  };
  const gateway: any = { emitir: () => {} };
  const presencia: any = { estaConectado: () => false };
  // Sin bloqueos entre integrantes: estas pruebas son de archivos, no de eso.
  const bloqueos: any = {
    ocultosPara: async () => [],
    hayBloqueoEntre: async () => false,
  };
  const chat = new ChatService(db, gateway, presencia, push, bloqueos);
  const calendario = new CalendarioService(db, push);
  return {
    chat,
    calendario,
    perfil: new PerfilService(db, bloqueos),
    posts: new PostsService(db, chat, push, bloqueos),
    historias: new HistoriasService(db, gateway, push, bloqueos),
    fichas: new EmprendedoresService(db, chat, push),
    publicaciones: new PublicacionesService(db),
    registro: new AuthService(db, {} as any, {} as any),
    limpiezaCalendario: new CalendarioLimpiezaScheduler(db, calendario),
    limpiezaVideos: new FlyoverLimpiezaScheduler(db),
  };
}

beforeAll(() => {
  original = process.cwd();
  carpeta = mkdtempSync(join(tmpdir(), 'seg02-'));
  process.chdir(carpeta);
});
afterAll(() => {
  process.chdir(original);
  rmSync(carpeta, { recursive: true, force: true });
});
beforeEach(() => {
  process.env.FIRMA_ARCHIVOS_CLAVE = CLAVE;
  rmSync(join(carpeta, 'uploads'), { recursive: true, force: true });
  mkdirSync(join(carpeta, 'uploads'));
  db = crearBase();
  s = servicios();
});

const URL_BASE = 'https://backend.test/uploads/';
function enDisco(nombre: string): string {
  writeFileSync(join(carpeta, 'uploads', nombre), 'x');
  return URL_BASE + nombre;
}
// Subido ahora: lleva la marca de quien lo sube.
const subido = (por: Firmante) => enDisco(nombreMarcado(por, 'jpg'));
// Anterior a la marca: nadie puede demostrar que lo subió.
const antiguo = () => enDisco(`${HACE_40_DIAS.getTime()}-${++n}abc.jpg`);
const sinCodigo = (url: string) => url.split('?')[0];
const nombreDe = (url: string) => sinCodigo(url).slice(URL_BASE.length);
// Lo que recibe un visitante al subir su foto de registro.
function deRegistro(): string {
  const url = subido('registro');
  return `${url}?reclamo=${codigoDeReclamo(nombreDe(url))}`;
}
const existe = (url: string) =>
  existsSync(join(carpeta, 'uploads', nombreDe(url)));
const deLaVictima = (url: string) =>
  db.fotoGaleria.sembrar({ miembroId: VICTIMA, url });

// ---------------------------------------------------------------- A · borrado
// Cada camino del backend que puede retirar un archivo. `quien` tiene la
// dirección en su propio registro y ejecuta la acción.
const caminos: [string, (url: string) => Promise<unknown>][] = [
  [
    'reemplazar la foto de perfil',
    async (url) => {
      db.miembro.sembrar({ id: ATACANTE, fotoUrl: url });
      return s.perfil.setFoto(ATACANTE, subido(ATACANTE));
    },
  ],
  [
    'quitar la foto de perfil',
    async (url) => {
      db.miembro.sembrar({ id: ATACANTE, fotoUrl: url });
      return s.perfil.quitarFoto(ATACANTE);
    },
  ],
  [
    'eliminar una foto de la galería',
    async (url) => {
      const f = db.fotoGaleria.sembrar({ miembroId: ATACANTE, url });
      return s.perfil.eliminarFotoGaleria(f.id, ATACANTE, 'usuario');
    },
  ],
  [
    'eliminar un post',
    async (url) => {
      const p = db.post.sembrar({
        autorId: ATACANTE,
        fotos: JSON.stringify([url]),
      });
      return s.posts.eliminar(p.id, ATACANTE, 'usuario');
    },
  ],
  [
    'limpieza de posts vencidos',
    async (url) => {
      db.post.sembrar({
        autorId: ATACANTE,
        videoUrl: url,
        createdAt: HACE_40_DIAS,
      });
      return s.posts.purgarPostsVencidos();
    },
  ],
  [
    'eliminar una historia (sticker)',
    async (url) => {
      const h = db.historia.sembrar({
        autorId: ATACANTE,
        mediaUrl: 'https://otro.test/nada.jpg',
        fotosSticker: JSON.stringify([{ url }]),
      });
      return s.historias.eliminar(h.id, ATACANTE, 'usuario');
    },
  ],
  [
    'limpieza de historias vencidas',
    async (url) => {
      db.historia.sembrar({
        autorId: ATACANTE,
        mediaUrl: url,
        fotosSticker: null,
        createdAt: HACE_40_DIAS,
      });
      return s.historias.purgarHistoriasVencidas();
    },
  ],
  [
    'eliminar un mensaje para todos',
    async (url) => {
      const m = db.mensajeChat.sembrar({
        sala: 'grupal',
        autorId: ATACANTE,
        adjuntoUrl: url,
      });
      return s.chat.eliminarMensaje(m.id, ATACANTE, 'todos', false);
    },
  ],
  [
    'limpieza de mensajes vencidos',
    async (url) => {
      db.mensajeChat.sembrar({
        sala: 'grupal',
        autorId: ATACANTE,
        adjuntoUrl: url,
        createdAt: HACE_40_DIAS,
      });
      return s.chat.purgarMensajesVencidos();
    },
  ],
  [
    'eliminar la ficha de emprendedor',
    async (url) => {
      db.emprendedor.sembrar({
        miembroId: ATACANTE,
        fotos: JSON.stringify([url]),
      });
      return s.fichas.eliminarMiFicha(ATACANTE);
    },
  ],
  [
    'eliminar una actividad del calendario',
    async (url) => {
      const a = db.actividadCalendario.sembrar({
        creadorId: ATACANTE,
        fotoUrl: url,
      });
      return s.calendario.eliminarActividad(ATACANTE, a.id);
    },
  ],
  [
    'limpieza de fotos del calendario',
    async (url) => {
      db.actividadCalendario.sembrar({
        creadorId: ATACANTE,
        fotoUrl: url,
        fecha: '2020-01-01',
      });
      return s.limpiezaCalendario.purgarFotosVencidas();
    },
  ],
  [
    'limpieza de videos 3D vencidos',
    async (url) => {
      db.videoFlyover.sembrar({
        miembroId: ATACANTE,
        videoUrl: url,
        estado: 'listo',
        createdAt: HACE_40_DIAS,
      });
      return s.limpiezaVideos.purgarVideosVencidos();
    },
  ],
  [
    'el admin elimina una publicación',
    async (url) => {
      const p = db.publicacion.sembrar({ fotos: JSON.stringify([url]) });
      return s.publicaciones.eliminar(p.id);
    },
  ],
  [
    'limpieza de publicaciones vencidas',
    async (url) => {
      db.publicacion.sembrar({
        fotos: JSON.stringify([url]),
        duracionHoras: 1,
        createdAt: HACE_40_DIAS,
      });
      return s.publicaciones.purgarPublicacionesVencidas();
    },
  ],
];

describe('A · borrado', () => {
  it.each(caminos)(
    '%s: conserva el archivo que otro usa',
    async (_, accion) => {
      const url = antiguo();
      deLaVictima(url);
      await accion(url);
      expect(existe(url)).toBe(true);
    },
  );

  it.each(caminos)(
    '%s: sigue borrando cuando nadie más lo usa',
    async (_, accion) => {
      const url = antiguo();
      await accion(url);
      expect(existe(url)).toBe(false);
    },
  );

  it.each([
    ['?v=2', (u: string) => `${u}?v=2`],
    ['#x', (u: string) => `${u}#x`],
    ['otro dominio', (u: string) => u.replace('backend.test', 'otro.test')],
    ['http', (u: string) => u.replace('https', 'http')],
    ['mayúsculas', (u: string) => URL_BASE + nombreDe(u).toUpperCase()],
    ['/UPLOADS/', (u: string) => u.replace('/uploads/', '/UPLOADS/')],
    ['barra invertida', (u: string) => u.replace('/uploads/', '\\uploads\\')],
    ['sin dominio', (u: string) => `/uploads/${nombreDe(u)}`],
  ])('no se esquiva con %s', async (_, variar) => {
    const url = antiguo();
    deLaVictima(url);
    db.miembro.sembrar({ id: ATACANTE, fotoUrl: variar(url) });
    await s.perfil.quitarFoto(ATACANTE);
    expect(existe(url)).toBe(true);
  });

  it.each([
    'x:/uploads/..\\fuera.txt',
    'https://h/uploads/../fuera.txt',
    'https://h/uploads/..%2ffuera.txt',
    'https://h/uploads/..\\fuera.txt',
    'file:///uploads/fuera.txt',
  ])('no toca nada fuera de la carpeta: %s', async (ruta) => {
    writeFileSync(join(carpeta, 'fuera.txt'), 'x');
    db.miembro.sembrar({ id: ATACANTE, fotoUrl: ruta });
    await s.perfil.quitarFoto(ATACANTE);
    expect(existsSync(join(carpeta, 'fuera.txt'))).toBe(true);
  });

  it('no borra archivos ocultos', async () => {
    writeFileSync(join(carpeta, 'uploads', '.gitkeep'), '');
    db.miembro.sembrar({ id: ATACANTE, fotoUrl: `${URL_BASE}.gitkeep` });
    await s.perfil.quitarFoto(ATACANTE);
    expect(existsSync(join(carpeta, 'uploads', '.gitkeep'))).toBe(true);
  });

  it('un adjunto reenviado vive hasta que se elimina la última copia', async () => {
    const url = subido(VICTIMA);
    db.miembro.sembrar({ id: 3 });
    const original = db.mensajeChat.sembrar({
      sala: 'dm-1-2',
      autorId: VICTIMA,
      texto: '',
      adjuntoTipo: 'foto',
      adjuntoUrl: url,
    });
    await s.chat.reenviarMensaje(original.id, ATACANTE, [3]);
    const copia = db.mensajeChat.filas.find((m: Fila) => m.sala === 'dm-2-3');
    expect(copia.adjuntoUrl).toBe(url);

    await s.chat.eliminarMensaje(original.id, VICTIMA, 'todos', false);
    expect(existe(url)).toBe(true);
    await s.chat.eliminarMensaje(copia.id, ATACANTE, 'todos', false);
    expect(existe(url)).toBe(false);
  });

  it('conserva la foto que el mismo miembro tiene también en su galería', async () => {
    const url = antiguo();
    db.miembro.sembrar({ id: VICTIMA, fotoUrl: url });
    deLaVictima(url);
    await s.perfil.quitarFoto(VICTIMA);
    expect(existe(url)).toBe(true);
  });

  it.each([
    ['pendiente', true],
    ['aceptada', false],
    ['rechazada', false],
  ])('solicitud de registro %s: conserva = %s', async (estado, conserva) => {
    const url = antiguo();
    db.solicitudRegistro.sembrar({ estado, fotoUrl: url });
    db.miembro.sembrar({ id: VICTIMA, fotoUrl: url });
    await s.perfil.quitarFoto(VICTIMA);
    expect(existe(url)).toBe(conserva);
  });

  it('conserva el archivo si un dato guardado es ilegible y lo menciona', async () => {
    const url = antiguo();
    db.post.sembrar({ autorId: VICTIMA, fotos: `["${url}"` });
    db.miembro.sembrar({ id: ATACANTE, fotoUrl: url });
    await s.perfil.quitarFoto(ATACANTE);
    expect(existe(url)).toBe(true);
  });

  it('si la base de datos falla, conserva el archivo y no hace fallar la acción', async () => {
    const url = antiguo();
    const f = db.fotoGaleria.sembrar({ miembroId: ATACANTE, url });
    db.videoFlyover.findMany = async () => {
      throw new Error('base caída');
    };
    await expect(
      s.perfil.eliminarFotoGaleria(f.id, ATACANTE, 'usuario'),
    ).resolves.toBeDefined();
    expect(existe(url)).toBe(true);
  });

  it('no cambia quién puede eliminar cada registro', async () => {
    const url = antiguo();
    const f = db.fotoGaleria.sembrar({ miembroId: VICTIMA, url });
    await expect(
      s.perfil.eliminarFotoGaleria(f.id, ATACANTE, 'usuario'),
    ).rejects.toMatchObject({ status: 403 });
    await s.perfil.eliminarFotoGaleria(f.id, ADMIN, 'admin');
    expect(existe(url)).toBe(false);
  });
});

// ------------------------------------------------------------- B · publicación
// Cada camino que guarda la dirección de un archivo. Devuelve cuántos registros
// quedaron apuntando a ella a nombre de quien publica.
const publicaciones: [string, (url: string) => Promise<unknown>, string][] = [
  [
    'registro de cuenta',
    (url) =>
      s.registro.registrar({
        nombre: 'Nuevo',
        correo: 'nuevo@test.cl',
        clave: 'clave-de-prueba',
        fechaNacimiento: '2000-01-01',
        fotoUrl: url,
      } as any),
    'solicitudRegistro',
  ],
  [
    'foto de perfil',
    (url) => {
      if (!db.miembro.filas.length) db.miembro.sembrar({ id: ATACANTE });
      return s.perfil.setFoto(ATACANTE, url);
    },
    'miembro',
  ],
  [
    'galería',
    (url) => s.perfil.agregarFotoGaleria(ATACANTE, url),
    'fotoGaleria',
  ],
  [
    'post con fotos',
    async (url) => s.posts.crear(ATACANTE, { fotos: [url] } as any),
    'post',
  ],
  [
    'post con video',
    async (url) =>
      s.posts.crear(ATACANTE, { tipo: 'video', videoUrl: url } as any),
    'post',
  ],
  [
    'editar un post',
    (url) => {
      const p = db.post.sembrar({ autorId: ATACANTE, fotos: null });
      return s.posts.actualizar(p.id, ATACANTE, { fotos: [url] } as any);
    },
    'post',
  ],
  [
    'historia',
    (url) =>
      s.historias.crear(ATACANTE, { tipo: 'foto', mediaUrl: url } as any),
    'historia',
  ],
  [
    'sticker de historia',
    (url) =>
      s.historias.crear(ATACANTE, {
        tipo: 'foto',
        mediaUrl: 'https://otro.test/nada.jpg',
        fotosSticker: JSON.stringify([{ url }]),
      } as any),
    'historia',
  ],
  [
    'adjunto de chat',
    (url) => {
      // Para escribir en el grupal hay que haber aceptado las normas de
      // convivencia: aquí se parte de un miembro que ya las aceptó, porque lo
      // que se prueba es la propiedad del archivo, no las normas.
      const fila = db.miembro.filas.find((m: any) => m.id === ATACANTE);
      if (fila) fila.normasChatAceptadasEn = new Date();
      else
        db.miembro.sembrar({ id: ATACANTE, normasChatAceptadasEn: new Date() });
      return s.chat.enviarMensaje('grupal', ATACANTE, {
        adjuntoTipo: 'foto',
        adjuntoUrl: url,
      } as any);
    },
    'mensajeChat',
  ],
  [
    'ficha nueva',
    (url) => s.fichas.guardarFicha(ATACANTE, { fotos: [url] } as any),
    'emprendedor',
  ],
  [
    'editar la ficha',
    (url) => {
      db.emprendedor.sembrar({ miembroId: ATACANTE, fotos: null });
      return s.fichas.guardarFicha(ATACANTE, { fotos: [url] } as any);
    },
    'emprendedor',
  ],
  [
    'actividad del calendario',
    (url) => s.calendario.crearActividad(ATACANTE, { fotoUrl: url } as any),
    'actividadCalendario',
  ],
  [
    'editar una actividad',
    (url) => {
      const a = db.actividadCalendario.sembrar({ creadorId: ATACANTE });
      return s.calendario.editarActividad(ATACANTE, a.id, {
        fotoUrl: url,
      } as any);
    },
    'actividadCalendario',
  ],
  [
    'publicación del admin',
    (url) => s.publicaciones.crear({ fotos: [url] } as any, ADMIN),
    'publicacion',
  ],
];

// El archivo que cada camino puede publicar legítimamente.
const propio = (camino: string) => {
  if (camino === 'registro de cuenta') return deRegistro();
  return subido(camino === 'publicación del admin' ? ADMIN : ATACANTE);
};

const guardada = (tabla: string, url: string) =>
  db[tabla].filas.some((f: Fila) => JSON.stringify(f).includes(nombreDe(url)));

describe('B · publicación', () => {
  it.each(publicaciones)(
    '%s: acepta el archivo que subió quien publica',
    async (camino, publicar, tabla) => {
      const url = propio(camino);
      await publicar(url);
      expect(guardada(tabla, url)).toBe(true);
    },
  );

  it.each(publicaciones)(
    '%s: rechaza un archivo que otro usa, aunque sea propio',
    async (camino, publicar, tabla) => {
      const url = propio(camino);
      deLaVictima(sinCodigo(url));
      await expect(publicar(url)).rejects.toMatchObject({ status: 400 });
      if (tabla !== 'fotoGaleria') expect(guardada(tabla, url)).toBe(false);
      else expect(db.fotoGaleria.filas).toHaveLength(1);
    },
  );

  it.each(publicaciones)(
    '%s: rechaza el archivo que otro subió y nadie usa, aunque conozca la dirección',
    async (_, publicar, tabla) => {
      const url = subido(VICTIMA);
      await expect(publicar(url)).rejects.toMatchObject({ status: 400 });
      expect(guardada(tabla, url)).toBe(false);
      expect(existe(url)).toBe(true);
    },
  );

  it.each(publicaciones)(
    '%s: rechaza un archivo antiguo sin dueño conocido',
    async (_, publicar) => {
      const url = antiguo();
      await expect(publicar(url)).rejects.toMatchObject({ status: 400 });
      expect(existe(url)).toBe(true);
    },
  );

  it.each([
    ['con ?v=2', (u: string) => `${u}?v=2`],
    ['con #', (u: string) => `${u}#`],
    ['con otro dominio', (u: string) => u.replace('backend.test', 'o.test')],
    ['en /Uploads/', (u: string) => u.replace('/uploads/', '/Uploads/')],
    ['sin protocolo', (u: string) => u.replace('https:', '')],
    ['sin dominio', (u: string) => `/uploads/${nombreDe(u)}`],
    ['con barras invertidas', (u: string) => u.replace(/\//g, '\\')],
    ['con letras codificadas', (u: string) => u.replace('/s/1', '/s/%31')],
    ['con doble barra', (u: string) => u.replace('/uploads/', '/uploads//')],
  ])('rechaza el archivo de otro escrito %s', async (_, variar) => {
    const url = subido(VICTIMA);
    deLaVictima(url);
    db.miembro.sembrar({ id: ATACANTE });
    await expect(s.perfil.setFoto(ATACANTE, variar(url))).rejects.toMatchObject(
      { status: 400 },
    );
  });

  it('rechaza un archivo que no existe', async () => {
    await expect(
      s.perfil.agregarFotoGaleria(
        ATACANTE,
        URL_BASE + nombreMarcado(ATACANTE, 'jpg'),
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('deja reutilizar un archivo propio, aunque sea antiguo', async () => {
    const url = antiguo();
    db.fotoGaleria.sembrar({ miembroId: ATACANTE, url });
    db.miembro.sembrar({ id: ATACANTE });
    await expect(s.perfil.setFoto(ATACANTE, url)).resolves.toBeDefined();
  });

  it('al editar respeta lo que el registro ya tenía', async () => {
    const vieja = `${antiguo()}?v=1`;
    const externa = 'https://otro.test/foto.jpg';
    db.emprendedor.sembrar({
      miembroId: ATACANTE,
      fotos: JSON.stringify([vieja, externa]),
    });
    await s.fichas.guardarFicha(ATACANTE, {
      fotos: [vieja, externa, subido(ATACANTE)],
    } as any);
    expect(JSON.parse(db.emprendedor.filas[0].fotos)).toHaveLength(3);
  });

  it('no altera las direcciones que no son de /uploads', async () => {
    db.miembro.sembrar({ id: ATACANTE });
    await expect(
      s.perfil.setFoto(ATACANTE, 'https://otro.test/avatar.png'),
    ).resolves.toBeDefined();
  });

  it('historia: música del catálogo sí, un archivo subido no', async () => {
    const base = { tipo: 'foto', mediaUrl: subido(ATACANTE) };
    await expect(
      s.historias.crear(ATACANTE, {
        ...base,
        musicaUrl: '/musica/fiesta/01.mp3',
      } as any),
    ).resolves.toBeDefined();
    await expect(
      s.historias.crear(ATACANTE, {
        ...base,
        mediaUrl: subido(ATACANTE),
        musicaUrl: subido(ATACANTE),
      } as any),
    ).rejects.toMatchObject({ status: 400 });
  });

  it.each(['{"url":"x"}', 'no es json'])(
    'historia: rechaza stickers mal formados (%s)',
    async (fotosSticker) => {
      await expect(
        s.historias.crear(ATACANTE, {
          tipo: 'foto',
          mediaUrl: subido(ATACANTE),
          fotosSticker,
        } as any),
      ).rejects.toMatchObject({ status: 400 });
    },
  );

  it('un visitante no puede reclamar la foto de otra solicitud pendiente', async () => {
    const url = deRegistro();
    db.solicitudRegistro.sembrar({
      estado: 'pendiente',
      fotoUrl: sinCodigo(url),
    });
    await expect(publicaciones[0][1](url)).rejects.toMatchObject({
      status: 400,
    });
  });
});

// ------------------------------------------------------- condiciones de carrera
// Detiene una operación de la base simulada hasta que la prueba la suelte.
function detener(tabla: string, metodo: string) {
  const real = db[tabla][metodo];
  let soltar!: () => void;
  let avisar!: () => void;
  const compuerta = new Promise<void>((r) => (soltar = r));
  const llegada = new Promise<void>((r) => (avisar = r));
  let primera = true;
  db[tabla][metodo] = async (arg: unknown) => {
    if (primera) {
      primera = false;
      avisar();
      await compuerta;
    }
    return real(arg);
  };
  return { llegada, soltar };
}
const unRato = () => new Promise((r) => setTimeout(r, 30));
const estado = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { status?: number }) => e.status,
  );

describe('condiciones de carrera', () => {
  function chatConAdjunto() {
    const url = subido(VICTIMA);
    db.miembro.sembrar({ id: 3 });
    const original = db.mensajeChat.sembrar({
      sala: 'dm-1-2',
      autorId: VICTIMA,
      texto: '',
      adjuntoTipo: 'foto',
      adjuntoUrl: url,
    });
    return { url, original };
  }

  it('reenviar mientras se elimina el original: la copia conserva su archivo', async () => {
    const { url, original } = chatConAdjunto();
    const guardando = detener('mensajeChat', 'create');
    const reenvio = estado(s.chat.reenviarMensaje(original.id, ATACANTE, [3]));
    await guardando.llegada;
    const borrado = s.chat.eliminarMensaje(
      original.id,
      VICTIMA,
      'todos',
      false,
    );
    await unRato();
    guardando.soltar();
    expect(await reenvio).toBe('ok');
    await borrado;
    expect(existe(url)).toBe(true);
  });

  it('eliminar mientras se reenvía: no queda una copia apuntando a nada', async () => {
    const { url, original } = chatConAdjunto();
    const comprobando = detener('videoFlyover', 'findMany');
    const borrado = s.chat.eliminarMensaje(
      original.id,
      VICTIMA,
      'todos',
      false,
    );
    await comprobando.llegada;
    // El reenvío ya leyó el original antes de que se eliminara.
    const leer = db.mensajeChat.findUnique;
    let primera = true;
    db.mensajeChat.findUnique = async (arg: unknown) => {
      if (!primera) return leer(arg);
      primera = false;
      return { ...original };
    };
    const reenvio = estado(s.chat.reenviarMensaje(original.id, ATACANTE, [3]));
    await unRato();
    comprobando.soltar();
    await borrado;
    expect(await reenvio).toBe(404);
    expect(db.mensajeChat.filas).toHaveLength(0);
    expect(existe(url)).toBe(false);
  });

  it('usar mientras se borra: se rechaza en vez de guardar un archivo borrado', async () => {
    const url = subido(VICTIMA);
    const f = db.fotoGaleria.sembrar({ miembroId: VICTIMA, url });
    db.miembro.sembrar({ id: VICTIMA });
    const comprobando = detener('videoFlyover', 'findMany');
    const borrado = s.perfil.eliminarFotoGaleria(f.id, VICTIMA, 'usuario');
    await comprobando.llegada;
    const uso = estado(s.perfil.setFoto(VICTIMA, url));
    await unRato();
    comprobando.soltar();
    await borrado;
    expect(await uso).toBe(400);
    expect(db.miembro.filas[0].fotoUrl).toBeUndefined();
  });

  it('borrar mientras se guarda un uso: el borrado espera y conserva', async () => {
    const url = subido(VICTIMA);
    const f = db.fotoGaleria.sembrar({ miembroId: VICTIMA, url });
    db.miembro.sembrar({ id: VICTIMA });
    const guardando = detener('miembro', 'update');
    const uso = estado(s.perfil.setFoto(VICTIMA, url));
    await guardando.llegada;
    const borrado = s.perfil.eliminarFotoGaleria(f.id, VICTIMA, 'usuario');
    await unRato();
    guardando.soltar();
    expect(await uso).toBe('ok');
    await borrado;
    expect(existe(url)).toBe(true);
  });

  it('dos miembros reclaman a la vez el mismo archivo: solo quien lo subió', async () => {
    const url = subido(VICTIMA);
    const resultados = await Promise.all([
      estado(s.perfil.agregarFotoGaleria(ATACANTE, url)),
      estado(s.perfil.agregarFotoGaleria(VICTIMA, url)),
    ]);
    expect(resultados).toEqual([400, 'ok']);
    expect(db.fotoGaleria.filas).toHaveLength(1);
  });

  it('archivos cruzados en distinto orden no se bloquean entre sí', async () => {
    const a = subido(VICTIMA);
    const b = subido(VICTIMA);
    const resultados = await Promise.all([
      estado(s.fichas.guardarFicha(VICTIMA, { fotos: [a, b] } as any)),
      estado(s.fichas.guardarFicha(ATACANTE, { fotos: [b, a] } as any)),
    ]);
    expect(resultados).toEqual(['ok', 400]);
  });

  it('un guardado que falla libera el turno', async () => {
    const url = subido(VICTIMA);
    const real = db.fotoGaleria.create;
    db.fotoGaleria.create = async () => {
      db.fotoGaleria.create = real;
      throw new Error('falló');
    };
    await expect(s.perfil.agregarFotoGaleria(VICTIMA, url)).rejects.toThrow(
      'falló',
    );
    await expect(
      s.perfil.agregarFotoGaleria(VICTIMA, url),
    ).resolves.toBeDefined();
  });
});

// ------------------------------------------------------------- marca de subida
describe('marca de subida', () => {
  const usar = (url: string, quien = ATACANTE) =>
    s.perfil.agregarFotoGaleria(quien, url);
  const rechazado = { status: 400 };
  const cambiarEn = (texto: string, i: number) =>
    texto.slice(0, i) + (texto[i] === '0' ? '1' : '0') + texto.slice(i + 1);
  // 13 de hora, guion, 24 de azar, guion, 32 de marca y ".jpg".
  const partes = (nombre: string) => ({
    base: nombre.slice(0, 38),
    marca: nombre.slice(39, 71),
  });

  it.each<[string, (nombre: string) => string]>([
    ['la marca', (x) => cambiarEn(x, 39)],
    ['el último carácter de la marca', (x) => cambiarEn(x, 70)],
    ['la parte al azar', (x) => cambiarEn(x, 20)],
    ['la hora', (x) => cambiarEn(x, 12)],
    ['la extensión', (x) => x.replace('.jpg', '.png')],
    [
      'la marca en mayúsculas',
      (x) => x.slice(0, 39) + x.slice(39).toUpperCase(),
    ],
  ])('rechaza una marca manipulada: cambia %s', async (_, alterar) => {
    const original = nombreDe(subido(ATACANTE));
    const nombre = alterar(original);
    expect(nombre).not.toBe(original);
    expect(loSubio(original, ATACANTE)).toBe(true);
    expect(loSubio(nombre, ATACANTE)).toBe(false);
    // Aunque existiera un archivo con ese nombre.
    await expect(usar(enDisco(nombre))).rejects.toMatchObject(rechazado);
  });

  it('una marca válida no sirve para reclamar otro archivo', async () => {
    const mio = partes(nombreDe(subido(ATACANTE)));
    const ajeno = partes(nombreDe(subido(VICTIMA)));
    const injerto = `${ajeno.base}-${mio.marca}.jpg`;
    expect(loSubio(injerto, ATACANTE)).toBe(false);
    await expect(usar(enDisco(injerto))).rejects.toMatchObject(rechazado);
  });

  it('el nombre no revela quién subió y solo se comprueba con la clave', () => {
    const uno = nombreDe(subido(ATACANTE));
    const dos = nombreDe(subido(ATACANTE));
    expect(uno).toMatch(/^\d{13}-[0-9a-f]{24}-[0-9a-f]{32}\.jpg$/);
    expect(partes(uno).marca).not.toBe(partes(dos).marca);
    process.env.FIRMA_ARCHIVOS_CLAVE = `otra-${CLAVE}`;
    expect(loSubio(uno, ATACANTE)).toBe(false);
  });

  it('la marca depende solo de la clave y los datos: sobrevive a un reinicio', () => {
    const base = `${Date.now()}-${'a1'.repeat(12)}`;
    const marca = createHmac('sha256', CLAVE)
      .update(`subida\n${ATACANTE}\n${base}.jpg`)
      .digest('hex')
      .slice(0, 32);
    expect(loSubio(`${base}-${marca}.jpg`, ATACANTE)).toBe(true);

    const nombre = nombreDe(subido(ATACANTE));
    // Una copia recién cargada del módulo, sin memoria de la anterior.
    jest.isolateModules(() => {
      const nuevo = require('./firma-archivos') as {
        loSubio: typeof loSubio;
      };
      expect(nuevo.loSubio).not.toBe(loSubio);
      expect(nuevo.loSubio(nombre, ATACANTE)).toBe(true);
      expect(nuevo.loSubio(nombre, VICTIMA)).toBe(false);
    });
  });

  it.each([
    ['sin clave', undefined],
    ['con una clave corta', 'corta'],
  ])('%s no se marca ni se acepta ninguna marca', async (_, valor) => {
    const miembro = subido(ATACANTE);
    const registro = deRegistro();
    if (valor === undefined) delete process.env.FIRMA_ARCHIVOS_CLAVE;
    else process.env.FIRMA_ARCHIVOS_CLAVE = valor;
    expect(() => nombreMarcado(ATACANTE, 'jpg')).toThrow(
      'No se pueden subir archivos',
    );
    await expect(usar(miembro)).rejects.toMatchObject(rechazado);
    await expect(publicaciones[0][1](registro)).rejects.toMatchObject(
      rechazado,
    );
  });

  it('al cambiar la clave, lo publicado se sigue editando y borrando', async () => {
    const publicada = subido(ATACANTE);
    const ficha = { fotos: [publicada] } as any;
    await s.fichas.guardarFicha(ATACANTE, ficha);
    const pendiente = subido(ATACANTE);
    process.env.FIRMA_ARCHIVOS_CLAVE = `otra-${CLAVE}`;
    await expect(usar(pendiente)).rejects.toMatchObject(rechazado);
    await expect(usar(publicada)).rejects.toMatchObject(rechazado);
    await expect(s.fichas.guardarFicha(ATACANTE, ficha)).resolves.toBeDefined();
    await s.fichas.eliminarMiFicha(ATACANTE);
    expect(existe(publicada)).toBe(false);
  });

  it('quien reenvió un adjunto no se adueña de él cuando se borra el original', async () => {
    const url = subido(VICTIMA);
    db.miembro.sembrar({ id: 3 });
    const original = db.mensajeChat.sembrar({
      sala: 'dm-1-2',
      autorId: VICTIMA,
      texto: '',
      adjuntoTipo: 'foto',
      adjuntoUrl: url,
    });
    await s.chat.reenviarMensaje(original.id, ATACANTE, [3]);
    await s.chat.eliminarMensaje(original.id, VICTIMA, 'todos', false);
    await expect(usar(url)).rejects.toMatchObject(rechazado);
    expect(existe(url)).toBe(true);
  });

  it('quien se registró puede volver a usar su foto', async () => {
    const url = sinCodigo(deRegistro());
    db.miembro.sembrar({ id: ATACANTE, fotoUrl: url });
    await expect(usar(url)).resolves.toBeDefined();
  });

  it('una foto reemplazada que queda sin uso solo la recupera quien la subió', async () => {
    const primera = subido(VICTIMA);
    await s.fichas.guardarFicha(VICTIMA, { fotos: [primera] } as any);
    await s.fichas.guardarFicha(VICTIMA, { fotos: [subido(VICTIMA)] } as any);
    expect(existe(primera)).toBe(true);
    await expect(usar(primera)).rejects.toMatchObject(rechazado);
    await expect(
      s.fichas.guardarFicha(ATACANTE, { fotos: [primera] } as any),
    ).rejects.toMatchObject(rechazado);
    await expect(usar(primera, VICTIMA)).resolves.toBeDefined();
  });

  it('un administrador no puede publicar lo que otro subió y no ha usado', async () => {
    const url = subido(ADMIN);
    await expect(
      s.publicaciones.crear({ fotos: [url] } as any, ADMIN + 1),
    ).rejects.toMatchObject(rechazado);
  });

  it('otro administrador edita una publicación: conserva las fotos y suma las suyas', async () => {
    const original = subido(ADMIN);
    const creada = await s.publicaciones.crear(
      { fotos: [original] } as any,
      ADMIN,
    );
    const fotos = [original, subido(ADMIN + 1)];
    await expect(
      s.publicaciones.actualizar(creada.id, { fotos } as any, ADMIN + 1),
    ).resolves.toBeDefined();
  });

  it.each([
    ['tabulador', '\t'],
    ['salto de línea', '\n'],
  ])('rechaza una dirección con un %s escondido en el nombre', async (_, x) => {
    const url = subido(ATACANTE);
    const i = URL_BASE.length + 5;
    await expect(
      usar(url.slice(0, i) + x + url.slice(i)),
    ).rejects.toMatchObject(rechazado);
  });
});

describe('registro de cuentas nuevas', () => {
  const registrar = (url: string) => publicaciones[0][1](url);
  const rechazado = { status: 400 };
  const codigoDe = (url: string) => url.split('?reclamo=')[1];

  it('guarda la dirección sin el código', async () => {
    const url = deRegistro();
    await registrar(url);
    expect(db.solicitudRegistro.filas[0].fotoUrl).toBe(sinCodigo(url));
  });

  it('sigue aceptando una foto externa', async () => {
    await expect(
      registrar('https://otro.test/avatar.png'),
    ).resolves.toBeDefined();
  });

  it('la dirección pública sin el código no basta', async () => {
    await expect(registrar(sinCodigo(deRegistro()))).rejects.toMatchObject(
      rechazado,
    );
  });

  it('el código de un archivo no sirve para otro', async () => {
    const otro = sinCodigo(deRegistro());
    const codigo = codigoDe(deRegistro());
    expect(reclamoValido(nombreDe(otro), codigo)).toBe(false);
    await expect(registrar(`${otro}?reclamo=${codigo}`)).rejects.toMatchObject(
      rechazado,
    );
  });

  it('la marca del nombre no sirve como código', async () => {
    const url = subido(ATACANTE);
    const marca = nombreDe(url).slice(39, 71);
    await expect(registrar(`${url}?reclamo=${marca}`)).rejects.toMatchObject(
      rechazado,
    );
  });

  it('un visitante no puede tomar el archivo de un miembro ni uno antiguo', async () => {
    for (const url of [subido(VICTIMA), antiguo()]) {
      await expect(registrar(url)).rejects.toMatchObject(rechazado);
      await expect(
        registrar(`${url}?reclamo=${'0'.repeat(32)}`),
      ).rejects.toMatchObject(rechazado);
    }
  });

  it('ni con un código calculado se puede registrar el archivo de un miembro', async () => {
    const url = subido(VICTIMA);
    await expect(
      registrar(`${url}?reclamo=${codigoDeReclamo(nombreDe(url))}`),
    ).rejects.toMatchObject(rechazado);
  });

  it('un miembro no puede tomar la foto de un visitante, ni con el código', async () => {
    const url = deRegistro();
    for (const intento of [url, sinCodigo(url)]) {
      await expect(
        s.perfil.agregarFotoGaleria(ATACANTE, intento),
      ).rejects.toMatchObject(rechazado);
    }
    await expect(registrar(url)).resolves.toBeDefined();
  });
});

// ------------------------------------- SEG-12 · cerrojo de PostgreSQL y recuperación
// La base simulada no tiene cerrojos reales: estas pruebas solo verifican la
// lógica de reacción (restaurar, conservar, 503, recuperar). Los cerrojos de
// verdad se prueban con PostgreSQL en backend/test/seg10 (SEG-10 y SEG-12).
describe('SEG-12 · borrado en tres tiempos y recuperación', () => {
  const {
    borrarArchivoSiNadieLoUsa,
    recuperarArchivosApartados,
  } = require('./archivos-en-uso');
  const fsp = require('node:fs').promises;
  const carpetaUploads = () => join(carpeta, 'uploads');
  const apartadoDe = (url: string, ms = Date.now() - 120_000, sufijo = 'abc123') =>
    join(carpetaUploads(), `${nombreDe(url)}.borrando-${ms}-${sufijo}`);
  const crearApartado = (url: string, ms?: number, contenido = 'x') => {
    const ruta = apartadoDe(url, ms);
    writeFileSync(ruta, contenido);
    return ruta;
  };
  afterEach(() => jest.restoreAllMocks());

  it('borra normalmente y no deja nada apartado', async () => {
    const url = antiguo();
    await borrarArchivoSiNadieLoUsa(db, url);
    expect(existe(url)).toBe(false);
    expect(
      require('node:fs').readdirSync(carpetaUploads()).filter((f: string) => f.includes('.borrando-')),
    ).toEqual([]);
  });

  it('si el cerrojo se pierde después de apartar, se restaura el archivo', async () => {
    const url = antiguo();
    const rename = fsp.rename.bind(fsp);
    jest.spyOn(fsp, 'rename').mockImplementation(async (...args: any[]) => {
      await rename(...args);
      db.$control.perderConexion = true; // la conexión cae justo tras apartar
    });
    await borrarArchivoSiNadieLoUsa(db, url);
    db.$control.perderConexion = false;
    expect(existe(url)).toBe(true);
  });

  it('si no se puede asegurar el archivo, borrar lo conserva', async () => {
    const url = antiguo();
    db.$control.perderConexion = true;
    await borrarArchivoSiNadieLoUsa(db, url);
    db.$control.perderConexion = false;
    expect(existe(url)).toBe(true);
  });

  it('si no se puede asegurar el archivo, publicar responde 503 y no guarda nada', async () => {
    const url = subido(ATACANTE);
    db.$control.perderConexion = true;
    await expect(s.perfil.agregarFotoGaleria(ATACANTE, url)).rejects.toMatchObject({
      status: 503,
    });
    db.$control.perderConexion = false;
    expect(db.fotoGaleria.filas).toHaveLength(0);
    expect(existe(url)).toBe(true);
  });

  it('un rechazo de permiso sigue siendo 400, no 503', async () => {
    const url = antiguo();
    await expect(s.perfil.agregarFotoGaleria(ATACANTE, url)).rejects.toMatchObject({
      status: 400,
    });
  });

  it('recuperación: un apartado sin uso se elimina', async () => {
    const url = antiguo();
    unlinkSync(join(carpetaUploads(), nombreDe(url)));
    const apartado = crearApartado(url);
    const r = await recuperarArchivosApartados(db, { graciaMs: 0 });
    expect(r).toMatchObject({ apartados: 1, eliminados: 1, restaurados: 0 });
    expect(existsSync(apartado)).toBe(false);
    expect(existe(url)).toBe(false);
  });

  it('recuperación: un apartado que alguien usa vuelve a su nombre (referencia colgante resuelta)', async () => {
    const url = antiguo();
    unlinkSync(join(carpetaUploads(), nombreDe(url)));
    deLaVictima(url);
    expect(existe(url)).toBe(false); // colgante
    const apartado = crearApartado(url);
    const r = await recuperarArchivosApartados(db, { graciaMs: 0 });
    expect(r).toMatchObject({ restaurados: 1 });
    expect(existsSync(apartado)).toBe(false);
    expect(existe(url)).toBe(true);
  });

  it('recuperación: es idempotente', async () => {
    const url = antiguo();
    unlinkSync(join(carpetaUploads(), nombreDe(url)));
    deLaVictima(url);
    crearApartado(url);
    await recuperarArchivosApartados(db, { graciaMs: 0 });
    const otra = await recuperarArchivosApartados(db, { graciaMs: 0 });
    expect(otra).toMatchObject({ apartados: 0, restaurados: 0, eliminados: 0 });
    expect(existe(url)).toBe(true);
  });

  it('recuperación: no sobrescribe un archivo distinto que ya tiene ese nombre', async () => {
    const url = antiguo(); // contenido "x"
    deLaVictima(url);
    const apartado = crearApartado(url, undefined, 'contenido distinto');
    const r = await recuperarArchivosApartados(db, { graciaMs: 0 });
    expect(r).toMatchObject({ conservados: 1, restaurados: 0 });
    expect(existsSync(apartado)).toBe(true); // se conserva para revisión
    expect(readFileSync(join(carpetaUploads(), nombreDe(url)), 'utf8')).toBe('x');
  });

  it('recuperación: si ya existe uno idéntico, solo descarta el duplicado', async () => {
    const url = antiguo(); // "x"
    deLaVictima(url);
    const apartado = crearApartado(url, undefined, 'x');
    const r = await recuperarArchivosApartados(db, { graciaMs: 0 });
    expect(r).toMatchObject({ restaurados: 1 });
    expect(existsSync(apartado)).toBe(false);
    expect(existe(url)).toBe(true);
  });

  it('recuperación: no toca lo apartado hace menos del período de gracia', async () => {
    const url = antiguo();
    unlinkSync(join(carpetaUploads(), nombreDe(url)));
    deLaVictima(url);
    const apartado = crearApartado(url, Date.now());
    const r = await recuperarArchivosApartados(db, { graciaMs: 60_000 });
    expect(r).toMatchObject({ omitidosPorJovenes: 1, restaurados: 0 });
    expect(existsSync(apartado)).toBe(true);
  });

  it('recuperación: ante un fallo de la base conserva el apartado', async () => {
    const url = antiguo();
    unlinkSync(join(carpetaUploads(), nombreDe(url)));
    deLaVictima(url);
    const apartado = crearApartado(url);
    db.$control.perderConexion = true;
    const r = await recuperarArchivosApartados(db, { graciaMs: 0 });
    db.$control.perderConexion = false;
    expect(r.errores).toBe(1);
    expect(existsSync(apartado)).toBe(true);
  });

  it('recuperación: ignora nombres que no son archivos apartados', async () => {
    writeFileSync(join(carpetaUploads(), 'otro.borrando-x'), 'x');
    writeFileSync(join(carpetaUploads(), '..borrando-1793387920625-abc123'), 'x');
    const r = await recuperarArchivosApartados(db, { graciaMs: 0 });
    expect(r.apartados).toBe(0);
  });
});

// ------------------------------------- SEG-13 · edición con una lectura atrasada
// La base simulada no tiene cerrojos: aquí solo se verifica la regla ("ya la
// tenía" se decide con lo que el registro tiene al releer). El orden real entre
// operaciones se prueba con PostgreSQL en backend/test/seg10 (SEG-13).
describe('SEG-13 · edición con una lectura atrasada', () => {
  // La primera lectura entrega lo que había y la edición queda detenida: lo
  // que cambie después, la edición no lo ha visto.
  function leerYDetener(tabla: string) {
    const real = db[tabla].findUnique;
    let soltar!: () => void;
    let avisar!: () => void;
    const compuerta = new Promise<void>((r) => (soltar = r));
    const llegada = new Promise<void>((r) => (avisar = r));
    let primera = true;
    db[tabla].findUnique = async (arg: unknown) => {
      const leido = await real(arg);
      if (!primera) return leido;
      primera = false;
      const copia = leido && structuredClone(leido);
      avisar();
      await compuerta;
      return copia;
    };
    return { llegada, soltar };
  }
  const lista = (url: string) => JSON.stringify([url]);

  interface Edicion {
    tabla: string;
    sembrar: (url: string) => void;
    conservar: (url: string) => Promise<unknown>;
    quitarReferencia: () => void;
  }
  const ediciones: [string, Edicion][] = [
    [
      'foto de perfil',
      {
        tabla: 'miembro',
        sembrar: (url) => db.miembro.sembrar({ id: ATACANTE, fotoUrl: url }),
        conservar: (url) => s.perfil.setFoto(ATACANTE, url),
        quitarReferencia: () => (db.miembro.filas[0].fotoUrl = null),
      },
    ],
    [
      'post',
      {
        tabla: 'post',
        sembrar: (url) =>
          db.post.sembrar({ autorId: ATACANTE, fotos: lista(url) }),
        conservar: (url) =>
          s.posts.actualizar(db.post.filas[0].id, ATACANTE, { fotos: [url] }),
        quitarReferencia: () => (db.post.filas[0].fotos = '[]'),
      },
    ],
    [
      'publicación del club',
      {
        tabla: 'publicacion',
        sembrar: (url) =>
          db.publicacion.sembrar({ tipo: 'noticia', fotos: lista(url) }),
        conservar: (url) =>
          s.publicaciones.actualizar(
            db.publicacion.filas[0].id,
            { fotos: [url] },
            ATACANTE,
          ),
        quitarReferencia: () => (db.publicacion.filas[0].fotos = '[]'),
      },
    ],
    [
      'ficha de emprendedor',
      {
        tabla: 'emprendedor',
        sembrar: (url) =>
          db.emprendedor.sembrar({ miembroId: ATACANTE, fotos: lista(url) }),
        conservar: (url) =>
          s.fichas.guardarFicha(ATACANTE, { fotos: [url] } as any),
        quitarReferencia: () => (db.emprendedor.filas[0].fotos = '[]'),
      },
    ],
    [
      'actividad del calendario',
      {
        tabla: 'actividadCalendario',
        sembrar: (url) =>
          db.actividadCalendario.sembrar({
            creadorId: ATACANTE,
            fotoUrl: url,
            invitados: [],
          }),
        conservar: (url) =>
          s.calendario.editarActividad(
            ATACANTE,
            db.actividadCalendario.filas[0].id,
            { fotoUrl: url },
          ),
        quitarReferencia: () =>
          (db.actividadCalendario.filas[0].fotoUrl = null),
      },
    ],
  ];

  it.each(ediciones)(
    '%s: no repone una foto que se quitó y se borró entretanto',
    async (_, e) => {
      const url = subido(ATACANTE);
      e.sembrar(url);
      const d = leerYDetener(e.tabla);
      const edicion = estado(e.conservar(url));
      await d.llegada;
      e.quitarReferencia();
      unlinkSync(join(carpeta, 'uploads', nombreDe(url)));
      d.soltar();
      expect(await edicion).toBe(400);
      const fila = db[e.tabla].filas[0];
      expect(JSON.stringify(fila)).not.toContain(nombreDe(url));
    },
  );

  it.each(ediciones)(
    '%s: conserva una foto perdida que el registro todavía tiene',
    async (_, e) => {
      const url = subido(ATACANTE);
      e.sembrar(url);
      unlinkSync(join(carpeta, 'uploads', nombreDe(url)));
      expect(await estado(e.conservar(url))).toBe('ok');
      expect(JSON.stringify(db[e.tabla].filas[0])).toContain(nombreDe(url));
    },
  );

  it.each(ediciones.filter(([nombre]) => nombre !== 'foto de perfil'))(
    '%s: responde 404 si el registro se eliminó entretanto',
    async (_, e) => {
      const url = subido(ATACANTE);
      e.sembrar(url);
      const d = leerYDetener(e.tabla);
      const edicion = estado(e.conservar(url));
      await d.llegada;
      db[e.tabla].filas.splice(0);
      d.soltar();
      expect(await edicion).toBe(404);
    },
  );
});
