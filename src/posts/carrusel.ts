// Reglas del carrusel: una publicación aparte con varias fotos y videos mezclados,
// guardados en orden dentro de `fotos` (el tipo de cada elemento se reconoce por
// la extensión que el servidor le puso al archivo).
export const MIN_ELEMENTOS_CARRUSEL = 2;
export const MAX_ELEMENTOS_CARRUSEL = 20;
export const MAX_VIDEOS_CARRUSEL = 10;
// Cada persona puede tener un solo carrusel dentro de los días de vigencia.
export const MAX_CARRUSELES_ACTIVOS = 1;

const EXTENSION_DE_VIDEO = /\.(mp4|mov|webm|3gp|m4v)$/i;

export function esUrlDeVideo(url: string): boolean {
  return EXTENSION_DE_VIDEO.test(url.split(/[?#]/)[0]);
}

// Devuelve el motivo por el que la lista no sirve como carrusel, o null si sirve.
export function problemaDeCarrusel(urls: string[]): string | null {
  if (urls.length < MIN_ELEMENTOS_CARRUSEL) {
    return `Un carrusel necesita al menos ${MIN_ELEMENTOS_CARRUSEL} fotos o videos.`;
  }
  if (urls.length > MAX_ELEMENTOS_CARRUSEL) {
    return `Un carrusel admite un máximo de ${MAX_ELEMENTOS_CARRUSEL} fotos y videos.`;
  }
  if (new Set(urls).size !== urls.length) {
    return 'Hay fotos o videos repetidos en el carrusel.';
  }
  if (urls.filter(esUrlDeVideo).length > MAX_VIDEOS_CARRUSEL) {
    return `Un carrusel admite un máximo de ${MAX_VIDEOS_CARRUSEL} videos.`;
  }
  return null;
}

// Etiquetas: personas marcadas en una foto o video (por posición en el carrusel).
export const MAX_ETIQUETAS_CARRUSEL = 20;

export interface EtiquetaGuardada {
  i: number; // posición del elemento en el carrusel
  m: number; // id del miembro etiquetado
  x: number; // 0 a 1, desde la izquierda
  y: number; // 0 a 1, desde arriba
}

// Devuelve el motivo por el que las etiquetas no sirven, o null si sirven.
export function problemaDeEtiquetas(
  etiquetas: { indice: number; miembroId: number }[],
  cantidadElementos: number,
): string | null {
  if (etiquetas.length > MAX_ETIQUETAS_CARRUSEL) {
    return `Un carrusel admite hasta ${MAX_ETIQUETAS_CARRUSEL} etiquetas.`;
  }
  const vistas = new Set<string>();
  for (const e of etiquetas) {
    if (e.indice >= cantidadElementos) {
      return 'Hay una etiqueta en una foto o video que no existe.';
    }
    const clave = `${e.indice}:${e.miembroId}`;
    if (vistas.has(clave)) {
      return 'Una persona no puede etiquetarse dos veces en la misma foto.';
    }
    vistas.add(clave);
  }
  return null;
}

// Lee las etiquetas guardadas; un dato dañado se ignora, no rompe la lista.
export function leerEtiquetas(json: string | null): EtiquetaGuardada[] {
  if (!json) return [];
  try {
    const lista = JSON.parse(json) as unknown;
    if (!Array.isArray(lista)) return [];
    return (lista as Partial<EtiquetaGuardada>[]).filter(
      (e): e is EtiquetaGuardada =>
        !!e &&
        Number.isInteger(e.i) &&
        Number.isInteger(e.m) &&
        typeof e.x === 'number' &&
        typeof e.y === 'number',
    );
  } catch {
    return [];
  }
}
export function guardarEtiquetas(
  etiquetas: { indice: number; miembroId: number; x: number; y: number }[],
): string | null {
  if (etiquetas.length === 0) return null;
  return JSON.stringify(
    etiquetas.map((e) => ({ i: e.indice, m: e.miembroId, x: e.x, y: e.y })),
  );
}
