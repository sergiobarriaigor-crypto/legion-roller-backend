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
