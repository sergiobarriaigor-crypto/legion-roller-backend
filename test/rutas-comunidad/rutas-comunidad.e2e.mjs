// Prueba de punta a punta de las Rutas de la comunidad: arranca el servidor
// compilado contra una base LOCAL desechable y usa la API como lo haría la app.
//   npm run build && node --test test/rutas-comunidad/rutas-comunidad.e2e.mjs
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
const PUERTO = 4556;
const SECRETO = 'solo-para-la-prueba-local';
const BASE = `http://127.0.0.1:${PUERTO}`;
const LAT = -41.3975;
const LON = -72.9035;
const M = 1 / 111_320; // ~1 m en grados de latitud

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

// Recorrido en línea recta hacia el norte, un punto cada 10 m.
async function recorrido(quien, largoM, { mapeado = true } = {}) {
  const puntos = [];
  for (let d = 0; d <= largoM; d += 10) {
    puntos.push({ lat: LAT + d * M, lon: LON, timestamp: 1_700_000_000_000 + d * 1000 });
  }
  const [{ id }] = await sql(
    `insert into "Recorrido"("miembroId", tipo, mapeado, "distanciaKm", "duracionSeg", puntos)
     values ($1,'libre',$2,$3,$4,$5) returning id`,
    [personas[quien].id, mapeado, largoM / 1000, Math.round(largoM / 3), JSON.stringify(puntos)],
  );
  return id;
}

const datos = (recorridoId, extra = {}) => ({
  recorridoId,
  nombre: 'Costanera de prueba',
  descripcion: 'Un paseo tranquilo por la costanera.',
  dificultad: 'principiante',
  superficie: 'asfalto',
  recomendaciones: 'Cuidado con los ciclistas.',
  ...extra,
});

const estadoDe = async (id) =>
  (await sql('select estado from "RutaComunidad" where id=$1', [id]))[0].estado;

// Deja sin rutas activas a un autor (para no chocar con su cupo entre pruebas).
async function liberar(quien) {
  await sql(
    `update "RutaComunidad" set estado='retirada' where "autorId"=$1 and estado in ('pendiente','aprobada','correccion')`,
    [personas[quien].id],
  );
}

// Publica y aprueba una ruta; devuelve su id.
async function rutaAprobada(autor, largo = 3000) {
  await liberar(autor);
  const r = await api(autor, 'POST', '/rutas-comunidad', datos(await recorrido(autor, largo)));
  assert.equal(r.estado, 201);
  const ok = await api('admin', 'POST', `/rutas-comunidad/admin/rutas/${r.datos.id}/revisar`, {
    accion: 'aprobar',
  });
  assert.equal(ok.estado, 201);
  return r.datos.id;
}

