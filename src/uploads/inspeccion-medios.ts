import type { Categoria, Extension } from './tipos-permitidos';

// Fotos, videos y audios: además de la firma inicial se recorre la estructura
// interna (bloques, tramas o cajas) para descartar archivos truncados,
// inventados o que solo tienen los primeros bytes correctos.
export interface Detectado {
  extension: Extension;
  categoria: Categoria;
}

const como = (extension: Extension, categoria: Categoria): Detectado => ({
  extension,
  categoria,
});

const ascii = (d: Buffer, desde: number, largo: number) =>
  d.toString('latin1', desde, desde + largo);

function jpegValido(d: Buffer): boolean {
  let i = 2;
  let hayDimensiones = false;
  let sobrantes = 0;
  while (i + 4 <= d.length) {
    if (d[i] !== 0xff) {
      // Algunas cámaras dejan unos pocos bytes sueltos entre bloques.
      if (++sobrantes > 64) return false;
      i++;
      continue;
    }
    const marca = d[i + 1];
    if (marca === 0xff) {
      i++;
      continue;
    }
    if (marca === 0x01 || (marca >= 0xd0 && marca <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marca === 0xd8 || marca === 0xd9) return false;
    const largo = d.readUInt16BE(i + 2);
    if (largo < 2 || i + 2 + largo > d.length) return false;
    const esDimensiones =
      marca >= 0xc0 &&
      marca <= 0xcf &&
      marca !== 0xc4 &&
      marca !== 0xc8 &&
      marca !== 0xcc;
    if (esDimensiones) {
      if (largo < 7 || d.readUInt16BE(i + 7) === 0) return false;
      hayDimensiones = true;
    }
    if (marca === 0xda) {
      const finDeImagen = Buffer.from([0xff, 0xd9]);
      return hayDimensiones && d.indexOf(finDeImagen, i + 2 + largo) !== -1;
    }
    i += 2 + largo;
  }
  return false;
}

function pngValido(d: Buffer): boolean {
  let i = 8;
  let primero = true;
  let hayDatos = false;
  while (i + 12 <= d.length) {
    const largo = d.readUInt32BE(i);
    const tipo = ascii(d, i + 4, 4);
    if (i + 12 + largo > d.length) return false;
    if (primero) {
      if (tipo !== 'IHDR' || largo !== 13) return false;
      if (!d.readUInt32BE(i + 8) || !d.readUInt32BE(i + 12)) return false;
      primero = false;
    } else if (tipo === 'IDAT') {
      hayDatos = true;
    } else if (tipo === 'IEND') {
      return hayDatos;
    }
    i += 12 + largo;
  }
  return false;
}

function gifValido(d: Buffer): boolean {
  if (d.length < 14 || !d.readUInt16LE(6) || !d.readUInt16LE(8)) return false;
  let i = 13;
  if (d[10] & 0x80) i += 3 * (2 << (d[10] & 7));
  let imagenes = 0;
  const saltarSubBloques = () => {
    while (i < d.length) {
      const largo = d[i++];
      if (largo === 0) return true;
      i += largo;
    }
    return false;
  };
  while (i < d.length) {
    const bloque = d[i++];
    if (bloque === 0x3b) return imagenes > 0;
    if (bloque === 0x21) {
      i++;
      if (!saltarSubBloques()) return false;
    } else if (bloque === 0x2c) {
      if (i + 9 > d.length) return false;
      const opciones = d[i + 8];
      i += 9;
      if (opciones & 0x80) i += 3 * (2 << (opciones & 7));
      i++;
      if (!saltarSubBloques()) return false;
      imagenes++;
    } else {
      return false;
    }
  }
  return false;
}

function webpValido(d: Buffer): boolean {
  const fin = 8 + d.readUInt32LE(4);
  if (fin > d.length) return false;
  let i = 12;
  let hayImagen = false;
  while (i + 8 <= fin) {
    const tipo = ascii(d, i, 4);
    const largo = d.readUInt32LE(i + 4);
    if (i + 8 + largo > fin) return false;
    if (tipo === 'VP8 ' && largo > 10) {
      hayImagen = d.readUIntBE(i + 11, 3) === 0x9d012a;
    } else if (tipo === 'VP8L' && largo > 5) {
      hayImagen = d[i + 8] === 0x2f;
    } else if (tipo === 'ANMF') {
      hayImagen = true;
    }
    i += 8 + largo + (largo & 1);
  }
  return hayImagen;
}

function wavValido(d: Buffer): boolean {
  let i = 12;
  let hayFormato = false;
  while (i + 8 <= d.length) {
    const tipo = ascii(d, i, 4);
    const largo = d.readUInt32LE(i + 4);
    if (tipo === 'data') return hayFormato;
    if (i + 8 + largo > d.length) return false;
    if (tipo === 'fmt ' && largo >= 14) hayFormato = true;
    i += 8 + largo + (largo & 1);
  }
  return false;
}

// --- MP4, MOV, 3GP, M4A, HEIC, AVIF (formato de "cajas") ---------------------

interface Caja {
  tipo: string;
  desde: number;
  hasta: number;
}

function cajas(d: Buffer, desde: number, hasta: number): Caja[] | null {
  const lista: Caja[] = [];
  let i = desde;
  while (i + 8 <= hasta) {
    let largo = d.readUInt32BE(i);
    const tipo = ascii(d, i + 4, 4);
    let cabecera = 8;
    if (largo === 1) {
      if (i + 16 > hasta) return null;
      largo = Number(d.readBigUInt64BE(i + 8));
      cabecera = 16;
    } else if (largo === 0) {
      largo = hasta - i;
    }
    if (largo < cabecera || i + largo > hasta) return null;
    lista.push({ tipo, desde: i + cabecera, hasta: i + largo });
    i += largo;
  }
  return d.subarray(i, hasta).every((b) => b === 0) ? lista : null;
}

const hija = (d: Buffer, padre: Caja | undefined, tipo: string) =>
  padre && cajas(d, padre.desde, padre.hasta)?.find((c) => c.tipo === tipo);

function detectarCajas(d: Buffer): Detectado | null {
  const raiz = cajas(d, 0, d.length);
  const ftyp = raiz?.[0];
  if (!raiz || !ftyp || ftyp.tipo !== 'ftyp') return null;
  if (ftyp.hasta - ftyp.desde < 8) return null;

  const principal = ascii(d, ftyp.desde, 4);
  const marcas = [principal];
  for (let i = ftyp.desde + 8; i + 4 <= ftyp.hasta; i += 4) {
    marcas.push(ascii(d, i, 4));
  }
  const tiene = (tipo: string) => raiz.some((c) => c.tipo === tipo);

  const generica = principal === 'mif1' || principal === 'msf1';
  const heic = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'];
  let imagen: Extension | null = null;
  if (principal === 'avif' || principal === 'avis') imagen = 'avif';
  else if (generica && marcas.includes('avif')) imagen = 'avif';
  else if (heic.includes(principal)) imagen = 'heic';
  else if (generica) {
    imagen = marcas.some((m) => heic.includes(m)) ? 'heic' : 'heif';
  }
  if (imagen) {
    return tiene('meta') || tiene('moov') ? como(imagen, 'imagen') : null;
  }

  const moov = raiz.find((c) => c.tipo === 'moov');
  if (!moov || !tiene('mdat')) return null;
  const pistas = new Set<string>();
  for (const trak of cajas(d, moov.desde, moov.hasta) ?? []) {
    if (trak.tipo !== 'trak') continue;
    const hdlr = hija(d, hija(d, trak, 'mdia'), 'hdlr');
    if (hdlr) pistas.add(ascii(d, hdlr.desde + 8, 4));
  }
  if (pistas.has('vide')) {
    if (principal === 'qt  ') return como('mov', 'video');
    if (principal.startsWith('3g')) return como('3gp', 'video');
    return como('mp4', 'video');
  }
  return pistas.has('soun') ? como('m4a', 'audio') : null;
}

// --- WebM (EBML) --------------------------------------------------------------

function numeroEbml(d: Buffer, i: number, conMarca: boolean) {
  const primero = d[i];
  if (!primero) return null;
  const largo = Math.clz32(primero) - 23;
  if (largo > 8 || i + largo > d.length) return null;
  const mascara = 0xff >> largo;
  let valor = conMarca ? primero : primero & mascara;
  let desconocido = !conMarca && (primero & mascara) === mascara;
  for (let k = 1; k < largo; k++) {
    valor = valor * 256 + d[i + k];
    if (d[i + k] !== 0xff) desconocido = false;
  }
  return { valor, largo, desconocido };
}

function elemento(d: Buffer, i: number) {
  const id = numeroEbml(d, i, true);
  const tam = id && numeroEbml(d, i + id.largo, false);
  if (!id || !tam) return null;
  const desde = i + id.largo + tam.largo;
  const hasta = tam.desconocido ? d.length : desde + tam.valor;
  return { id: id.valor, desde, hasta, desconocido: tam.desconocido };
}

function hijos(d: Buffer, desde: number, hasta: number) {
  const lista: NonNullable<ReturnType<typeof elemento>>[] = [];
  for (let i = desde; i < hasta;) {
    const e = elemento(d, i);
    if (!e || e.hasta > hasta) break;
    lista.push(e);
    i = e.hasta;
  }
  return lista;
}

function detectarWebm(d: Buffer): Detectado | null {
  const cabecera = elemento(d, 0);
  if (!cabecera || cabecera.hasta > d.length) return null;
  const docType = hijos(d, cabecera.desde, cabecera.hasta).find(
    (e) => e.id === 0x4282,
  );
  if (!docType) return null;
  const nombre = d.toString('latin1', docType.desde, docType.hasta);
  if (nombre.replace(/\0+$/, '') !== 'webm') return null;

  const segmento = elemento(d, cabecera.hasta);
  if (!segmento || segmento.id !== 0x18538067) return null;
  const finSegmento = Math.min(segmento.hasta, d.length);
  for (let i = segmento.desde; i < finSegmento;) {
    const e = elemento(d, i);
    if (!e) return null;
    if (e.id === 0x1654ae6b) {
      if (e.hasta > d.length) return null;
      const clases = new Set<number>();
      for (const pista of hijos(d, e.desde, e.hasta)) {
        if (pista.id !== 0xae) continue;
        for (const campo of hijos(d, pista.desde, pista.hasta)) {
          if (campo.id === 0x83) clases.add(d[campo.desde]);
        }
      }
      const cluster = Buffer.from([0x1f, 0x43, 0xb6, 0x75]);
      if (d.indexOf(cluster, e.hasta) === -1) return null;
      if (clases.has(1)) return como('webm', 'video');
      return clases.has(2) ? como('webm', 'audio') : null;
    }
    // Las pistas siempre van antes del primer bloque de datos.
    if (e.id === 0x1f43b675 || e.desconocido) return null;
    i = e.hasta;
  }
  return null;
}

// --- Audio por tramas ----------------------------------------------------------

function oggValido(d: Buffer): boolean {
  if (d.length < 28 || d[4] !== 0) return false;
  const segmentos = d[26];
  const inicio = 27 + segmentos;
  let largo = inicio;
  for (let i = 27; i < inicio; i++) largo += d[i] ?? 0;
  const codec = ascii(d, inicio, 8);
  const conocido = codec === 'OpusHead' || codec.startsWith('\x01vorbis');
  return conocido && ascii(d, largo, 4) === 'OggS';
}

function tramasSeguidas(
  d: Buffer,
  desde: number,
  largoTrama: (i: number) => number | null,
): boolean {
  let i = desde;
  for (let n = 0; n < 3; n++) {
    const largo = largoTrama(i);
    if (largo === null || i + largo > d.length) return false;
    i += largo;
  }
  return true;
}

const tramaAac = (d: Buffer) => (i: number) => {
  if (i + 7 > d.length) return null;
  if (d[i] !== 0xff || (d[i + 1] & 0xf6) !== 0xf0) return null;
  const largo = ((d[i + 3] & 3) << 11) | (d[i + 4] << 3) | (d[i + 5] >> 5);
  return largo >= 7 ? largo : null;
};

const KBPS_V1 = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
];
const KBPS_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const HZ: Record<number, number[]> = {
  3: [44100, 48000, 32000],
  2: [22050, 24000, 16000],
  0: [11025, 12000, 8000],
};

