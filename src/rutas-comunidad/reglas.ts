// Reglas de las Rutas de la comunidad (Modo Roller), en un solo lugar y sin base
// de datos, para poder probarlas solas.

export const DIFICULTADES = ['principiante', 'intermedio', 'avanzado'] as const;
export const SUPERFICIES = [
  'asfalto',
  'concreto',
  'adoquin',
  'mixto',
  'otra',
] as const;
export type Dificultad = (typeof DIFICULTADES)[number];

// Cupo por persona: cuentan las pendientes, las aprobadas y las que esperan
// una corrección. Las rechazadas y las retiradas no ocupan cupo.
export const MAXIMO_RUTAS = 3;
export const ESTADOS_CON_CUPO = ['pendiente', 'aprobada', 'correccion'];
export const ESTADOS_RETIRABLES = ['pendiente', 'aprobada', 'correccion'];

// Se recorta SIEMPRE el inicio y el final: normalmente son la casa de quien
// publica. La persona puede ocultar más, nunca menos.
export const OCULTO_MINIMO_M = 200;
export const OCULTO_MAXIMO_M = 1000;
// Lo que queda visible tras el recorte debe ser una ruta de verdad.
export const VISIBLE_MINIMO_M = 500;
export const MAXIMO_PUNTOS = 800;
export const MAXIMO_PUNTOS_RESUMEN = 60;
const SEPARACION_MINIMA_M = 12;

export const MOTIVOS_DENUNCIA_RUTA = [
  'El trazado es incorrecto',
  'La ruta es peligrosa',
  'Muestra datos de otra persona',
  'Contenido ofensivo',
  'Foto inapropiada',
] as const;
export const MOTIVOS_DENUNCIA_COMENTARIO = [
  'Contenido ofensivo',
  'Es falso o engañoso',
  'Es spam',
] as const;

export type Punto = readonly [number, number]; // [lat, lon]

export function distanciaM(a: Punto, b: Punto): number {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLon = (b[1] - a[1]) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

export function largoM(puntos: readonly Punto[]): number {
  let total = 0;
  for (let i = 1; i < puntos.length; i++) {
    total += distanciaM(puntos[i - 1], puntos[i]);
  }
  return total;
}

// Quita los primeros `inicioM` y los últimos `finM` metros del trazado, medidos
// sobre la propia ruta. Devuelve null si lo que queda es demasiado corto.
export function recortarExtremos(
  puntos: readonly Punto[],
  inicioM: number,
  finM: number,
): Punto[] | null {
  if (puntos.length < 2) return null;
  const acumulada: number[] = [0];
  for (let i = 1; i < puntos.length; i++) {
    acumulada.push(acumulada[i - 1] + distanciaM(puntos[i - 1], puntos[i]));
  }
  const total = acumulada[acumulada.length - 1];
  if (total - inicioM - finM < VISIBLE_MINIMO_M) return null;
  // Solo se conservan puntos reales ya dentro de la zona visible: el primero y
  // el último quedan siempre a más de `inicioM` / `finM` del extremo.
  const visibles = puntos.filter(
    (_, i) => acumulada[i] > inicioM && acumulada[i] < total - finM,
  );
  return visibles.length >= 2 ? visibles : null;
}

// Redondea a ~1 m y deja un punto cada pocos metros; si aún son demasiados,
// toma uno de cada n sin perder el primero y el último.
export function simplificar(
  puntos: readonly Punto[],
  maximo = MAXIMO_PUNTOS,
): Punto[] {
  const redondeados: Punto[] = puntos.map((p) => [
    Math.round(p[0] * 1e5) / 1e5,
    Math.round(p[1] * 1e5) / 1e5,
  ]);
  const espaciados: Punto[] = [];
  for (const p of redondeados) {
    const ultimo = espaciados[espaciados.length - 1];
    if (!ultimo || distanciaM(ultimo, p) >= SEPARACION_MINIMA_M) {
      espaciados.push(p);
    }
  }
  const final = redondeados[redondeados.length - 1];
  if (espaciados[espaciados.length - 1] !== final) espaciados.push(final);
  if (espaciados.length <= maximo) return espaciados;
  const paso = (espaciados.length - 1) / (maximo - 1);
  const salida: Punto[] = [];
  for (let i = 0; i < maximo; i++) salida.push(espaciados[Math.round(i * paso)]);
  return salida;
}

export function centro(puntos: readonly Punto[]): { lat: number; lon: number } {
  let s = 90;
  let n = -90;
  let o = 180;
  let e = -180;
  for (const [lat, lon] of puntos) {
    s = Math.min(s, lat);
    n = Math.max(n, lat);
    o = Math.min(o, lon);
    e = Math.max(e, lon);
  }
  return { lat: (s + n) / 2, lon: (o + e) / 2 };
}

export interface Valoracion {
  estrellas: number;
  satisfaccion: number;
}

// Promedio de estrellas (1 decimal) y % de valoraciones "satisfecho" o "muy
// satisfecho" (4 o 5). Sin valoraciones no hay cifras.
export function resumenValoraciones(valoraciones: readonly Valoracion[]) {
  const n = valoraciones.length;
  if (n === 0) return { promedio: null, satisfechos: null, cantidad: 0 };
  const estrellas = valoraciones.reduce((a, v) => a + v.estrellas, 0) / n;
  const contentos = valoraciones.filter((v) => v.satisfaccion >= 4).length;
  return {
    promedio: Math.round(estrellas * 10) / 10,
    satisfechos: Math.round((contentos / n) * 100),
    cantidad: n,
  };
}
