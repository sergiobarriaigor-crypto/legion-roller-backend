import {
  BadRequestException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import type { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { llevaMarca, loSubio, reclamoValido } from './firma-archivos';
import {
  leerDireccion,
  rutaDeArchivo,
  type Direccion,
} from './uploads-fs.util';

// Quién usa un archivo: el id de un miembro, o una marca para los registros que
// no son de un miembro.
export type Dueno = number | 'publicacion' | 'solicitud';

// Conexión por la que corre TODA la operación crítica: es la misma que sostiene
// el cerrojo de PostgreSQL. Los servicios guardan con ella (no con this.prisma).
export type Db = Prisma.TransactionClient;

const MENSAJE_NO_PERMITIDO = 'No se puede usar ese archivo. Vuelve a subirlo.';
const MENSAJE_OCUPADO =
  'El servidor está ocupado en este momento. Inténtalo de nuevo en unos segundos.';

const logger = new Logger('ArchivosSubidos');

// Parámetros del bloqueo (SEG-12). Se exportan para poder validarlos en pruebas.
export const parametrosDeBloqueo = {
  // lock_timeout de PostgreSQL: cuánto se espera un cerrojo ocupado.
  esperaCerrojoMs: 10_000,
  // Cerrojos (= conexiones) que un proceso puede sostener a la vez.
  maxCerrojosPorProceso: 4,
  // Duración máxima de la transacción que sostiene el cerrojo.
  transaccionMs: 30_000,
  // Cuánto se espera una conexión libre del pool para iniciar la transacción.
  esperaConexionMs: 10_000,
  // Cuánto se espera la verificación de que el cerrojo sigue vivo.
  verificacionMs: 3_000,
  // H-42: máximo en la cola del archivo y del cupo de cerrojos (en total).
  esperaTurnoMs: 15_000,
};

// Una columna guarda una dirección, un JSON de direcciones o un JSON de {url}.
function direccionesEn(valor: string): string[] | null {
  if (!/^\s*[[{]/.test(valor)) return [valor];
  try {
    const lista: unknown = JSON.parse(valor);
    if (!Array.isArray(lista)) return null;
    return lista
      .map((e: unknown) =>
        typeof e === 'string' ? e : (e as { url?: unknown } | null)?.url,
      )
      .filter((u): u is string => typeof u === 'string');
  } catch {
    return null;
  }
}

function apuntaA(valor: string | null, nombre: string): boolean {
  if (!valor) return false;
  const direcciones = direccionesEn(valor);
  // Valor ilegible que menciona el archivo: ante la duda, cuenta como uso.
  if (!direcciones) return true;
  return direcciones.some((d) => {
    const leida = leerDireccion(d);
    return (
      leida.tipo === 'archivo' &&
      leida.nombre.toLowerCase() === nombre.toLowerCase()
    );
  });
}

// Todas las columnas que guardan archivos subidos. Si se agrega una nueva al
// esquema, debe agregarse aquí.
async function usosDe(db: Db, nombre: string): Promise<Dueno[]> {
  const mencionado = { contains: nombre, mode: 'insensitive' as const };
  const [
    miembros,
    solicitudes,
    galeria,
    posts,
    historias,
    mensajes,
    fichas,
    publicaciones,
    actividades,
    videos,
    reportes,
    rutasComunidad,
  ] = await Promise.all([
    db.miembro.findMany({
      where: { fotoUrl: mencionado },
      select: { id: true, fotoUrl: true },
    }),
    // Las solicitudes ya resueltas conservan la dirección: no cuentan.
    db.solicitudRegistro.findMany({
      where: { estado: 'pendiente', fotoUrl: mencionado },
      select: { fotoUrl: true },
    }),
    db.fotoGaleria.findMany({
      where: { url: mencionado },
      select: { miembroId: true, url: true },
    }),
    db.post.findMany({
      where: { OR: [{ fotos: mencionado }, { videoUrl: mencionado }] },
      select: { autorId: true, fotos: true, videoUrl: true },
    }),
    db.historia.findMany({
      where: { OR: [{ mediaUrl: mencionado }, { fotosSticker: mencionado }] },
      select: { autorId: true, mediaUrl: true, fotosSticker: true },
    }),
    db.mensajeChat.findMany({
      where: { adjuntoUrl: mencionado },
      select: { autorId: true, adjuntoUrl: true },
    }),
    db.emprendedor.findMany({
      where: { fotos: mencionado },
      select: { miembroId: true, fotos: true },
    }),
    db.publicacion.findMany({
      where: { fotos: mencionado },
      select: { fotos: true },
    }),
    db.actividadCalendario.findMany({
      where: { fotoUrl: mencionado },
      select: { creadorId: true, fotoUrl: true },
    }),
    db.videoFlyover.findMany({
      where: { videoUrl: mencionado },
      select: { miembroId: true, videoUrl: true },
    }),
    db.reporteVia.findMany({
      where: { OR: [{ fotoUrl: mencionado }, { fotoMiniUrl: mencionado }] },
      select: { autorId: true, fotoUrl: true, fotoMiniUrl: true },
    }),
    db.rutaComunidad.findMany({
      where: { OR: [{ fotoUrl: mencionado }, { fotoMiniUrl: mencionado }] },
      select: { autorId: true, fotoUrl: true, fotoMiniUrl: true },
    }),
  ]);

  const usos: Dueno[] = [];
  const anotar = (dueno: Dueno, ...valores: (string | null)[]) => {
    if (valores.some((v) => apuntaA(v, nombre))) usos.push(dueno);
  };
  for (const m of miembros) anotar(m.id, m.fotoUrl);
  for (const s of solicitudes) anotar('solicitud', s.fotoUrl);
  for (const f of galeria) anotar(f.miembroId, f.url);
  for (const p of posts) anotar(p.autorId, p.fotos, p.videoUrl);
  for (const h of historias) anotar(h.autorId, h.mediaUrl, h.fotosSticker);
  for (const m of mensajes) anotar(m.autorId, m.adjuntoUrl);
  for (const f of fichas) anotar(f.miembroId, f.fotos);
  for (const p of publicaciones) anotar('publicacion', p.fotos);
  for (const a of actividades) anotar(a.creadorId, a.fotoUrl);
  for (const v of videos) anotar(v.miembroId, v.videoUrl);
  for (const r of reportes) anotar(r.autorId, r.fotoUrl, r.fotoMiniUrl);
  for (const r of rutasComunidad) anotar(r.autorId, r.fotoUrl, r.fotoMiniUrl);
  return usos;
}

// ───────────────────────── Turnos por archivo (SEG-12) ─────────────────────────
// Dos niveles, siempre en este orden:
//  1. Cola en memoria por archivo: ordena las peticiones de un mismo proceso.
//  2. Cerrojo de PostgreSQL (pg_advisory_xact_lock) por archivo: ordena a los
//     procesos entre sí. Lo sostiene una transacción y la operación crítica
//     (comprobar, guardar o apartar) corre por ESA MISMA conexión: si el cerrojo
//     se pierde (expiración, corte, fin del proceso), la operación se pierde con él.
const colas = new Map<string, Promise<void>>();

class Semaforo {
  private activos = 0;
  maximoVisto = 0;
  private espera: (() => void)[] = [];
  get enEspera() {
    return this.espera.length;
  }
  // Devuelve false si no hubo cupo antes del momento `limite`.
  async adquirir(limite: number): Promise<boolean> {
    if (this.activos < parametrosDeBloqueo.maxCerrojosPorProceso) {
      this.activos++;
    } else {
      const concedido = await new Promise<boolean>((resolver) => {
        const entrar = () => {
          clearTimeout(reloj);
          resolver(true);
        };
        const reloj = setTimeout(
          () => {
            // Quien desiste sale de la cola: no debe recibir el cupo después.
            this.espera.splice(this.espera.indexOf(entrar), 1);
            resolver(false);
          },
          Math.max(0, limite - Date.now()),
        );
        this.espera.push(entrar);
      });
      if (!concedido) return false;
    }
    this.maximoVisto = Math.max(this.maximoVisto, this.activos);
    return true;
  }
  liberar(): void {
    const siguiente = this.espera.shift();
    if (siguiente) siguiente();
    else this.activos--;
  }
  get enUso() {
    return this.activos;
  }
}
const semaforo = new Semaforo();

// Solo para pruebas y diagnóstico.
export const estadoDeBloqueos = {
  cerrojosEnUso: () => semaforo.enUso,
  esperandoCupo: () => semaforo.enEspera,
  archivosEnCola: () => colas.size,
  maximoSimultaneo: () => semaforo.maximoVisto,
  reiniciarMaximo: () => (semaforo.maximoVisto = 0),
};

// Clave estable de 64 bits por archivo, igual en todos los procesos.
function claveDePostgres(nombre: string): string {
  return createHash('sha256')
    .update(`seg02-archivo:${nombre.toLowerCase()}`)
    .digest()
    .readBigInt64BE(0)
    .toString();
}

class FalloDeBloqueo extends Error {
  constructor(readonly causa: unknown) {
    super('No se pudo sostener el cerrojo del archivo');
  }
}

// No es un fallo de la base: hay demasiadas operaciones delante.
class TurnoAgotado extends Error {
  override name = 'TurnoAgotado';
}

// Espera a `listo` como máximo hasta el momento `limite`.
async function antesDe(listo: Promise<void>, limite: number): Promise<boolean> {
  let reloj: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      listo.then(() => true),
      new Promise<boolean>((resolver) => {
        reloj = setTimeout(
          () => resolver(false),
          Math.max(0, limite - Date.now()),
        );
      }),
    ]);
  } finally {
    clearTimeout(reloj);
  }
}

const OCUPADO = Symbol('ocupado');

// Errores propios de la conexión, el cerrojo o la transacción (no de la tarea).
function esFalloDeInfraestructura(e: unknown): boolean {
  const x = e as {
    code?: string;
    message?: string;
    cause?: { originalCode?: string };
  };
  const codigo = x?.cause?.originalCode ?? x?.code ?? '';
  if (['P2028', '55P03', '57P01', '57P02', '57P03', '08006'].includes(codigo)) {
    return true;
  }
  return /lock timeout|terminat|connection|not queryable|expired transaction|already closed|unable to start a transaction|timed out/i.test(
    x?.message ?? '',
  );
}

async function conCerrojos<T>(
  prisma: PrismaService,
  nombres: string[],
  tarea: (db: Db) => PromiseLike<T>,
  sinEsperar: boolean,
): Promise<T | typeof OCUPADO> {
  // Siempre en el mismo orden, para que dos tareas no se esperen entre sí.
  const claves = [...new Set(nombres.map((n) => n.toLowerCase()))].sort();
  const llaves = claves
    .map(claveDePostgres)
    .sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0))
    .filter((k, i, todas) => todas.indexOf(k) === i);
  const liberar: (() => void)[] = [];
  const limite = Date.now() + parametrosDeBloqueo.esperaTurnoMs;
  try {
    for (const clave of claves) {
      const anterior = colas.get(clave) ?? Promise.resolve();
      let soltar!: () => void;
      const turno = new Promise<void>((resolver) => (soltar = resolver));
      const cola = anterior.then(() => turno);
      colas.set(clave, cola);
      // La entrada se borra sola cuando terminan los anteriores y este turno,
      // aunque este desista: quien llegue después sigue esperando su turno.
      void cola.then(() => {
        if (colas.get(clave) === cola) colas.delete(clave);
      });
      liberar.push(soltar);
      if (!(await antesDe(anterior, limite))) {
        throw new FalloDeBloqueo(new TurnoAgotado());
      }
    }
    if (!(await semaforo.adquirir(limite))) {
      throw new FalloDeBloqueo(new TurnoAgotado());
    }
    liberar.push(() => semaforo.liberar());
    let errorDeLaTarea: unknown;
    try {
      return await prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(
            `SET LOCAL lock_timeout = ${Math.floor(parametrosDeBloqueo.esperaCerrojoMs)}`,
          );
          for (const llave of llaves) {
            if (sinEsperar) {
              const [{ ok }] = await tx.$queryRaw<{ ok: boolean }[]>`
                SELECT pg_try_advisory_xact_lock(${llave}::bigint) AS ok`;
              if (!ok) return OCUPADO;
            } else {
              await tx.$executeRaw`SELECT pg_advisory_xact_lock(${llave}::bigint)`;
            }
          }
          try {
            return await tarea(tx);
          } catch (e) {
            errorDeLaTarea = e;
            throw e;
          }
        },
        {
          maxWait: parametrosDeBloqueo.esperaConexionMs,
          timeout: parametrosDeBloqueo.transaccionMs,
        },
      );
    } catch (e) {
      // Un error de la tarea (permiso, validación, dato inválido) sale tal cual.
      if (e === errorDeLaTarea && !esFalloDeInfraestructura(e)) throw e;
      throw new FalloDeBloqueo(e);
    }
  } finally {
    for (const soltar of liberar.reverse()) soltar();
  }
}