const tramaMp3 = (d: Buffer) => (i: number) => {
  if (i + 4 > d.length) return null;
  if (d[i] !== 0xff || (d[i + 1] & 0xe0) !== 0xe0) return null;
  const version = (d[i + 1] >> 3) & 3;
  const capa = (d[i + 1] >> 1) & 3;
  const tasa = d[i + 2] >> 4;
  const frecuencia = (d[i + 2] >> 2) & 3;
  if (version === 1 || capa !== 1) return null;
  if (tasa === 0 || tasa === 15 || frecuencia === 3) return null;
  const kbps = (version === 3 ? KBPS_V1 : KBPS_V2)[tasa];
  const base = version === 3 ? 144 : 72;
  const relleno = (d[i + 2] >> 1) & 1;
  return Math.floor((base * kbps * 1000) / HZ[version][frecuencia]) + relleno;
};

function mp3Valido(d: Buffer): boolean {
  let i = 0;
  if (ascii(d, 0, 3) === 'ID3') {
    // Etiqueta con título/portada: se salta usando su tamaño declarado.
    const tam = (d[6] << 21) | (d[7] << 14) | (d[8] << 7) | d[9];
    i = 10 + tam + (d[5] & 0x10 ? 10 : 0);
    const tope = i + 4096;
    while (i < tope && d[i] === 0) i++;
  }
  return tramasSeguidas(d, i, tramaMp3(d));
}

