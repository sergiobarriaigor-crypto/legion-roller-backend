import {
  EDAD_MINIMA,
  MENSAJE_EDAD_MINIMA,
  cumpleEdadMinima,
} from './edad-minima';

// La edad mínima declarada en Play es 16: el registro debe exigirla de verdad.
describe('cumpleEdadMinima', () => {
  const hoy = new Date('2026-12-19T15:00:00Z'); // 12:00 en Chile

  it('la edad mínima es 16', () => {
    expect(EDAD_MINIMA).toBe(16);
    expect(MENSAJE_EDAD_MINIMA).toContain('16 años');
  });

  it('acepta a quien tiene más de 16', () => {
    expect(cumpleEdadMinima('1990-03-15', hoy)).toBe(true);
    expect(cumpleEdadMinima('2000-01-01', hoy)).toBe(true);
  });

  it('acepta a quien cumple 16 exactamente hoy', () => {
    expect(cumpleEdadMinima('2010-12-19', hoy)).toBe(true);
  });

  it('rechaza a quien cumple 16 mañana', () => {
    expect(cumpleEdadMinima('2010-12-20', hoy)).toBe(false);
  });

  it('rechaza a menores de 16', () => {
    expect(cumpleEdadMinima('2015-06-01', hoy)).toBe(false);
    expect(cumpleEdadMinima('2026-12-01', hoy)).toBe(false);
  });

  it('rechaza fechas futuras o ilegibles', () => {
    expect(cumpleEdadMinima('2030-01-01', hoy)).toBe(false);
    expect(cumpleEdadMinima('no-es-fecha', hoy)).toBe(false);
    expect(cumpleEdadMinima('', hoy)).toBe(false);
    expect(cumpleEdadMinima('2010-13-45', hoy)).toBe(false);
  });

  it('acepta la fecha ISO completa', () => {
    expect(cumpleEdadMinima('1990-03-15T00:00:00.000Z', hoy)).toBe(true);
    expect(cumpleEdadMinima('2015-06-01T00:00:00.000Z', hoy)).toBe(false);
  });

  it('usa la fecha de Chile, no la del servidor', () => {
    // 20-dic 01:00 UTC = 19-dic 22:00 en Chile: aún es 19 de diciembre allá.
    const tarde = new Date('2026-12-20T01:00:00Z');
    expect(cumpleEdadMinima('2010-12-19', tarde)).toBe(true);
    expect(cumpleEdadMinima('2010-12-20', tarde)).toBe(false);
  });

  it('el 29 de febrero se cuenta bien', () => {
    const h = new Date('2028-02-29T15:00:00Z');
    expect(cumpleEdadMinima('2012-02-29', h)).toBe(true);
    expect(cumpleEdadMinima('2012-03-01', h)).toBe(false);
  });
});