// Para publicar: si no se puede obtener el cerrojo, respuesta controlada 503.
async function conArchivosBloqueados<T>(
  prisma: PrismaService,
  nombres: string[],
  tarea: (db: Db) => PromiseLike<T>,
): Promise<T> {
  try {
    return (await conCerrojos(prisma, nombres, tarea, false)) as T;
  } catch (e) {
    if (e instanceof FalloDeBloqueo) {
      logger.warn(
        `No se pudo asegurar el archivo (${(e.causa as Error)?.name ?? 'error'}); se rechaza con 503`,
      );
      throw new ServiceUnavailableException(MENSAJE_OCUPADO);
    }
    throw e;
  }
}

// ──────────────────── Borrado reversible en tres tiempos ────────────────────
// Un archivo se elimina en tres tiempos: apartarlo (renombrar, atómico y
// reversible) → verificar que la conexión (y su cerrojo) siguen vivas →
// eliminarlo. Si el cerrojo se perdió entre medias, se restaura el nombre. Un
// archivo apartado no se puede adjuntar (no existe): nadie puede apuntarle.
const PATRON_APARTADO = /^([^.][^/\\:]*)\.borrando-(\d{13})-([0-9a-f]{6})$/;

const existeRuta = (ruta: string) =>
  fs.access(ruta).then(
    () => true,
    () => false,
  );

