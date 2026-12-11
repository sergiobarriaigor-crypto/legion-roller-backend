// Prueba de punta a punta de los reportes: arranca el servidor compilado contra
// una base LOCAL desechable y usa la API como lo haría la app.
//   npm run build && node --test test/reportes/reportes.e2e.mjs
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { Client } = require('pg');
const jwt = require('jsonwebtoken');
const webpush = require('web-push');

const BD = 'postgresql://postgres@127.0.0.1:55432/reportes_pruebas';
const PUERTO = 4555;
const SECRETO = 'solo-para-la-prueba-local';
const BASE = `http://127.0.0.1:${PUERTO}`;
const LAT = -41.3975;
const LON = -72.9035;
// ~1 m en grados de latitud.
const M = 1 / 111_320;

let servidor;
let carpetaPruebas;
let bd;
const personas = {};

async function sql(texto, valores) {
  return (await bd.query(texto, valores)).rows;
}

async function api(quien, metodo, ruta, cuerpo) {
  const res = await fetch(BASE + ruta, {
    method: metodo,
    headers: {
      'Content-Type': 'application/json',
      ...(quien ? { Authorization: `Bearer ${personas[quien].token}` } : {}),
    },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const texto = await res.text();
  return { estado: res.status, datos: texto ? JSON.parse(texto) : null };
}

// norte = metros hacia el norte del punto base (para separar los casos).
function reporte(tipo, norte = 0, extra = {}) {
  const lat = LAT + norte * M;
  return {
    tipo,
    gravedad: tipo === 'excelente' ? undefined : 'cuidado',
    lat,
    lon: LON,
    posLat: lat,
    posLon: LON,
    ...extra,
  };
}

const area = `s=${LAT - 0.2}&o=${LON - 0.2}&n=${LAT + 0.2}&e=${LON + 0.2}`;
const listar = async (quien, extra = '') =>
  (await api(quien, 'GET', `/reportes?${area}${extra}`)).datos;
const buscar = async (quien, id) =>
  (await listar(quien)).reportes.find((r) => r.id === id);

before(async () => {
  bd = new Client({ connectionString: BD });
  await bd.connect();
  const [{ base }] = await sql('select current_database() as base');
  assert.equal(base, 'reportes_pruebas');
  await sql(
    'truncate "Denuncia","EventoReporte","VotoReporte","ReporteVia","Miembro" restart identity cascade',
  );
  for (const [clave, rol] of [
    ['ana', 'usuario'],
    ['beto', 'usuario'],
    ['caro', 'usuario'],
    ['dani', 'usuario'],
    ['admin', 'admin'],
  ]) {
    const [{ id }] = await sql(
      'insert into "Miembro"(nombre, correo, "passwordHash", rol) values ($1,$2,$3,$4) returning id',
      [`Prueba ${clave}`, `${clave}@prueba.test`, 'x', rol],
    );
    personas[clave] = {
      id,
      token: jwt.sign(
        { sub: id, correo: `${clave}@prueba.test`, nombre: clave, rol },
        SECRETO,
      ),
    };
  }
  // Claves de notificaciones desechables: sin suscripciones no se envía nada.
  const vapid = webpush.generateVAPIDKeys();
  // Las fotos subidas en la prueba van a una carpeta temporal, no al proyecto.
  carpetaPruebas = mkdtempSync(join(tmpdir(), 'reportes-e2e-'));
  mkdirSync(join(carpetaPruebas, 'uploads'));
  servidor = spawn(process.execPath, [join(process.cwd(), 'dist/src/main.js')], {
    cwd: carpetaPruebas,
    env: {
      ...process.env,
      FIRMA_ARCHIVOS_CLAVE: 'clave-solo-para-la-prueba-local-0123456789',
      DATABASE_URL: BD,
      JWT_SECRET: SECRETO,
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      VAPID_SUBJECT: 'mailto:prueba@prueba.test',
      PORT: String(PUERTO),
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 450; i++) {
    try {
      await fetch(BASE);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error('El servidor no arrancó');
});

after(async () => {
  servidor?.kill();
  await bd?.end();
  if (carpetaPruebas) {
    await new Promise((r) => setTimeout(r, 500));
    rmSync(carpetaPruebas, { recursive: true, force: true });
  }
});

let bache;

test('sin sesión no se ve ni se crea nada', async () => {
  assert.equal((await api(null, 'GET', `/reportes?${area}`)).estado, 401);
  assert.equal(
    (await api(null, 'POST', '/reportes', reporte('bache'))).estado,
    401,
  );
});

test('hay que aceptar las normas antes del primer reporte', async () => {
  assert.equal(
    (await api('ana', 'POST', '/reportes', reporte('bache'))).estado,
    403,
  );
  assert.equal((await api('ana', 'GET', '/reportes/normas')).datos.aceptadas, false);
  for (const p of Object.keys(personas)) await api(p, 'POST', '/reportes/normas');
  assert.equal((await api('ana', 'GET', '/reportes/normas')).datos.aceptadas, true);
});

test('un reporte nuevo se ve de inmediato, sin confirmar y sin autor', async () => {
  const r = await api('ana', 'POST', '/reportes', reporte('bache'));
  assert.equal(r.estado, 201);
  assert.equal(r.datos.creado, true);
  bache = r.datos.reporte.id;
  const visto = await buscar('beto', bache);
  assert.equal(visto.confirmado, false);
  assert.equal(visto.confirmaciones, 0);
  assert.equal(visto.propio, false);
  assert.equal((await buscar('ana', bache)).propio, true);
  assert.doesNotMatch(JSON.stringify(await listar('beto')), /autor|miembro|creadoEn|Prueba/);
});

test('duplicado: mismo tipo a menos de 25 m ofrece el existente', async () => {
  const igual = await api('beto', 'POST', '/reportes', reporte('bache', 10));
  assert.equal(igual.datos.creado, false);
  assert.equal(igual.datos.reporte.id, bache);
  const otroTipo = await api('beto', 'POST', '/reportes', reporte('rejilla', 10));
  assert.equal(otroTipo.datos.creado, true);
  const lejos = await api('beto', 'POST', '/reportes', reporte('bache', 60));
  assert.equal(lejos.datos.creado, true);
});

test('dos envíos a la vez del mismo problema dejan un solo reporte', async () => {
  const [a, b] = await Promise.all([
    api('ana', 'POST', '/reportes', reporte('obra', 3000)),
    api('beto', 'POST', '/reportes', reporte('obra', 3000)),
  ]);
  assert.equal([a, b].filter((x) => x.datos.creado).length, 1);
});

test('datos no válidos se rechazan', async () => {
  const lejos = await api('ana', 'POST', '/reportes', {
    ...reporte('bache', 700),
    posLat: LAT,
  });
  assert.equal(lejos.estado, 400);
  assert.match(lejos.datos.message, /500 m/);
  assert.equal(
    (await api('ana', 'POST', '/reportes', { ...reporte('bache', 200), gravedad: undefined })).estado,
    400,
  );
  assert.equal(
    (await api('ana', 'POST', '/reportes', { ...reporte('bache', 200), tipo: 'adoquin' })).estado,
    400,
  );
  assert.equal(
    (await api('ana', 'POST', '/reportes', reporte('bache', 200, { comentario: 'x'.repeat(141) }))).estado,
    400,
  );
});

test('cada categoría tiene su vigencia', async () => {
  const horas = {
    bache: 90 * 24, mojado: 6, piedras: 7 * 24, obstaculo: 48,
    obra: 30 * 24, rejilla: 365 * 24, desnivel: 180 * 24, excelente: 180 * 24,
  };
  let norte = 5000;
  for (const [tipo, esperado] of Object.entries(horas)) {
    norte += 100;
    const r = await api('caro', 'POST', '/reportes', reporte(tipo, norte));
    assert.equal(r.datos.creado, true, tipo);
    const [fila] = await sql(
      'select extract(epoch from ("vigenteHasta" - "creadoEn"))/3600 as h, gravedad from "ReporteVia" where id=$1',
      [r.datos.reporte.id],
    );
    assert.equal(Math.round(Number(fila.h)), esperado, tipo);
    assert.equal(fila.gravedad, tipo === 'excelente' ? null : 'cuidado');
  }
});

test('confirmar: nunca el autor y una sola vez por persona', async () => {
  assert.equal((await api('ana', 'POST', `/reportes/${bache}/confirmar`)).estado, 403);
  const si = await api('beto', 'POST', `/reportes/${bache}/confirmar`);
  assert.equal(si.datos.reporte.confirmado, true);
  assert.equal(si.datos.reporte.confirmaciones, 1);
  assert.equal((await api('beto', 'POST', `/reportes/${bache}/confirmar`)).estado, 409);
  const dos = await Promise.all([
    api('caro', 'POST', `/reportes/${bache}/confirmar`),
    api('caro', 'POST', `/reportes/${bache}/confirmar`),
  ]);
  assert.deepEqual(dos.map((x) => x.estado).sort(), [201, 409]);
  assert.equal((await buscar('ana', bache)).confirmaciones, 2);
});

test('con 2 «ya no está» de personas distintas se archiva', async () => {
  const uno = await api('beto', 'POST', `/reportes/${bache}/ya-no-esta`);
  assert.equal(uno.datos.archivado, false);
  assert.equal((await api('beto', 'POST', `/reportes/${bache}/ya-no-esta`)).estado, 409);
  assert.ok(await buscar('ana', bache));
  const dos = await api('dani', 'POST', `/reportes/${bache}/ya-no-esta`);
  assert.equal(dos.datos.archivado, true);
  assert.equal(await buscar('ana', bache), undefined);
  assert.equal((await api('admin', 'POST', `/reportes/${bache}/confirmar`)).estado, 404);
});

test('un archivado se puede recuperar y no vuelve a caer con un solo voto', async () => {
  const cola = (await api('admin', 'GET', '/reportes/moderacion')).datos;
  assert.equal(cola.archivados.find((r) => r.id === bache).causaArchivo, 'resuelto');
  await api('admin', 'POST', `/reportes/moderacion/${bache}`, { accion: 'restaurar' });
  assert.equal((await buscar('ana', bache)).confirmado, true);
  const voto = await api('caro', 'POST', `/reportes/${bache}/ya-no-esta`);
  assert.equal(voto.datos.archivado, false);
});

test('el vencido desaparece, se archiva (no se borra) y se puede recuperar', async () => {
  const r = await api('dani', 'POST', '/reportes', reporte('mojado', 8000));
  const id = r.datos.reporte.id;
  await sql(`update "ReporteVia" set "vigenteHasta" = (now() at time zone 'utc') - interval '1 minute' where id=$1`, [id]);
  assert.equal(await buscar('ana', id), undefined);
  assert.equal((await api('ana', 'POST', `/reportes/${id}/confirmar`)).estado, 404);

  const { PrismaService } = require('../../dist/src/prisma/prisma.service.js');
  const { ReportesService } = require('../../dist/src/reportes/reportes.service.js');
  process.env.DATABASE_URL = BD;
  const prisma = new PrismaService();
  const archivados = await new ReportesService(prisma, {}).archivarVencidos();
  await prisma.$disconnect();
  assert.equal(archivados, 1);
  const [fila] = await sql('select estado, "causaArchivo" from "ReporteVia" where id=$1', [id]);
  assert.deepEqual(fila, { estado: 'archivado', causaArchivo: 'vencido' });

  await api('admin', 'POST', `/reportes/moderacion/${id}`, { accion: 'restaurar' });
  assert.ok(await buscar('ana', id));
});

test('el autor puede retirar el suyo; otros no', async () => {
  const r = await api('ana', 'POST', '/reportes', reporte('piedras', 9000));
  const id = r.datos.reporte.id;
  assert.equal((await api('beto', 'DELETE', `/reportes/${id}`)).estado, 403);
  assert.equal((await api('ana', 'DELETE', `/reportes/${id}`)).estado, 200);
  assert.equal(await buscar('beto', id), undefined);
});

test('«Ocultar este reporte» solo afecta a quien lo pide', async () => {
  await api('dani', 'POST', `/reportes/${bache}/ocultar`);
  assert.equal(await buscar('dani', bache), undefined);
  assert.ok(await buscar('beto', bache));
});

test('denunciar no oculta nada; modera solo el Admin y queda registro', async () => {
  const cuerpo = { motivo: 'La información es falsa' };
  assert.equal((await api('ana', 'POST', `/reportes/${bache}/denunciar`, cuerpo)).estado, 403);
  assert.equal((await api('beto', 'POST', `/reportes/${bache}/denunciar`, cuerpo)).estado, 201);
  assert.equal((await api('beto', 'POST', `/reportes/${bache}/denunciar`, cuerpo)).estado, 409);
  await api('caro', 'POST', `/reportes/${bache}/denunciar`, cuerpo);
  assert.ok(await buscar('ana', bache), 'sigue visible');

  for (const ruta of ['/reportes/moderacion', `/reportes/moderacion/${bache}/autor`, `/reportes/moderacion/${bache}/historial`]) {
    assert.equal((await api('beto', 'GET', ruta)).estado, 403, ruta);
  }
  assert.equal(
    (await api('beto', 'POST', `/reportes/moderacion/${bache}`, { accion: 'restaurar' })).estado,
    403,
  );
  const cola = (await api('admin', 'GET', '/reportes/moderacion')).datos;
  assert.equal(cola.denunciados[0].id, bache);
  assert.equal(cola.denunciados[0].denuncias.length, 2);

  assert.equal(
    (await api('admin', 'POST', `/reportes/moderacion/${bache}`, { accion: 'ocultar' })).estado,
    400,
    'ocultar exige motivo',
  );
  await api('admin', 'POST', `/reportes/moderacion/${bache}`, { accion: 'ocultar', motivo: 'Falso' });
  assert.equal(await buscar('ana', bache), undefined);
  assert.equal((await api('admin', 'GET', '/reportes/moderacion')).datos.denunciados.length, 0);

  assert.equal((await api('admin', 'GET', `/reportes/moderacion/${bache}/autor`)).datos.nombre, 'Prueba ana');
  const historial = (await api('admin', 'GET', `/reportes/moderacion/${bache}/historial`)).datos;
  const acciones = historial.map((e) => e.accion);
  for (const a of ['creado', 'confirmado', 'ya_no_esta', 'archivado', 'restaurado', 'denunciado', 'ocultado', 'autor_consultado']) {
    assert.ok(acciones.includes(a), a);
  }
  assert.doesNotMatch(JSON.stringify(historial), /Prueba|actorId/);
});

test('niveles de zoom y filtros', async () => {
  await api('dani', 'POST', '/reportes', { ...reporte('desnivel', 10000), gravedad: 'peligro' });
  const importantes = await listar('ana', '&nivel=importantes');
  assert.ok(importantes.reportes.length > 0);
  assert.ok(importantes.reportes.every((r) => r.gravedad === 'peligro' || r.tipo === 'excelente'));
  const bueno = await listar('ana', '&filtro=bueno');
  assert.ok(bueno.reportes.every((r) => r.tipo === 'excelente'));
  const cuidado = await listar('ana', '&filtro=cuidado');
  assert.ok(cuidado.reportes.every((r) => r.tipo !== 'excelente'));
  const conteos = await listar('ana', '&nivel=conteos');
  assert.equal(conteos.reportes.length, 0);
  assert.equal(
    conteos.grupos.reduce((s, g) => s + g.n, 0),
    (await listar('ana')).reportes.length,
  );
  assert.equal((await api('ana', 'GET', '/reportes?s=-50&o=-80&n=-30&e=-60')).estado, 400);
});

test('máximo 20 reportes por persona en 24 horas', async () => {
  await sql('delete from "Denuncia"');
  const [{ n }] = await sql(
    `select count(*)::int as n from "ReporteVia" where "autorId"=$1`,
    [personas.beto.id],
  );
  for (let i = n; i < 20; i++) {
    const r = await api('beto', 'POST', '/reportes', reporte('piedras', 12000 + i * 40));
    assert.equal(r.datos.creado, true);
  }
  assert.equal(
    (await api('beto', 'POST', '/reportes', reporte('piedras', 20000))).estado,
    429,
  );
});

// ---- Foto de respaldo ----

// JPEG mínimo pero estructuralmente válido; `extra` agrega bytes de relleno.
function jpeg(extra = 0) {
  const partes = [
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00]),
  ];
  for (let resto = extra; resto > 0; ) {
    const n = Math.min(resto, 60000);
    partes.push(Buffer.from([0xff, 0xfe, (n + 2) >> 8, (n + 2) & 255]), Buffer.alloc(n, 1));
    resto -= n;
  }
  partes.push(
    Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f, 0xff, 0xd9]),
  );
  return Buffer.concat(partes);
}

async function subir(quien, bytes) {
  const form = new FormData();
  form.append('archivo', new Blob([bytes], { type: 'image/jpeg' }), 'foto.jpg');
  const res = await fetch(`${BASE}/uploads`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${personas[quien].token}` },
    body: form,
  });
  const datos = await res.json().catch(() => null);
  return { estado: res.status, url: datos?.url };
}

test('con foto: se guarda, se devuelve y sin foto sigue igual', async () => {
  const mini = await subir('dani', jpeg(2000));
  const grande = await subir('dani', jpeg(9000));
  assert.equal(mini.estado, 201);
  assert.equal(grande.estado, 201);
  const r = await api(
    'dani',
    'POST',
    '/reportes',
    reporte('rejilla', 15000, { fotoMiniUrl: mini.url, fotoUrl: grande.url }),
  );
  assert.equal(r.estado, 201);
  assert.equal(r.datos.creado, true);
  assert.equal(r.datos.reporte.fotoMini, mini.url);
  assert.equal(r.datos.reporte.foto, grande.url);
  const visto = await buscar('beto', r.datos.reporte.id);
  assert.equal(visto.fotoMini, mini.url);
  const sin = await api('dani', 'POST', '/reportes', reporte('piedras', 15100));
  assert.equal(sin.datos.reporte.foto, null);
  assert.equal(sin.datos.reporte.fotoMini, null);
});

test('foto: no se puede usar la de otra persona, ni una sola, ni externa', async () => {
  const mini = await subir('dani', jpeg(2000));
  const grande = await subir('dani', jpeg(9000));
  const usar = (quien, norte, extra) =>
    api(quien, 'POST', '/reportes', reporte('mojado', norte, extra));
  // Ajena: caro intenta adjuntar lo que subió dani.
  assert.equal(
    (await usar('caro', 15200, { fotoMiniUrl: mini.url, fotoUrl: grande.url })).estado,
    400,
  );
  // Solo una de las dos.
  assert.equal((await usar('dani', 15300, { fotoUrl: grande.url })).estado, 400);
  assert.equal((await usar('dani', 15300, { fotoMiniUrl: mini.url })).estado, 400);
  // Dirección de otro servidor.
  assert.equal(
    (
      await usar('dani', 15300, {
        fotoMiniUrl: 'https://otro.test/a.jpg',
        fotoUrl: 'https://otro.test/b.jpg',
      })
    ).estado,
    400,
  );
  // La misma imagen para las dos.
  assert.equal(
    (await usar('dani', 15300, { fotoMiniUrl: mini.url, fotoUrl: mini.url })).estado,
    400,
  );
  // Nada de eso dejó reportes.
  const [{ n }] = await sql(
    `select count(*)::int as n from "ReporteVia" where tipo='mojado' and lat > $1`,
    [LAT + 15150 * M],
  );
  assert.equal(n, 0);
});

test('foto: miniatura y ampliada tienen un peso máximo', async () => {
  const pesada = await subir('dani', jpeg(200 * 1024));
  const normal = await subir('dani', jpeg(9000));
  const enorme = await subir('dani', jpeg(700 * 1024));
  const usar = (extra) => api('dani', 'POST', '/reportes', reporte('mojado', 15400, extra));
  assert.equal((await usar({ fotoMiniUrl: pesada.url, fotoUrl: normal.url })).estado, 400);
  assert.equal((await usar({ fotoMiniUrl: normal.url, fotoUrl: enorme.url })).estado, 400);
});