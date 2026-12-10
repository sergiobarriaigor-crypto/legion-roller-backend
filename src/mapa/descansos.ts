// GPS-06 etapa C -- descansos voluntarios de un recorrido. La app solo manda
// la lista de intervalos; los totales se calculan acá, a partir de los mismos
// puntos que se guardan. Un dato de descanso mal formado se descarta: nunca
// debe hacer perder el recorrido.
export interface Descanso {
  inicio: number;
  fin: number;
  origen: 'manual' | 'automatico' | 'termino';
}

export interface ResumenDescansos {
  descansos: Descanso[];
  descansoSeg: number;
  distanciaDescansoKm: number;
}

interface Punto {
  lat: number;
  lon: number;
  timestamp: number;
}

const ORIGENES: ReadonlyArray<string> = ['manual', 'automatico', 'termino'];
const MAXIMO_DESCANSOS = 200;

function esDescanso(valor: unknown): valor is Descanso {
  if (typeof valor !== 'object' || valor === null) return false;
  const d = valor as Record<string, unknown>;
  return (
    Number.isFinite(d.inicio) &&
    Number.isFinite(d.fin) &&
    (d.fin as number) - (d.inicio as number) >= 1000 &&
    typeof d.origen === 'string' &&
    ORIGENES.includes(d.origen)
  );
}

function distanciaKm(a: Punto, b: Punto): number {
  const R = 6371;
  const rad = (g: number) => (g * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function resumirDescansos(
  entrada: unknown,
  puntos: Punto[],
  duracionSeg: number,
): ResumenDescansos | null {
  if (!Array.isArray(entrada)) return null;

  const ordenados = entrada
    .filter(esDescanso)
    .map((d) => ({ inicio: d.inicio, fin: d.fin, origen: d.origen }))
    .sort((a, b) => a.inicio - b.inicio);

  const descansos: Descanso[] = [];
  for (const d of ordenados) {
    const anterior = descansos[descansos.length - 1];
    if (anterior && d.inicio < anterior.fin) continue; // superpuesto
    descansos.push(d);
    if (descansos.length === MAXIMO_DESCANSOS) break;
  }
  if (descansos.length === 0) return null;

  const totalSeg = descansos.reduce((s, d) => s + (d.fin - d.inicio) / 1000, 0);

  // Un tramo es "de descanso" si el punto que lo cierra se registró durante
  // uno. El tramo que sigue a un descanso largo cuenta como patinaje.
  let enDescansoKm = 0;
  for (let i = 1; i < puntos.length; i++) {
    const t = puntos[i].timestamp;
    if (descansos.some((d) => t > d.inicio && t <= d.fin)) {
      enDescansoKm += distanciaKm(puntos[i - 1], puntos[i]);
    }
  }

  return {
    descansos,
    descansoSeg: Math.min(Math.round(totalSeg), Math.round(duracionSeg)),
    distanciaDescansoKm: enDescansoKm,
  };
}