function amrValido(d: Buffer): boolean {
  const anchaBanda = ascii(d, 0, 9) === '#!AMR-WB\n';
  const inicio = anchaBanda ? 9 : 6;
  if (!anchaBanda && ascii(d, 0, 6) !== '#!AMR\n') return false;
  const largos = anchaBanda
    ? [18, 24, 33, 37, 41, 47, 51, 59, 61, 6, 0, 0, 0, 0, 1, 1]
    : [13, 14, 16, 18, 20, 21, 27, 32, 6, 0, 0, 0, 0, 0, 0, 1];
  return tramasSeguidas(d, inicio, (i) => {
    const toc = d[i];
    if (toc === undefined || toc & 0x83) return null;
    return largos[(toc >> 3) & 0x0f] || null;
  });
}

// --- Código escondido ------------------------------------------------------------

// Archivos "políglotas": una foto válida que además contiene una página. Solo
// marcadores largos, para que no aparezcan por azar en datos comprimidos.
const MARCADORES_CODIGO = [
  '<script',
  '<!doctype html',
  '<html>',
  '<html ',
  '<iframe',
  '<?php',
  '<svg xmlns',
];

export function contieneCodigo(d: Buffer): boolean {
  for (let i = d.indexOf(0x3c); i !== -1; i = d.indexOf(0x3c, i + 1)) {
    const trozo = ascii(d, i, 14).toLowerCase();
    if (MARCADORES_CODIGO.some((m) => trozo.startsWith(m))) return true;
  }
  return false;
}

