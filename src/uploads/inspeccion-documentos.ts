import { promisify } from 'node:util';
import { inflate, inflateRaw } from 'node:zlib';
import { ArchivoNoPermitido, MENSAJE_FORMATO } from './tipos-permitidos';
import type { Detectado } from './inspeccion-medios';

// PDF, Word y Excel. Se rechaza lo que puede ejecutar algo al abrirse en el
// teléfono o computador de quien lo recibe (macros, scripts, objetos
// incrustados) y los comprimidos que se expanden sin control. No reemplaza a
// un antivirus.
const descomprimir = promisify(inflate);
const descomprimirCrudo = promisify(inflateRaw);

const MB = 1024 * 1024;
const dañado = () => new ArchivoNoPermitido(MENSAJE_FORMATO);
const contenidoActivo = () =>
  new ArchivoNoPermitido(
    'El documento contiene macros, scripts u objetos incrustados y no se puede enviar. Guárdalo como PDF simple e intenta de nuevo.',
  );

// --- PDF ------------------------------------------------------------------------

const NOMBRES_PDF_ACTIVOS =
  /\/(JavaScript|JS|Launch|RichMedia|EmbeddedFiles?)(?![A-Za-z0-9])/;

// En un PDF los nombres se pueden escribir como /J#61vaScript.
const sinEscapes = (texto: string) =>
  texto.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );

export async function inspeccionarPdf(d: Buffer): Promise<Detectado> {
  const texto = d.toString('latin1');
  if (!/^%PDF-\d\.\d/.test(texto)) throw dañado();
  if (!texto.slice(-2048).includes('%%EOF') || !texto.includes('startxref')) {
    throw dañado();
  }

  // Se revisan los diccionarios, no el contenido binario de los flujos (ahí
  // las coincidencias serían casuales). Los flujos de objetos sí se abren.
  const inicioDeFlujo = />>\s*stream(\r\n|\n|\r)/g;
  let visible = '';
  let corte = 0;
  let abiertos = 0;
  for (let m = inicioDeFlujo.exec(texto); m; m = inicioDeFlujo.exec(texto)) {
    const desde = inicioDeFlujo.lastIndex;
    const hasta = texto.indexOf('endstream', desde);
    if (hasta === -1) throw dañado();
    const diccionario = sinEscapes(
      texto.slice(Math.max(corte, m.index - 2000), m.index + 2),
    );
    if (/\/ObjStm(?![A-Za-z0-9])/.test(diccionario)) {
      let contenido = d.subarray(desde, hasta);
      if (diccionario.includes('FlateDecode')) {
        try {
          contenido = await descomprimir(contenido, {
            maxOutputLength: 8 * MB,
          });
        } catch (error) {
          if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') {
            throw dañado();
          }
          // PDF con contraseña: el flujo está cifrado y no se puede leer.
          contenido = Buffer.alloc(0);
        }
      }
      abiertos += contenido.length;
      if (abiertos > 32 * MB) throw dañado();
      if (NOMBRES_PDF_ACTIVOS.test(sinEscapes(contenido.toString('latin1')))) {
        throw contenidoActivo();
      }
    }
    visible += texto.slice(corte, desde);
    corte = hasta;
    inicioDeFlujo.lastIndex = hasta + 'endstream'.length;
  }
  visible += texto.slice(corte);
  if (NOMBRES_PDF_ACTIVOS.test(sinEscapes(visible))) throw contenidoActivo();
  return { extension: 'pdf', categoria: 'documento' };
}

// --- Word y Excel antiguos (.doc / .xls, contenedor OLE2) ----------------------

interface EntradaOle {
  nombre: string;
  clase: number;
  izquierda: number;
  derecha: number;
  hija: number;
}

const FIN_OLE = 0xfffffffa;

function entradasOle(d: Buffer): EntradaOle[] {
  if (d.length < 1536) throw dañado();
  const potencia = d.readUInt16LE(30);
  if (potencia !== 9 && potencia !== 12) throw dañado();
  const tam = 1 << potencia;
  const maximo = Math.ceil(d.length / tam);
  const posicion = (sector: number) => {
    const i = (sector + 1) * tam;
    if (i + tam > d.length) throw dañado();
    return i;
  };

  // Índice de sectores (FAT): los primeros 109 van en la cabecera.
  const fat: number[] = [];
  for (let k = 0; k < 109; k++) fat.push(d.readUInt32LE(76 + 4 * k));
  let extra = d.readUInt32LE(68);
  for (let n = 0; extra < FIN_OLE; n++) {
    if (n > maximo) throw dañado();
    const i = posicion(extra);
    for (let k = 0; k < tam / 4 - 1; k++) fat.push(d.readUInt32LE(i + 4 * k));
    extra = d.readUInt32LE(i + tam - 4);
  }
  const siguiente = (sector: number) => {
    const enFat = fat[Math.floor(sector / (tam / 4))];
    if (enFat === undefined || enFat >= FIN_OLE) throw dañado();
    return d.readUInt32LE(posicion(enFat) + (sector % (tam / 4)) * 4);
  };

  const entradas: EntradaOle[] = [];
  let sector = d.readUInt32LE(48);
  for (let n = 0; sector < FIN_OLE; n++) {
    if (n > maximo) throw dañado();
    const inicio = posicion(sector);
    for (let i = inicio; i < inicio + tam; i += 128) {
      const largo = d.readUInt16LE(i + 64);
      entradas.push({
        nombre:
          largo >= 2 && largo <= 64
            ? d.toString('utf16le', i, i + largo - 2)
            : '',
        clase: d[i + 66],
        izquierda: d.readUInt32LE(i + 68),
        derecha: d.readUInt32LE(i + 72),
        hija: d.readUInt32LE(i + 76),
      });
    }
    sector = siguiente(sector);
  }
  return entradas;
}

