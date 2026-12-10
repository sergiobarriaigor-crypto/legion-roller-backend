// Archivos de prueba para las subidas. Las fotos, videos y audios se codifican
// de verdad con el ffmpeg del proyecto; los documentos se arman byte a byte.
// (Vive en test/ para no entrar en la compilación de producción.)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ffmpeg = require('ffmpeg-static') as string;

const VIDEO = ['-f', 'lavfi', '-i', 'testsrc=size=128x96:rate=10'];
const AUDIO = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100'];
const FOTO = [...VIDEO, '-frames:v', '1'];
const CORTO = ['-t', '1'];
const CON_AUDIO = [...VIDEO, ...AUDIO, ...CORTO];

const RECETAS = {
  jpg: [...FOTO, '-f', 'image2'],
  png: [...FOTO, '-f', 'image2'],
  webp: [...FOTO, '-c:v', 'libwebp'],
  gif: [...VIDEO, ...CORTO, '-f', 'gif'],
  avif: [...FOTO, '-c:v', 'libaom-av1', '-still-picture', '1', '-f', 'avif'],
  mp4: [...CON_AUDIO, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac'],
  mov: [...CON_AUDIO, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac'],
  '3gp': [...CON_AUDIO, '-s', '176x144', '-c:v', 'h263', '-c:a', 'aac'],
  webm: [...CON_AUDIO, '-c:v', 'libvpx', '-c:a', 'libopus'],
  'vp9.webm': [...CON_AUDIO, '-c:v', 'libvpx-vp9', '-c:a', 'libopus'],
  'voz.webm': [...AUDIO, ...CORTO, '-c:a', 'libopus'],
  m4a: [...AUDIO, ...CORTO, '-c:a', 'aac'],
  'opus.ogg': [...AUDIO, ...CORTO, '-c:a', 'libopus'],
  'vorbis.ogg': [...AUDIO, ...CORTO, '-c:a', 'libvorbis'],
  mp3: [...AUDIO, ...CORTO, '-c:a', 'libmp3lame'],
  wav: [...AUDIO, ...CORTO, '-c:a', 'pcm_s16le'],
  aac: [...AUDIO, ...CORTO, '-c:a', 'aac', '-f', 'adts'],
  amr: [
    ...AUDIO,
    ...CORTO,
    '-ar',
    '8000',
    '-ac',
    '1',
    '-c:a',
    'libopencore_amrnb',
  ],
  // Formatos que NO están permitidos.
  mkv: [...CON_AUDIO, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac'],
  bmp: [...FOTO, '-f', 'image2'],
};

export type Medio = keyof typeof RECETAS;

export function generarMedios(): Record<Medio, Buffer> {
  const carpeta = mkdtempSync(join(tmpdir(), 'muestras-'));
  try {
    const salida = {} as Record<Medio, Buffer>;
    for (const [nombre, receta] of Object.entries(RECETAS)) {
      const ruta = join(carpeta, `m.${nombre}`);
      execFileSync(ffmpeg, ['-v', 'error', '-y', ...receta, ruta]);
      salida[nombre as Medio] = readFileSync(ruta);
    }
    return salida;
  } finally {
    rmSync(carpeta, { recursive: true, force: true });
  }
}

function caja(tipo: string, contenido: Buffer): Buffer {
  const cabecera = Buffer.alloc(8);
  cabecera.writeUInt32BE(8 + contenido.length);
  cabecera.write(tipo, 4, 'latin1');
  return Buffer.concat([cabecera, contenido]);
}

// HEIC mínimo (ffmpeg no sabe codificarlo).
export const heic = () =>
  Buffer.concat([
    caja('ftyp', Buffer.from('heic\0\0\0\0mif1heic', 'latin1')),
    caja('meta', Buffer.alloc(32)),
    caja('mdat', Buffer.alloc(64, 7)),
  ]);

// --- ZIP / Office moderno -----------------------------------------------------

export interface Entrada {
  nombre: string;
  contenido: string | Buffer;
  /** Para fabricar archivos manipulados. */
  tamanoDeclarado?: number;
  nombreLocal?: string;
  opciones?: number;
}

export function zip(entradas: Entrada[]): Buffer {
  const locales: Buffer[] = [];
  const indice: Buffer[] = [];
  let posicion = 0;
  for (const e of entradas) {
    const crudo = Buffer.from(e.contenido);
    const comprimido = deflateRawSync(crudo);
    const nombre = Buffer.from(e.nombre);
    const nombreLocal = Buffer.from(e.nombreLocal ?? e.nombre);
    const expandido = e.tamanoDeclarado ?? crudo.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.opciones ?? 0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(crudo), 14);
    local.writeUInt32LE(comprimido.length, 18);
    local.writeUInt32LE(expandido, 22);
    local.writeUInt16LE(nombreLocal.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(e.opciones ?? 0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(crudo), 16);
    central.writeUInt32LE(comprimido.length, 20);
    central.writeUInt32LE(expandido, 24);
    central.writeUInt16LE(nombre.length, 28);
    central.writeUInt32LE(posicion, 42);

    const bloque = Buffer.concat([local, nombreLocal, comprimido]);
    locales.push(bloque);
    indice.push(central, nombre);
    posicion += bloque.length;
  }
  const central = Buffer.concat(indice);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(entradas.length, 8);
  fin.writeUInt16LE(entradas.length, 10);
  fin.writeUInt32LE(central.length, 12);
  fin.writeUInt32LE(posicion, 16);
  return Buffer.concat([...locales, central, fin]);
}

const tiposXml = (principal: string) =>
  `<?xml version="1.0"?><Types><Override PartName="/x" ContentType="application/vnd.openxmlformats-officedocument.${principal}"/></Types>`;

export const relacion = (tipo: string, destino: string) =>
  `<?xml version="1.0"?><Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${tipo}" Target="${destino}" TargetMode="External"/></Relationships>`;

export const docx = (extra: Entrada[] = [], cuerpo = '<w:document/>') =>
  zip([
    {
      nombre: '[Content_Types].xml',
      contenido: tiposXml('wordprocessingml.document.main+xml'),
    },
    { nombre: 'word/document.xml', contenido: cuerpo },
    ...extra,
  ]);

export const xlsx = (extra: Entrada[] = []) =>
  zip([
    {
      nombre: '[Content_Types].xml',
      contenido: tiposXml('spreadsheetml.sheet.main+xml'),
    },
    { nombre: 'xl/workbook.xml', contenido: '<workbook/>' },
    ...extra,
  ]);

// --- Office antiguo (contenedor OLE2) ----------------------------------------

// Cabecera + un sector de índice (FAT) + los sectores del directorio.
// `raiz` son los elementos de primer nivel; `internos`, los anidados.
export function ole(raiz: string[], internos: string[] = []): Buffer {
  const SIN = 0xffffffff;
  const nombres = ['Root Entry', ...raiz, ...internos];
  const sectoresDir = Math.max(1, Math.ceil(nombres.length / 4));
  const archivo = Buffer.alloc(512 * (2 + sectoresDir));
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(archivo);
  archivo.writeUInt16LE(9, 30);
  archivo.writeUInt32LE(1, 44); // un sector FAT
  archivo.writeUInt32LE(1, 48); // el directorio empieza en el sector 1
  archivo.writeUInt32LE(0xfffffffe, 68);
  archivo.fill(0xff, 76, 512);
  archivo.writeUInt32LE(0, 76);

  archivo.fill(0xff, 512, 1024);
  archivo.writeUInt32LE(0xfffffffd, 512);
  for (let s = 1; s <= sectoresDir; s++) {
    archivo.writeUInt32LE(s < sectoresDir ? s + 1 : 0xfffffffe, 512 + 4 * s);
  }

  nombres.forEach((nombre, i) => {
    const base = 1024 + 128 * i;
    archivo.write(nombre, base, 'utf16le');
    archivo.writeUInt16LE((nombre.length + 1) * 2, base + 64);
    archivo[base + 66] = i === 0 ? 5 : 2;
    const hermano = i > 0 && i < raiz.length ? i + 1 : SIN;
    archivo.writeUInt32LE(SIN, base + 68);
    archivo.writeUInt32LE(hermano, base + 72);
    archivo.writeUInt32LE(i === 0 && raiz.length ? 1 : SIN, base + 76);
  });
  return archivo;
}

// --- PDF ------------------------------------------------------------------------

export function pdf(objetos = '', flujoDeObjetos?: string): Buffer {
  const partes = [
    Buffer.from(
      `%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n${objetos}\n`,
      'latin1',
    ),
  ];
  if (flujoDeObjetos) {
    const comprimido = deflateSync(flujoDeObjetos);
    partes.push(
      Buffer.from(
        `4 0 obj\n<< /Type /ObjStm /Filter /FlateDecode /Length ${comprimido.length} >>\nstream\n`,
      ),
      comprimido,
      Buffer.from('\nendstream\nendobj\n'),
    );
  }
  partes.push(Buffer.from('trailer\n<< /Root 1 0 R >>\nstartxref\n9\n%%EOF\n'));
  return Buffer.concat(partes);
}
