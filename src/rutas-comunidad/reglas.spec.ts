import {
  MAXIMO_PUNTOS,
  Punto,
  VISIBLE_MINIMO_M,
  centro,
  distanciaM,
  largoM,
  recortarExtremos,
  resumenValoraciones,
  simplificar,
} from './reglas';

const LAT = -41.4;
const LON = -72.9;
const M = 1 / 111_320; // ~1 m en grados de latitud

// Línea recta hacia el norte con un punto cada `paso` metros.
function linea(largo: number, paso = 10): Punto[] {
  const puntos: Punto[] = [];
  for (let d = 0; d <= largo; d += paso) puntos.push([LAT + d * M, LON]);
  return puntos;
}

describe('rutas-comunidad / reglas', () => {
  describe('recortarExtremos', () => {
    it('quita al menos el mínimo en cada extremo, medido sobre la ruta', () => {
      const ruta = linea(2000);
      const visible = recortarExtremos(ruta, 200, 200)!;
      expect(distanciaM(ruta[0], visible[0])).toBeGreaterThan(200);
      expect(
        distanciaM(ruta[ruta.length - 1], visible[visible.length - 1]),
      ).toBeGreaterThan(200);
    });

    it('nunca deja salir el punto de inicio ni el de término reales', () => {
      const ruta = linea(2000);
      const visible = recortarExtremos(ruta, 200, 200)!;
      expect(visible).not.toContainEqual(ruta[0]);
      expect(visible).not.toContainEqual(ruta[ruta.length - 1]);
    });

    it('respeta un recorte mayor pedido por la persona', () => {
      const ruta = linea(3000);
      const visible = recortarExtremos(ruta, 600, 300)!;
      expect(distanciaM(ruta[0], visible[0])).toBeGreaterThan(600);
      expect(
        distanciaM(ruta[ruta.length - 1], visible[visible.length - 1]),
      ).toBeGreaterThan(300);
    });

    it('rechaza una ruta que queda demasiado corta', () => {
      expect(recortarExtremos(linea(800), 200, 200)).toBeNull();
      expect(recortarExtremos(linea(400 + VISIBLE_MINIMO_M - 40), 200, 200))
        .toBeNull();
    });

    it('rechaza trazados sin puntos suficientes', () => {
      expect(recortarExtremos([], 200, 200)).toBeNull();
      expect(recortarExtremos([[LAT, LON]], 200, 200)).toBeNull();
    });

    it('no modifica el trazado original', () => {
      const ruta = linea(2000);
      const copia = JSON.stringify(ruta);
      recortarExtremos(ruta, 200, 200);
      expect(JSON.stringify(ruta)).toBe(copia);
    });
  });

  describe('simplificar', () => {
    it('deja el primero y el último y no pasa del máximo', () => {
      const larga = linea(20_000, 1);
      const s = simplificar(larga);
      expect(s.length).toBeLessThanOrEqual(MAXIMO_PUNTOS);
      expect(s.length).toBeGreaterThan(2);
    });

    it('limita a un resumen corto sin perder los extremos', () => {
      const s = simplificar(linea(5000, 10), 60);
      expect(s.length).toBeLessThanOrEqual(60);
      const original = linea(5000, 10);
      expect(distanciaM(s[0], original[0])).toBeLessThan(2);
      expect(
        distanciaM(s[s.length - 1], original[original.length - 1]),
      ).toBeLessThan(2);
    });

    it('redondea a 5 decimales (~1 m)', () => {
      const [p] = simplificar([
        [-41.4000012345, -72.9000098765],
        [-41.4010012345, -72.9000098765],
      ]);
      expect(p).toEqual([-41.4, -72.90001]);
    });
  });

  describe('largoM y centro', () => {
    it('mide la ruta', () => {
      expect(largoM(linea(1000))).toBeGreaterThan(995);
      expect(largoM(linea(1000))).toBeLessThan(1005);
    });

    it('calcula el centro del recuadro', () => {
      const c = centro([
        [-41.4, -72.9],
        [-41.2, -72.7],
      ]);
      expect(c.lat).toBeCloseTo(-41.3, 5);
      expect(c.lon).toBeCloseTo(-72.8, 5);
    });
  });

  describe('resumenValoraciones', () => {
    it('sin valoraciones no inventa cifras', () => {
      expect(resumenValoraciones([])).toEqual({
        promedio: null,
        satisfechos: null,
        cantidad: 0,
      });
    });

    it('promedia estrellas y cuenta solo satisfechos y muy satisfechos', () => {
      const r = resumenValoraciones([
        { estrellas: 5, satisfaccion: 5 },
        { estrellas: 4, satisfaccion: 4 },
        { estrellas: 2, satisfaccion: 3 },
        { estrellas: 1, satisfaccion: 1 },
      ]);
      expect(r.promedio).toBe(3);
      expect(r.satisfechos).toBe(50);
      expect(r.cantidad).toBe(4);
    });

    it('redondea el promedio a un decimal', () => {
      const r = resumenValoraciones([
        { estrellas: 5, satisfaccion: 5 },
        { estrellas: 4, satisfaccion: 5 },
        { estrellas: 4, satisfaccion: 5 },
      ]);
      expect(r.promedio).toBe(4.3);
      expect(r.satisfechos).toBe(100);
    });
  });
});