// Solo los elementos del primer nivel: un Excel incrustado dentro de un Word
// no convierte el Word en Excel.
function nombresPrimerNivel(entradas: EntradaOle[]): Set<string> {
  const nombres = new Set<string>();
  const pendientes = [entradas[0]?.hija];
  const vistos = new Set<number>();
  while (pendientes.length) {
    const id = pendientes.pop()!;
    const entrada = entradas[id];
    if (!entrada || vistos.has(id)) continue;
    vistos.add(id);
    nombres.add(entrada.nombre);
    pendientes.push(entrada.izquierda, entrada.derecha);
  }
  return nombres;
}

export function inspeccionarOle(d: Buffer): Detectado {
  const entradas = entradasOle(d);
  const todas = entradas.filter((e) => e.clase !== 0).map((e) => e.nombre);
  if (todas.includes('EncryptedPackage')) {
    throw new ArchivoNoPermitido(
      'El documento está protegido con contraseña. Envíalo sin contraseña.',
    );
  }
  const activo = (nombre: string) =>
    /^(Macros|VBA|_VBA_PROJECT_CUR|_VBA_PROJECT)$/i.test(nombre) ||
    nombre.endsWith('Ole10Native');
  if (todas.some(activo)) throw contenidoActivo();

  const raiz = nombresPrimerNivel(entradas);
  if (raiz.has('WordDocument')) {
    return { extension: 'doc', categoria: 'documento' };
  }
  if (raiz.has('Workbook') || raiz.has('Book')) {
    return { extension: 'xls', categoria: 'documento' };
  }
  // Otros contenedores OLE2, como instaladores .msi o correos .msg.
  throw dañado();
}

// --- Word y Excel modernos (.docx / .xlsx, comprimidos ZIP) ---------------------

const MAX_ENTRADAS = 2000;
const MAX_EXPANDIDO = 100 * MB;

interface EntradaZip {
  nombre: string;
  metodo: number;
  comprimido: number;
  expandido: number;
  datos: number;
}

function entradasZip(d: Buffer): EntradaZip[] {
  const fin = d.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (fin < 0 || fin + 22 > d.length) throw dañado();
  if (fin + 22 + d.readUInt16LE(fin + 20) !== d.length) throw dañado();
  if (d.readUInt16LE(fin + 4) || d.readUInt16LE(fin + 6)) throw dañado();
  const total = d.readUInt16LE(fin + 10);
  const tamIndice = d.readUInt32LE(fin + 12);
  const inicioIndice = d.readUInt32LE(fin + 16);
  if (!total || total > MAX_ENTRADAS) throw dañado();
  if (inicioIndice + tamIndice !== fin) throw dañado();

  const entradas: EntradaZip[] = [];
  const tramos: [number, number][] = [];
  const nombres = new Set<string>();
  let expandidoTotal = 0;
  let i = inicioIndice;
  for (let n = 0; n < total; n++) {
    if (i + 46 > fin || d.readUInt32LE(i) !== 0x02014b50) throw dañado();
    const opciones = d.readUInt16LE(i + 8);
    const metodo = d.readUInt16LE(i + 10);
    const comprimido = d.readUInt32LE(i + 20);
    const expandido = d.readUInt32LE(i + 24);
    const largoNombre = d.readUInt16LE(i + 28);
    const local = d.readUInt32LE(i + 42);
    const nombre = d.toString('utf8', i + 46, i + 46 + largoNombre);
    i += 46 + largoNombre + d.readUInt16LE(i + 30) + d.readUInt16LE(i + 32);

    if (opciones & 1) throw dañado(); // cifrado
    if (metodo !== 0 && metodo !== 8) throw dañado();
    if (
      nombre.startsWith('/') ||
      nombre.includes('\\') ||
      nombre.split('/').includes('..') ||
      nombres.has(nombre.toLowerCase())
    ) {
      throw dañado();
    }
    nombres.add(nombre.toLowerCase());
    expandidoTotal += expandido;
    if (expandidoTotal > MAX_EXPANDIDO) throw dañado();
    if (expandido > 5 * MB && expandido > comprimido * 200) throw dañado();

    // La cabecera local debe decir lo mismo que el índice: si no, distintos
    // programas verían contenidos distintos.
    if (local + 30 > inicioIndice || d.readUInt32LE(local) !== 0x04034b50) {
      throw dañado();
    }
    const nombreLocal = d.toString(
      'utf8',
      local + 30,
      local + 30 + d.readUInt16LE(local + 26),
    );
    if (nombreLocal !== nombre || d.readUInt16LE(local + 8) !== metodo) {
      throw dañado();
    }
    const datos =
      local + 30 + d.readUInt16LE(local + 26) + d.readUInt16LE(local + 28);
    if (datos + comprimido > inicioIndice) throw dañado();
    tramos.push([local, datos + comprimido]);
    entradas.push({ nombre, metodo, comprimido, expandido, datos });
  }
  // Sin tramos superpuestos (así se fabrican las "bombas" de descompresión).
  tramos.sort((a, b) => a[0] - b[0]);
  if (tramos.some((t, k) => k > 0 && t[0] < tramos[k - 1][1])) throw dañado();
  return entradas;
}

