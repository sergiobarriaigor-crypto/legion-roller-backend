// Reglas de los reportes de Modo Roller, en un solo lugar.

const HORA = 60 * 60 * 1000;
const DIA = 24 * HORA;

// Vigencia desde la última confirmación válida (o desde que se creó).
export const VIGENCIA_MS = {
  bache: 90 * DIA,
  mojado: 6 * HORA,
  piedras: 7 * DIA,
  obstaculo: 48 * HORA,
  obra: 30 * DIA,
  rejilla: 365 * DIA,
  desnivel: 180 * DIA,
  excelente: 180 * DIA,
} as const;

export type TipoReporte = keyof typeof VIGENCIA_MS;
export const TIPOS = Object.keys(VIGENCIA_MS) as TipoReporte[];
export const GRAVEDADES = ['leve', 'cuidado', 'peligro'] as const;

export const ESTADOS_VISIBLES = ['sin_confirmar', 'confirmado'];
export const RADIO_DUPLICADO_M = 25;
export const MAXIMO_POR_DIA = 20;
// Se reporta hasta 500 m de donde se está; el margen cubre el error del GPS.
export const DISTANCIA_MAXIMA_M = 500;
export const MARGEN_GPS_M = 30;
export const VOTOS_PARA_ARCHIVAR = 2;

export function vigenteHasta(tipo: TipoReporte, desde: Date): Date {
  return new Date(desde.getTime() + VIGENCIA_MS[tipo]);
}

export function distanciaM(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

// Nunca se entrega la hora exacta de un reporte.
export function hace(fecha: Date, ahora = new Date()): string {
  const horas = Math.floor((ahora.getTime() - fecha.getTime()) / HORA);
  if (horas < 1) return 'hace menos de 1 hora';
  if (horas < 24) return horas === 1 ? 'hace 1 hora' : `hace ${horas} horas`;
  const dias = Math.floor(horas / 24);
  if (dias === 1) return 'ayer';
  if (dias < 30) return `hace ${dias} días`;
  const meses = Math.floor(dias / 30);
  return meses === 1 ? 'hace 1 mes' : `hace ${meses} meses`;
}
