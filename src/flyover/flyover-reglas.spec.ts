import {
  diasDeVigencia,
  filtroVencidos,
  haVencido,
  haceDias,
  INICIO_REGLA_7_DIAS,
} from './flyover-reglas';

const dia = (iso: string) => new Date(`${iso}T12:00:00.000Z`);

describe('reglas de conservación de videos 3D', () => {
  it('un video nuevo vive 7 días', () => {
    const creado = dia('2026-12-20');
    expect(diasDeVigencia(creado)).toBe(7);
    expect(haVencido(creado, dia('2026-12-26'))).toBe(false); // 6 días
    expect(haVencido(creado, dia('2026-12-27'))).toBe(true); // 7 días
  });

  it('un video generado antes de la regla conserva sus 15 días', () => {
    const creado = dia('2026-12-12');
    expect(creado.getTime()).toBeLessThan(INICIO_REGLA_7_DIAS.getTime());
    expect(diasDeVigencia(creado)).toBe(15);
    expect(haVencido(creado, dia('2026-12-18'))).toBe(false); // 6 días: ya pasó los 7, sigue vivo
    expect(haVencido(creado, dia('2026-12-26'))).toBe(false); // 14 días
    expect(haVencido(creado, dia('2026-12-27'))).toBe(true); // 15 días
  });

  it('el filtro de la base coincide con haVencido para cualquier fecha', () => {
    const ahora = dia('2026-12-30');
    const f = filtroVencidos(ahora);
    const cumple = (creado: Date) =>
      f.OR.some((c) => {
        const r = c.createdAt as { gte?: Date; lt?: Date; lte?: Date };
        return (
          (r.gte === undefined || creado >= r.gte) &&
          (r.lt === undefined || creado < r.lt) &&
          (r.lte === undefined || creado <= r.lte)
        );
      });
    for (let d = 0; d < 40; d++) {
      const creado = haceDias(ahora, d);
      expect({ d, vence: cumple(creado) }).toEqual({
        d,
        vence: haVencido(creado, ahora),
      });
    }
  });
});