// Descomprime de verdad: el tamaño declarado en el índice puede mentir.
async function extraer(d: Buffer, e: EntradaZip): Promise<Buffer> {
  const bytes = d.subarray(e.datos, e.datos + e.comprimido);
  let contenido = bytes;
  if (e.metodo === 8) {
    try {
      contenido = await descomprimirCrudo(bytes, {
        maxOutputLength: Math.max(e.expandido, 1),
      });
    } catch {
      throw dañado();
    }
  }
  if (contenido.length !== e.expandido) throw dañado();
  return contenido;
}

function comoTexto(contenido: Buffer): string {
  const utf16 = contenido[0] === 0xff && contenido[1] === 0xfe;
  return contenido
    .toString(utf16 ? 'utf16le' : 'utf8')
    .replace(/&#(x?)([0-9a-f]+);/gi, (_, hex: string, n: string) =>
      String.fromCharCode(parseInt(n, hex ? 16 : 10)),
    );
}

const ENTRADAS_PROHIBIDAS =
  /(vbaProject\.bin|vbaData\.xml|(^|\/)activeX\/|(^|\/)macrosheets\/|embeddings\/oleObject|\.(exe|dll|scr|com|bat|cmd|ps1|vbs|js|jse|jar|apk|msi|hta|lnk|sh|html?|xhtml|mht)$)/i;

function relacionPeligrosa(xml: string): boolean {
  const relaciones = xml.match(/<(\w+:)?Relationship\b[^>]*>/g) ?? [];
  return relaciones.some((r) => {
    const atributo = (nombre: string) =>
      new RegExp(`\\b${nombre}\\s*=\\s*(["'])(.*?)\\1`).exec(r)?.[2] ?? '';
    if (atributo('TargetMode') !== 'External') return false;
    const tipo = atributo('Type');
    if (/\/(oleObject|frame|subDocument|aFChunk)$/i.test(tipo)) return true;
    // Una plantilla en el disco del autor es normal; una remota, no.
    return (
      /\/attachedTemplate$/i.test(tipo) &&
      /^\s*(https?:|ftp:|\\\\|\/\/|file:\/\/(?!\/)|file:\/\/\/\\\\)/i.test(
        atributo('Target'),
      )
    );
  });
}

export async function inspeccionarOoxml(d: Buffer): Promise<Detectado> {
  const entradas = entradasZip(d);
  if (entradas.some((e) => ENTRADAS_PROHIBIDAS.test(e.nombre))) {
    throw contenidoActivo();
  }
  const nombres = new Set(entradas.map((e) => e.nombre));
  const word = nombres.has('word/document.xml');
  const excel = nombres.has('xl/workbook.xml');
  if (word === excel || !nombres.has('[Content_Types].xml')) throw dañado();

  let tipos = '';
  for (const entrada of entradas) {
    const contenido = await extraer(d, entrada);
    const { nombre } = entrada;
    if (nombre === '[Content_Types].xml') {
      tipos = comoTexto(contenido);
    } else if (nombre.endsWith('.rels')) {
      if (relacionPeligrosa(comoTexto(contenido))) throw contenidoActivo();
    } else if (nombre.startsWith('word/') && nombre.endsWith('.xml')) {
      if (comoTexto(contenido).includes('DDEAUTO')) throw contenidoActivo();
    } else if (nombre.startsWith('xl/externalLinks/')) {
      if (comoTexto(contenido).includes('ddeLink')) throw contenidoActivo();
    }
  }
  if (/macroEnabled|vbaProject/i.test(tipos)) throw contenidoActivo();
  const principal = word
    ? 'wordprocessingml.document.main+xml'
    : 'spreadsheetml.sheet.main+xml';
  if (!tipos.includes(principal)) throw dañado();
  return { extension: word ? 'docx' : 'xlsx', categoria: 'documento' };
}
