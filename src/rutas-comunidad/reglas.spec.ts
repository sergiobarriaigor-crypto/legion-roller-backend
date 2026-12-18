import {
  MAXIMO_PUNTOS,
  Punto,
  VISIBLE_MINIMO_M,
  centro,
  cierreDenunciaTrasRetiro,
  DIAS_DENUNCIA_TRAS_RETIRO,
  distanciaM,
  largoM,
  etiquetasATexto,
  recortarExtremos,
  resumenAspectos,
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

  describe('denuncias de una ruta que su autor retiró', () => {
    it('se cierran 3 días después del retiro, ni antes ni sin avisar', () => {
      const retirada = new Date('2026-12-10T12:00:00Z');
      const cierre = cierreDenunciaTrasRetiro(retirada);
      expect(DIAS_DENUNCIA_TRAS_RETIRO).toBe(3);
      expect(cierre.toISOString()).toBe('2026-12-13T12:00:00.000Z');
      // La fecha original no se modifica.
      expect(retirada.toISOString()).toBe('2026-12-10T12:00:00.000Z');
    });
  });

  describe('evaluación ampliada', () => {
    const v = (
      pavimento: number | null,
      trafico: number | null,
      bajadas: number | null,
      etiquetas: string | null = null,
    ) => ({ pavimento, trafico, bajadas, etiquetas });

    it('sin respuestas no inventa nada', () => {
      const r = resumenAspectos([v(null, null, null), v(null, null, null)]);
      expect(r.aspectos).toEqual({
        pavimento: null,
        trafico: null,
        bajadas: null,
      });
      expect(r.etiquetas).toEqual([]);
      expect(resumenAspectos([]).aspectos.pavimento).toBeNull();
    });

    it('toma la respuesta más repetida y cuenta solo a quien contestó', () => {
      const r = resumenAspectos([
        v(3, 2, null),
        v(3, 2, 1),
        v(1, null, null),
        v(null, null, null),
      ]);
      expect(r.aspectos.pavimento).toEqual({ valor: 3, cantidad: 3 });
      expect(r.aspectos.trafico).toEqual({ valor: 2, cantidad: 2 });
      expect(r.aspectos.bajadas).toEqual({ valor: 1, cantidad: 1 });
    });

    it('si hay empate gana la respuesta más cauta (la más baja)', () => {
      const r = resumenAspectos([v(3, null, null), v(1, null, null)]);
      expect(r.aspectos.pavimento).toEqual({ valor: 1, cantidad: 2 });
    });

    it('ignora valores fuera de 1 a 3', () => {
      const r = resumenAspectos([v(0, 4, 9)]);
      expect(r.aspectos.pavimento).toBeNull();
      expect(r.aspectos.trafico).toBeNull();
      expect(r.aspectos.bajadas).toBeNull();
    });

    it('etiquetas: las más repetidas, máximo tres, sin claves inventadas', () => {
      const r = resumenAspectos([
        v(null, null, null, 'poca_luz,bajadas_largas'),
        v(null, null, null, 'poca_luz,mucha_gente,inventada'),
        v(null, null, null, 'poca_luz,con_sombra'),
        v(null, null, null, 'bajadas_largas'),
      ]);
      expect(r.etiquetas.length).toBe(3);
      expect(r.etiquetas[0]).toEqual({ clave: 'poca_luz', cantidad: 3 });
      expect(r.etiquetas[1]).toEqual({ clave: 'bajadas_largas', cantidad: 2 });
      expect(r.etiquetas.map((e) => e.clave)).not.toContain('inventada');
    });

    it('etiquetasATexto descarta repetidas e inválidas', () => {
      expect(etiquetasATexto(undefined)).toBeNull();
      expect(etiquetasATexto([])).toBeNull();
      expect(etiquetasATexto(['x', 'y'])).toBeNull();
      expect(etiquetasATexto(['poca_luz', 'poca_luz', 'x', 'con_sombra'])).toBe(
        'poca_luz,con_sombra',
      );
    });
  });
});