async function apartar(nombre: string): Promise<string | null> {
  const apartado = `${rutaDeArchivo(nombre)}.borrando-${Date.now()}-${randomBytes(3).toString('hex')}`;
  try {
    await fs.rename(rutaDeArchivo(nombre), apartado);
    return apartado;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

async function conexionViva(db: Db): Promise<boolean> {
  let reloj: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      db.$queryRaw`SELECT 1`,
      new Promise((_, rechazar) => {
        reloj = setTimeout(
          () => rechazar(new Error('sin respuesta')),
          parametrosDeBloqueo.verificacionMs,
        );
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(reloj);
  }
}

function huella(ruta: string): Promise<string> {
  return new Promise((resolver, rechazar) => {
    const hash = createHash('sha256');
    createReadStream(ruta)
      .on('data', (parte) => hash.update(parte))
      .on('end', () => resolver(hash.digest('hex')))
      .on('error', rechazar);
  });
}

export type ResultadoRestauracion =
  | 'restaurado'
  | 'duplicado-eliminado'
  | 'conservado-apartado';

// Devuelve el nombre original SIN sobrescribir nada: si ya existe un archivo con
// ese nombre, solo se descarta el apartado cuando su contenido es idéntico.
export async function restaurarSinSobrescribir(
  apartado: string,
  destino: string,
): Promise<ResultadoRestauracion> {
  try {
    await fs.link(apartado, destino); // falla si el destino existe
    await fs.unlink(apartado).catch(() => {});
    return 'restaurado';
  } catch (e) {
    const codigo = (e as NodeJS.ErrnoException).code;
    if (codigo === 'EEXIST') {
      try {
        if ((await huella(apartado)) === (await huella(destino))) {
          await fs.unlink(apartado).catch(() => {});
          return 'duplicado-eliminado';
        }
      } catch {
        /* ante la duda, se conserva */
      }
      logger.error(
        `Hay otro archivo con el nombre de ${destino}: se conserva el apartado para revisión manual`,
      );
      return 'conservado-apartado';
    }
    // Sistemas de archivos sin enlaces duros: renombrar solo si el destino no existe.
    if (codigo !== 'ENOENT' && !(await existeRuta(destino))) {
      try {
        await fs.rename(apartado, destino);
        return 'restaurado';
      } catch {
        /* se conserva */
      }
    }
    return 'conservado-apartado';
  }
}

// Único punto que borra un archivo subido. Se llama DESPUÉS de quitar del
// registro la dirección: si queda cualquier otro uso, o no se puede comprobar,
// el archivo se conserva. Nunca hace fallar la eliminación del registro.
export async function borrarArchivoSiNadieLoUsa(
  prisma: PrismaService,
  url: string | null | undefined,
): Promise<void> {
  if (!url) return;
  const direccion = leerDireccion(url);
  if (direccion.tipo !== 'archivo') return;
  const { nombre } = direccion;
  try {
    await conCerrojos(
      prisma,
      [nombre],
      async (db) => {
        if ((await usosDe(db, nombre)).length > 0) return;
        const apartado = await apartar(nombre);
        if (!apartado) return; // ya no existe
        if (!(await conexionViva(db))) {
          // El cerrojo pudo perderse mientras se apartaba: se deshace.
          const r = await restaurarSinSobrescribir(
            apartado,
            rutaDeArchivo(nombre),
          );
          logger.warn(
            `Se perdió el cerrojo de ${nombre} al borrarlo; se conserva (${r})`,
          );
          return;
        }
        await fs.unlink(apartado).catch(() => {});
      },
      false,
    );
  } catch (error) {
    const causa =
      error instanceof FalloDeBloqueo ? (error.causa as Error) : (error as Error);
    logger.warn(
      `No se pudo comprobar el uso de ${nombre}; se conserva (${causa?.name ?? 'error'})`,
    );
  }
}

// ───────────────────────── Recuperación de archivos apartados ─────────────────────────
// Un proceso que muere (o pierde la conexión y luego muere) puede dejar un archivo
// apartado. Cada instancia lo revisa periódicamente (ver RecuperacionDeArchivos en
// uploads.module.ts). Es segura entre varias instancias porque usa el MISMO cerrojo
// de PostgreSQL, sin esperar: si otra instancia está procesando ese archivo, se omite.
// Es idempotente y no sobrescribe nada.
export interface ResumenDeRecuperacion {
  apartados: number;
  restaurados: number;
  eliminados: number;
  omitidosPorOcupados: number;
  omitidosPorJovenes: number;
  conservados: number;
  errores: number;
}

export async function recuperarArchivosApartados(
  prisma: PrismaService,
  opciones: { graciaMs?: number; maximo?: number } = {},
): Promise<ResumenDeRecuperacion> {
  const graciaMs = opciones.graciaMs ?? 60_000;
  const maximo = opciones.maximo ?? 50;
  const resumen: ResumenDeRecuperacion = {
    apartados: 0,
    restaurados: 0,
    eliminados: 0,
    omitidosPorOcupados: 0,
    omitidosPorJovenes: 0,
    conservados: 0,
    errores: 0,
  };
  let nombres: string[];
  try {
    nombres = await fs.readdir(dirname(rutaDeArchivo('x')));
  } catch {
    return resumen; // sin carpeta de archivos: nada que recuperar
  }
  const candidatos = nombres
    .map((f) => ({ f, m: PATRON_APARTADO.exec(f) }))
    .filter((c): c is { f: string; m: RegExpExecArray } => c.m !== null)
    .sort((a, b) => Number(a.m[2]) - Number(b.m[2]));
  resumen.apartados = candidatos.length;
  for (const { f, m } of candidatos.slice(0, maximo)) {
    const nombre = m[1];
    if (Date.now() - Number(m[2]) < graciaMs) {
      resumen.omitidosPorJovenes++;
      continue;
    }
    if (leerDireccion(`/uploads/${nombre}`).tipo !== 'archivo') continue;
    const apartado = rutaDeArchivo(f);
    try {
      const r = await conCerrojos(
        prisma,
        [nombre],
        async (db) => {
          if (!(await existeRuta(apartado))) return 'ya-resuelto' as const;
          if ((await usosDe(db, nombre)).length > 0) {
            return restaurarSinSobrescribir(apartado, rutaDeArchivo(nombre));
          }
          // Nadie lo usa (con el cerrojo en la mano): se completa el borrado.
          await fs.unlink(apartado);
          return 'eliminado' as const;
        },
        true,
      );
      if (r === OCUPADO) resumen.omitidosPorOcupados++;
      else if (r === 'restaurado' || r === 'duplicado-eliminado') {
        resumen.restaurados++;
        logger.warn(`Archivo apartado recuperado: ${nombre} (${r})`);
      } else if (r === 'eliminado') resumen.eliminados++;
      else if (r === 'conservado-apartado') resumen.conservados++;
    } catch (e) {
      resumen.errores++;
      const causa: unknown = e instanceof FalloDeBloqueo ? e.causa : e;
      logger.warn(
        `No se pudo recuperar ${nombre}; se conserva (${(causa as Error)?.name})`,
      );
      // H-42: si falla la base, insistir archivo por archivo solo acumula
      // esperas. Se detiene y el barrido siguiente vuelve a intentarlo.
      if (e instanceof FalloDeBloqueo && !(e.causa instanceof TurnoAgotado)) {
        logger.warn('Barrido de archivos detenido por un fallo de la base');
        break;
      }
    }
  }
  return resumen;
}

const noPermitido = () => new BadRequestException(MENSAJE_NO_PERMITIDO);

const existeArchivo = (nombre: string) => existeRuta(rutaDeArchivo(nombre));

// Quién queda como dueño del registro y qué miembro lo está guardando. Solo en
// las publicaciones del club son distintos.
type Autoria =
  | { dueno: number; firmante?: never }
  | { dueno: 'publicacion'; firmante: number };

async function comprobarPermiso(
  db: Db,
  nombre: string,
  dueno: Dueno,
  firmante: number,
) {
  const usos = await usosDe(db, nombre);
  const ajeno = usos.some((uso) => uso !== dueno);
  // Un archivo con la marca de un miembro solo lo adjunta ese miembro. Los que
  // no tienen autor demostrable (anteriores a la marca, videos generados por el
  // servidor y fotos de registro) solo los vuelve a adjuntar quien ya los usa.
  const permitido =
    loSubio(nombre, firmante) ||
    (usos.length > 0 && (!llevaMarca(nombre) || loSubio(nombre, 'registro')));
  if (ajeno || !permitido || !(await existeArchivo(nombre))) {
    throw noPermitido();
  }
}

// Envuelve el guardado de un registro que adjunta archivos. `guardar` recibe la
// conexión que sostiene el cerrojo y DEBE escribir con ella.
//
// Al EDITAR (SEG-13), `actuales` relee el registro por esa misma conexión, con
// los cerrojos de todas las fotos ya tomados: solo cuenta como "ya la tenía" lo
// que el registro tiene EN ESE MOMENTO. Una lectura anterior no sirve, porque
// otra operación pudo quitar la foto y borrar el archivo entretanto.
export async function publicarConArchivos<T>(
  prisma: PrismaService,
  {
    urls,
    actuales,
    ...autoria
  }: Autoria & {
    urls: (string | null | undefined)[];
    // Lo que el registro editado todavía tiene se respeta tal cual, exista o no
    // el archivo (registros antiguos con fotos perdidas). Todo lo demás es nuevo.
    // Si el registro ya no existe, debe lanzar NotFoundException.
    actuales?: (db: Db) => PromiseLike<(string | null | undefined)[]>;
  },
  guardar: (db: Db) => PromiseLike<T>,
): Promise<T> {
  const firmante =
    autoria.dueno === 'publicacion' ? autoria.firmante : autoria.dueno;
  const propias: { url: string; direccion: Direccion }[] = [];
  for (const url of urls) {
    if (!url) continue;
    const direccion = leerDireccion(url);
    if (direccion.tipo !== 'externa') propias.push({ url, direccion });
  }
  // Sin archivos de este servidor no hay nada que proteger.
  if (propias.length === 0) return guardar(prisma);

  const malFormada = (d: Direccion) =>
    d.tipo === 'invalida' || (d.tipo === 'archivo' && !d.exacta);
  // Sin registro previo todo es nuevo: lo mal formado se rechaza sin pedir cerrojos.
  if (!actuales && propias.some((p) => malFormada(p.direccion))) {
    throw noPermitido();
  }
  const nombres = propias.flatMap((p) =>
    p.direccion.tipo === 'archivo' ? [p.direccion.nombre] : [],
  );
  return conArchivosBloqueados(prisma, nombres, async (db) => {
    const vigentes = actuales ? await actuales(db) : [];
    for (const { url, direccion } of propias) {
      if (vigentes.includes(url)) continue;
      if (direccion.tipo !== 'archivo' || !direccion.exacta) throw noPermitido();
      await comprobarPermiso(db, direccion.nombre, autoria.dueno, firmante);
    }
    return guardar(db);
  });
}

// Foto de una solicitud de registro: la envía alguien sin cuenta, así que debe
// presentar el código que recibió al subirla, y nadie más puede estar usándola.
// Se guarda la dirección sin el código.
export async function publicarFotoDeRegistro<T>(
  prisma: PrismaService,
  url: string,
  guardar: (direccionPublica: string, db: Db) => PromiseLike<T>,
): Promise<T> {
  if (leerDireccion(url).tipo === 'externa') return guardar(url, prisma);
  const partes = /^([^?#]+)\?reclamo=([0-9a-f]{32})$/.exec(url);
  if (!partes) throw noPermitido();
  const [, publica, codigo] = partes;
  const direccion = leerDireccion(publica);
  if (
    direccion.tipo !== 'archivo' ||
    !direccion.exacta ||
    // Solo una subida hecha por el registro, y con su propio código.
    !loSubio(direccion.nombre, 'registro') ||
    !reclamoValido(direccion.nombre, codigo)
  ) {
    throw noPermitido();
  }
  const { nombre } = direccion;
  return conArchivosBloqueados(prisma, [nombre], async (db) => {
    const usos = await usosDe(db, nombre);
    if (usos.length > 0 || !(await existeArchivo(nombre))) throw noPermitido();
    return guardar(publica, db);
  });
}

// Copia hecha por el propio servidor (reenviar en el chat): comparte el archivo
// del original, que debe seguir existiendo en el momento de copiar.
export async function copiarConArchivo<T>(
  prisma: PrismaService,
  url: string | null | undefined,
  sigueElOriginal: (db: Db) => PromiseLike<unknown>,
  guardar: (db: Db) => PromiseLike<T>,
): Promise<T> {
  const direccion = url ? leerDireccion(url) : null;
  if (direccion?.tipo !== 'archivo') return guardar(prisma);
  return conArchivosBloqueados(prisma, [direccion.nombre], async (db) => {
    if (!(await sigueElOriginal(db))) {
      throw new NotFoundException('Mensaje no encontrado');
    }
    return guardar(db);
  });
}