export function detectarMedio(d: Buffer): Detectado | null {
  if (d.length < 12) return null;
  if (d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff) {
    return jpegValido(d) ? como('jpg', 'imagen') : null;
  }
  if (ascii(d, 0, 8) === '\x89PNG\r\n\x1a\n') {
    return pngValido(d) ? como('png', 'imagen') : null;
  }
  if (ascii(d, 0, 6) === 'GIF87a' || ascii(d, 0, 6) === 'GIF89a') {
    return gifValido(d) ? como('gif', 'imagen') : null;
  }
  if (ascii(d, 0, 4) === 'RIFF') {
    if (ascii(d, 8, 4) === 'WEBP') {
      return webpValido(d) ? como('webp', 'imagen') : null;
    }
    if (ascii(d, 8, 4) === 'WAVE') {
      return wavValido(d) ? como('wav', 'audio') : null;
    }
    return null;
  }
  if (ascii(d, 4, 4) === 'ftyp') return detectarCajas(d);
  if (d.readUInt32BE(0) === 0x1a45dfa3) return detectarWebm(d);
  if (ascii(d, 0, 4) === 'OggS') {
    return oggValido(d) ? como('ogg', 'audio') : null;
  }
  if (ascii(d, 0, 5) === '#!AMR') {
    return amrValido(d) ? como('amr', 'audio') : null;
  }
  if (tramaAac(d)(0) !== null) {
    return tramasSeguidas(d, 0, tramaAac(d)) ? como('aac', 'audio') : null;
  }
  return mp3Valido(d) ? como('mp3', 'audio') : null;
}