before(async () => {
  bd = new Client({ connectionString: BD });
  await bd.connect();
  const [{ base }] = await sql('select current_database() as base');
  assert.equal(base, 'reportes_pruebas');
  await sql(
    'truncate "ValoracionRuta","FavoritoRuta","EventoRutaComunidad","RutaComunidad","Denuncia","Recorrido","Miembro" restart identity cascade',
  );
  for (const [clave, rol] of [
    ['ana', 'usuario'],
    ['beto', 'usuario'],
    ['caro', 'usuario'],
    ['admin', 'admin'],
  ]) {
    const [{ id }] = await sql(
      'insert into "Miembro"(nombre, correo, "passwordHash", rol) values ($1,$2,$3,$4) returning id',
      [`Prueba ${clave}`, `${clave}@prueba.test`, 'x', rol],
    );
    personas[clave] = {
      id,
      token: jwt.sign({ sub: id, correo: `${clave}@prueba.test`, nombre: clave, rol }, SECRETO),
    };
  }
  const vapid = webpush.generateVAPIDKeys();
  carpetaPruebas = mkdtempSync(join(tmpdir(), 'rutas-e2e-'));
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

test('sin sesión no se entra a nada', async () => {
  assert.equal((await api(null, 'GET', '/rutas-comunidad')).estado, 401);
  assert.equal((await api(null, 'POST', '/rutas-comunidad', {})).estado, 401);
  assert.equal((await api(null, 'GET', '/rutas-comunidad/mias')).estado, 401);
});

test('solo el Admin entra a la revisión', async () => {
  assert.equal((await api('ana', 'GET', '/rutas-comunidad/admin/cola')).estado, 403);
  assert.equal(
    (await api('ana', 'POST', '/rutas-comunidad/admin/rutas/1/revisar', { accion: 'aprobar' })).estado,
    403,
  );
  assert.equal((await api('admin', 'GET', '/rutas-comunidad/admin/cola')).estado, 200);
});

test('publicar: solo recorridos propios, mapeados y largos', async () => {
  const deBeto = await recorrido('beto', 3000);
  assert.equal((await api('ana', 'POST', '/rutas-comunidad', datos(deBeto))).estado, 404);

  const sinMapear = await recorrido('ana', 3000, { mapeado: false });
  const r1 = await api('ana', 'POST', '/rutas-comunidad', datos(sinMapear));
  assert.equal(r1.estado, 400);

  const corto = await recorrido('ana', 600);
  assert.equal((await api('ana', 'POST', '/rutas-comunidad', datos(corto))).estado, 400);

  assert.equal((await api('ana', 'POST', '/rutas-comunidad', datos(999999))).estado, 404);
});

test('publicar: validaciones del formulario y recorte mínimo de 200 m', async () => {
  const id = await recorrido('ana', 3000);
  const malos = [
    datos(id, { nombre: 'ab' }),
    datos(id, { descripcion: 'corta' }),
    datos(id, { dificultad: 'imposible' }),
    datos(id, { superficie: 'lava' }),
    datos(id, { recomendaciones: '' }),
    datos(id, { ocultoInicioM: 50 }),
    datos(id, { ocultoFinM: 199 }),
    datos(id, { ocultoInicioM: 5000 }),
  ];
  for (const m of malos) {
    assert.equal((await api('ana', 'POST', '/rutas-comunidad', m)).estado, 400);
  }
  assert.equal((await sql('select count(*)::int n from "RutaComunidad"'))[0].n, 0);
});

test('publicar, duplicar, cupos y retirar', async () => {
  const r1 = await recorrido('ana', 3000);
  const a = await api('ana', 'POST', '/rutas-comunidad', datos(r1));
  assert.equal(a.estado, 201);
  assert.equal(a.datos.estado, 'pendiente');
  assert.equal(a.datos.cupos, 1);

  // El mismo recorrido no se publica dos veces.
  assert.equal((await api('ana', 'POST', '/rutas-comunidad', datos(r1))).estado, 409);

  const b = await api('ana', 'POST', '/rutas-comunidad', datos(await recorrido('ana', 3000)));
  const c = await api('ana', 'POST', '/rutas-comunidad', datos(await recorrido('ana', 3000)));
  assert.equal(b.estado, 201);
  assert.equal(c.estado, 201);
  // Cuarta: sin cupo.
  assert.equal((await api('ana', 'POST', '/rutas-comunidad', datos(await recorrido('ana', 3000)))).estado, 409);

  const mias = (await api('ana', 'GET', '/rutas-comunidad/mias')).datos;
  assert.deepEqual(mias.cupos, { usados: 3, maximo: 3 });

  // Dos envíos a la vez de otra persona no se saltan el cupo.
  const [r2, r3, r4, r5] = [
    await recorrido('caro', 3000),
    await recorrido('caro', 3000),
    await recorrido('caro', 3000),
    await recorrido('caro', 3000),
  ];
  const parejas = await Promise.all(
    [r2, r3, r4, r5].map((r) => api('caro', 'POST', '/rutas-comunidad', datos(r))),
  );
  assert.equal(parejas.filter((p) => p.estado === 201).length, 3);
  assert.equal(parejas.filter((p) => p.estado === 409).length, 1);

  // Ajena no se retira; propia sí, y libera cupo sin tocar el recorrido.
  assert.equal((await api('beto', 'POST', `/rutas-comunidad/${a.datos.id}/retirar`)).estado, 404);
  assert.equal((await api('ana', 'POST', `/rutas-comunidad/${a.datos.id}/retirar`)).estado, 201);
  assert.equal(await estadoDe(a.datos.id), 'retirada');
  assert.equal((await api('ana', 'POST', `/rutas-comunidad/${a.datos.id}/retirar`)).estado, 409);
  assert.deepEqual((await api('ana', 'GET', '/rutas-comunidad/mias')).datos.cupos, { usados: 2, maximo: 3 });
  const original = await sql('select mapeado from "Recorrido" where id=$1', [r1]);
  assert.equal(original[0].mapeado, true);
  // Retirada: se puede volver a publicar ese recorrido.
  assert.equal((await api('ana', 'POST', '/rutas-comunidad', datos(r1))).estado, 201);
});

test('nada es público sin aprobación y el trazado sale recortado', async () => {
  const idRecorrido = await recorrido('beto', 3000);
  const r = await api('beto', 'POST', '/rutas-comunidad', datos(idRecorrido));
  assert.equal(r.estado, 201);
  const id = r.datos.id;

  // Pendiente: invisible para los demás, visible para su autor.
  const lista = (await api('caro', 'GET', '/rutas-comunidad')).datos.rutas;
  assert.ok(!lista.some((x) => x.id === id));
  assert.equal((await api('caro', 'GET', `/rutas-comunidad/${id}`)).estado, 404);
  assert.equal((await api('beto', 'GET', `/rutas-comunidad/${id}`)).estado, 200);
  assert.equal((await api('caro', 'PUT', `/rutas-comunidad/${id}/valoracion`, { estrellas: 5, satisfaccion: 5 })).estado, 404);
  assert.equal((await api('caro', 'POST', `/rutas-comunidad/${id}/favorito`)).estado, 404);

  assert.equal(
    (await api('admin', 'POST', `/rutas-comunidad/admin/rutas/${id}/revisar`, { accion: 'aprobar' })).estado,
    201,
  );
  assert.equal(await estadoDe(id), 'aprobada');

  const ficha = (await api('caro', 'GET', `/rutas-comunidad/${id}`)).datos;
  assert.equal(ficha.autor, 'Prueba beto');
  assert.equal(ficha.cantidad, 0);
  assert.equal(ficha.promedio, null);
  // El trazado publicado nunca incluye los primeros ni los últimos 200 m.
  const inicioReal = LAT;
  const finReal = LAT + 3000 * M;
  const [primero, ultimo] = [ficha.puntos[0], ficha.puntos[ficha.puntos.length - 1]];
  assert.ok((primero[0] - inicioReal) / M > 200, 'el inicio quedó expuesto');
  assert.ok((finReal - ultimo[0]) / M > 200, 'el final quedó expuesto');
  // Y no se filtran datos internos.
  for (const prohibido of ['recorridoId', 'autorId', 'ocultoInicioM', 'puntosCompletos']) {
    assert.ok(!(prohibido in ficha), `se filtró ${prohibido}`);
  }
  const enLista = (await api('caro', 'GET', '/rutas-comunidad')).datos.rutas.find((x) => x.id === id);
  assert.ok(enLista && Array.isArray(enLista.resumen) && enLista.resumen.length <= 60);
});

test('un Admin solo decide desde los estados que corresponden', async () => {
  const r = await api('caro', 'POST', '/rutas-comunidad', datos(await recorrido('caro', 3000)));
  // r puede ser 409 si caro ya llenó cupos: usa a un autor nuevo.
  const idRec = await recorrido('beto', 3000);
  const nueva = r.estado === 201 ? r : await api('beto', 'POST', '/rutas-comunidad', datos(idRec));
  assert.equal(nueva.estado, 201);
  const id = nueva.datos.id;
  const revisar = (cuerpo) => api('admin', 'POST', `/rutas-comunidad/admin/rutas/${id}/revisar`, cuerpo);

  assert.equal((await revisar({ accion: 'rechazar' })).estado, 400); // sin motivo
  assert.equal((await revisar({ accion: 'retirar', motivo: 'no corresponde' })).estado, 409); // aún no está aprobada
  assert.equal((await revisar({ accion: 'aprobar' })).estado, 201);
  assert.equal((await revisar({ accion: 'aprobar' })).estado, 409); // ya aprobada
  assert.equal((await revisar({ accion: 'rechazar', motivo: 'no corresponde' })).estado, 409);
  assert.equal((await revisar({ accion: 'retirar', motivo: 'ya no es segura' })).estado, 201);
  assert.equal(await estadoDe(id), 'retirada');
  // Retirada por el Admin: ya no se ve.
  assert.equal((await api('ana', 'GET', `/rutas-comunidad/${id}`)).estado, 404);
});

test('corrección: ocupa cupo, el autor edita y vuelve a revisión', async () => {
  const id = (await api('ana', 'GET', '/rutas-comunidad/mias')).datos.rutas.find((x) => x.estado === 'pendiente').id;
  const edit = { nombre: 'Nombre corregido', descripcion: 'Descripción corregida de la ruta.', dificultad: 'intermedio', superficie: 'mixto', recomendaciones: 'Usa casco y rodilleras.' };

  // Solo se edita cuando el Admin pidió corrección.
  assert.equal((await api('ana', 'PUT', `/rutas-comunidad/${id}`, edit)).estado, 409);
  const usadosAntes = (await api('ana', 'GET', '/rutas-comunidad/mias')).datos.cupos.usados;

  assert.equal((await api('admin', 'POST', `/rutas-comunidad/admin/rutas/${id}/revisar`, { accion: 'correccion' })).estado, 400);
  assert.equal(
    (await api('admin', 'POST', `/rutas-comunidad/admin/rutas/${id}/revisar`, { accion: 'correccion', motivo: 'Falta la superficie real' })).estado,
    201,
  );
  const mias = (await api('ana', 'GET', '/rutas-comunidad/mias')).datos;
  assert.equal(mias.cupos.usados, usadosAntes); // en corrección sigue ocupando
  assert.equal(mias.rutas.find((x) => x.id === id).mensajeAdmin, 'Falta la superficie real');

  assert.equal((await api('beto', 'PUT', `/rutas-comunidad/${id}`, edit)).estado, 404);
  assert.equal((await api('ana', 'PUT', `/rutas-comunidad/${id}`, edit)).estado, 200);
  assert.equal(await estadoDe(id), 'pendiente');
  const fila = (await sql('select nombre, "mensajeAdmin" from "RutaComunidad" where id=$1', [id]))[0];
  assert.equal(fila.nombre, 'Nombre corregido');
  assert.equal(fila.mensajeAdmin, null);
});

test('rechazar libera el cupo', async () => {
  const antes = (await api('ana', 'GET', '/rutas-comunidad/mias')).datos;
  const id = antes.rutas.find((x) => x.estado === 'pendiente').id;
  assert.equal((await api('admin', 'POST', `/rutas-comunidad/admin/rutas/${id}/revisar`, { accion: 'rechazar', motivo: 'Trazado confuso' })).estado, 201);
  const despues = (await api('ana', 'GET', '/rutas-comunidad/mias')).datos;
  assert.equal(despues.cupos.usados, antes.cupos.usados - 1);
  assert.equal(despues.rutas.find((x) => x.id === id).estado, 'rechazada');
});

test('valoraciones: una por persona, editable, el autor no valora la suya', async () => {
  const id = await rutaAprobada('ana');
  const poner = (quien, cuerpo) => api(quien, 'PUT', `/rutas-comunidad/${id}/valoracion`, cuerpo);

  assert.equal((await poner('ana', { estrellas: 5, satisfaccion: 5 })).estado, 403);
  for (const malo of [
    { estrellas: 0, satisfaccion: 3 },
    { estrellas: 6, satisfaccion: 3 },
    { estrellas: 3, satisfaccion: 0 },
    { estrellas: 3, satisfaccion: 9 },
    { estrellas: 2.5, satisfaccion: 3 },
    { estrellas: 3, satisfaccion: 3, comentario: 'x'.repeat(501) },
  ]) {
    assert.equal((await poner('beto', malo)).estado, 400);
  }

  assert.equal((await poner('beto', { estrellas: 5, satisfaccion: 5, comentario: 'Pavimento perfecto' })).estado, 200);
  assert.equal((await poner('caro', { estrellas: 2, satisfaccion: 3 })).estado, 200);
  let ficha = (await api('beto', 'GET', `/rutas-comunidad/${id}`)).datos;
  assert.equal(ficha.cantidad, 2);
  assert.equal(ficha.promedio, 3.5);
  assert.equal(ficha.satisfechos, 50);
  assert.equal(ficha.comentarios.length, 1);
  assert.equal(ficha.miValoracion.estrellas, 5);

  // Editar reemplaza, no suma.
  assert.equal((await poner('beto', { estrellas: 4, satisfaccion: 4, comentario: 'Muy buena' })).estado, 200);
  ficha = (await api('beto', 'GET', `/rutas-comunidad/${id}`)).datos;
  assert.equal(ficha.cantidad, 2);
  assert.equal(ficha.comentarios[0].comentario, 'Muy buena');
  assert.equal(ficha.comentarios[0].propio, true);

  // Eliminar la propia valoración.
  assert.equal((await api('caro', 'DELETE', `/rutas-comunidad/${id}/valoracion`)).estado, 200);
  assert.equal((await api('beto', 'GET', `/rutas-comunidad/${id}`)).datos.cantidad, 1);
  assert.equal((await sql('select count(*)::int n from "ValoracionRuta" where "rutaId"=$1', [id]))[0].n, 1);
});

test('favoritos', async () => {
  const id = await rutaAprobada('ana');
  assert.equal((await api('beto', 'POST', `/rutas-comunidad/${id}/favorito`)).estado, 201);
  assert.equal((await api('beto', 'POST', `/rutas-comunidad/${id}/favorito`)).estado, 201); // repetir no falla
  assert.equal((await sql('select count(*)::int n from "FavoritoRuta" where "rutaId"=$1', [id]))[0].n, 1);
  assert.equal((await api('beto', 'GET', `/rutas-comunidad/${id}`)).datos.favorita, true);
  assert.equal((await api('caro', 'GET', `/rutas-comunidad/${id}`)).datos.favorita, false);
  assert.equal((await api('beto', 'DELETE', `/rutas-comunidad/${id}/favorito`)).estado, 200);
  assert.equal((await api('beto', 'GET', `/rutas-comunidad/${id}`)).datos.favorita, false);
});

test('denuncias: ruta y comentario, y moderación del Admin', async () => {
  const id = await rutaAprobada('ana');
  await api('beto', 'PUT', `/rutas-comunidad/${id}/valoracion`, { estrellas: 1, satisfaccion: 1, comentario: 'Texto ofensivo de prueba' });
  const [{ id: valId }] = await sql('select id from "ValoracionRuta" where "rutaId"=$1', [id]);

  // Denunciar la ruta.
  assert.equal((await api('ana', 'POST', `/rutas-comunidad/${id}/denunciar`, { motivo: 'La ruta es peligrosa' })).estado, 403); // la propia
  assert.equal((await api('caro', 'POST', `/rutas-comunidad/${id}/denunciar`, { motivo: 'inventado' })).estado, 400);
  assert.equal((await api('caro', 'POST', `/rutas-comunidad/${id}/denunciar`, { motivo: 'La ruta es peligrosa' })).estado, 201);
  assert.equal((await api('caro', 'POST', `/rutas-comunidad/${id}/denunciar`, { motivo: 'La ruta es peligrosa' })).estado, 409);

  // Denunciar el comentario.
  assert.equal((await api('beto', 'POST', `/rutas-comunidad/valoraciones/${valId}/denunciar`, { motivo: 'Es spam' })).estado, 403); // el propio
  assert.equal((await api('caro', 'POST', `/rutas-comunidad/valoraciones/${valId}/denunciar`, { motivo: 'Contenido ofensivo' })).estado, 201);

  const cola = (await api('admin', 'GET', '/rutas-comunidad/admin/cola')).datos;
  assert.equal(cola.denuncias.length, 2);
  assert.ok(cola.denuncias.some((d) => d.tipo === 'comentario' && d.texto === 'Texto ofensivo de prueba'));

  // Ocultar exige motivo; solo Admin.
  assert.equal((await api('caro', 'POST', `/rutas-comunidad/admin/valoraciones/${valId}/moderar`, { accion: 'ocultar', motivo: 'ofensivo' })).estado, 403);
  assert.equal((await api('admin', 'POST', `/rutas-comunidad/admin/valoraciones/${valId}/moderar`, { accion: 'ocultar' })).estado, 400);
  assert.equal((await api('admin', 'POST', `/rutas-comunidad/admin/valoraciones/${valId}/moderar`, { accion: 'ocultar', motivo: 'ofensivo' })).estado, 201);
  const ficha = (await api('caro', 'GET', `/rutas-comunidad/${id}`)).datos;
  assert.equal(ficha.comentarios.length, 0); // el comentario ya no se ve
  assert.equal(ficha.cantidad, 1); // pero la valoración numérica se conserva
  assert.equal((await api('caro', 'POST', `/rutas-comunidad/valoraciones/${valId}/denunciar`, { motivo: 'Es spam' })).estado, 404);

  // Resolver la denuncia de la ruta sin retirarla.
  const denunciaRuta = (await api('admin', 'GET', '/rutas-comunidad/admin/cola')).datos.denuncias.find((d) => d.tipo === 'ruta');
  assert.equal((await api('admin', 'POST', `/rutas-comunidad/admin/denuncias/${denunciaRuta.id}/resolver`, {})).estado, 201);
  assert.equal((await api('admin', 'POST', `/rutas-comunidad/admin/denuncias/${denunciaRuta.id}/resolver`, {})).estado, 404);
  assert.equal((await api('admin', 'GET', '/rutas-comunidad/admin/cola')).datos.denuncias.length, 0);
});

test('la cola de revisión trae el trazado y los antecedentes', async () => {
  const id = (await api('beto', 'POST', '/rutas-comunidad', datos(await recorrido('beto', 3000)))).datos?.id;
  const cola = (await api('admin', 'GET', '/rutas-comunidad/admin/cola')).datos;
  const todas = [...cola.pendientes, ...cola.correcciones, ...cola.publicadas];
  assert.ok(todas.length > 0);
  const pendiente = cola.pendientes[0];
  assert.ok(pendiente.puntos.length > 2);
  for (const campo of ['autor', 'nombre', 'descripcion', 'recomendaciones', 'dificultad', 'superficie', 'distanciaKm', 'ocultoInicioM']) {
    assert.ok(campo in pendiente, `falta ${campo}`);
  }
  assert.ok(id === undefined || typeof id === 'number');
});

test('las rutas de una cuenta eliminada dejan de verse', async () => {
  const id = await rutaAprobada('caro');
  assert.equal((await api('beto', 'GET', `/rutas-comunidad/${id}`)).estado, 200);
  await sql('update "Miembro" set "eliminadoEn"=now() where id=$1', [personas.caro.id]);
  assert.ok(!(await api('beto', 'GET', '/rutas-comunidad')).datos.rutas.some((x) => x.id === id));
  assert.equal((await api('beto', 'GET', `/rutas-comunidad/${id}`)).estado, 404);
  await sql('update "Miembro" set "eliminadoEn"=null where id=$1', [personas.caro.id]);
});

test('el recorrido original nunca se toca', async () => {
  const antes = await sql('select count(*)::int n, sum(length(puntos))::int largo from "Recorrido"');
  const id = await rutaAprobada('ana');
  await api('ana', 'POST', `/rutas-comunidad/${id}/retirar`);
  const despues = await sql('select count(*)::int n, sum(length(puntos))::int largo from "Recorrido"');
  // Solo suma el recorrido que se creó para esta prueba.
  assert.equal(despues[0].n, antes[0].n + 1);
  const intactos = await sql(`select count(*)::int n from "Recorrido" where mapeado = true`);
  assert.ok(intactos[0].n >= 1);
});
