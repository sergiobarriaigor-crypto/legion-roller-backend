// Lista cerrada de lo que el backend acepta y publica. La extensión y el tipo
// MIME salen SIEMPRE de esta tabla: nunca del nombre ni del tipo que declara
// quien sube el archivo.
export type Categoria = 'imagen' | 'video' | 'audio' | 'documento';

const TABLA = {
  jpg: { mime: 'image/jpeg', categoria: 'imagen' },
  png: { mime: 'image/png', categoria: 'imagen' },
  webp: { mime: 'image/webp', categoria: 'imagen' },
  gif: { mime: 'image/gif', categoria: 'imagen' },
  heic: { mime: 'image/heic', categoria: 'imagen' },
  heif: { mime: 'image/heif', categoria: 'imagen' },
  avif: { mime: 'image/avif', categoria: 'imagen' },
  mp4: { mime: 'video/mp4', categoria: 'video' },
  mov: { mime: 'video/quicktime', categoria: 'video' },
  '3gp': { mime: 'video/3gpp', categoria: 'video' },
  // Una nota de voz también es .webm: <audio> la reproduce igual con este tipo.
  webm: { mime: 'video/webm', categoria: 'video' },
  m4a: { mime: 'audio/mp4', categoria: 'audio' },
  ogg: { mime: 'audio/ogg', categoria: 'audio' },
  mp3: { mime: 'audio/mpeg', categoria: 'audio' },
  wav: { mime: 'audio/wav', categoria: 'audio' },
  aac: { mime: 'audio/aac', categoria: 'audio' },
  amr: { mime: 'audio/amr', categoria: 'audio' },
  pdf: { mime: 'application/pdf', categoria: 'documento' },
  doc: { mime: 'application/msword', categoria: 'documento' },
  xls: { mime: 'application/vnd.ms-excel', categoria: 'documento' },
  docx: {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    categoria: 'documento',
  },
  xlsx: {
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    categoria: 'documento',
  },
} as const satisfies Record<string, { mime: string; categoria: Categoria }>;

export type Extension = keyof typeof TABLA;

export const TIPOS = new Map<string, { mime: string; categoria: Categoria }>(
  Object.entries(TABLA),
);

// El mensaje de este error llega tal cual a la persona que sube el archivo.
export class ArchivoNoPermitido extends Error {}

export const MENSAJE_FORMATO =
  'Formato no permitido o archivo dañado. Solo se aceptan fotos, videos, audios, PDF, Word y Excel.';
