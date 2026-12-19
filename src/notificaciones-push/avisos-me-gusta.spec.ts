import { RegistroMeGusta, textoMeGusta } from './avisos-me-gusta';

const HORA = 60 * 60 * 1000;

describe('RegistroMeGusta', () => {
  it('avisa por cada persona distinta, sin esperar hitos', () => {
    const r = new RegistroMeGusta();
    expect(r.debeAvisar('post:1:10')).toBe(true);
    expect(r.debeAvisar('post:1:11')).toBe(true);
    expect(r.debeAvisar('post:1:12')).toBe(true);
    expect(r.debeAvisar('post:1:13')).toBe(true);
  });

  it('la misma persona en otra publicación sí avisa', () => {
    const r = new RegistroMeGusta();
    expect(r.debeAvisar('post:1:10')).toBe(true);
    expect(r.debeAvisar('post:2:10')).toBe(true);
  });

  it('quitar y volver a poner el «me gusta» no repite el aviso', () => {
    const r = new RegistroMeGusta();
    expect(r.debeAvisar('post:1:10')).toBe(true);
    expect(r.debeAvisar('post:1:10')).toBe(false);
  });

  it('pasadas 24 horas la persona vuelve a contar', () => {
    const r = new RegistroMeGusta();
    const t0 = 1_000_000;
    expect(r.debeAvisar('post:1:10', t0)).toBe(true);
    expect(r.debeAvisar('post:1:10', t0 + 23 * HORA)).toBe(false);
    expect(r.debeAvisar('post:1:10', t0 + 25 * HORA)).toBe(true);
  });

  it('no crece sin límite', () => {
    const r = new RegistroMeGusta();
    for (let i = 0; i < 6000; i++) r.debeAvisar(`post:1:${i}`, i);
    // Si el más antiguo se descartó, vuelve a contar como nuevo.
    expect(r.debeAvisar('post:1:0', 6001)).toBe(true);
  });
});

describe('textoMeGusta', () => {
  it('un nombre', () => {
    expect(textoMeGusta(['Camila Rojas'], 1, 'tu publicación')).toBe(
      'A Camila le gusta tu publicación',
    );
  });

  it('dos nombres', () => {
    expect(textoMeGusta(['Camila', 'Pedro'], 2, 'tu publicación')).toBe(
      'A Camila y Pedro les gusta tu publicación',
    );
  });

  it('los dos últimos y «otras N personas»', () => {
    expect(textoMeGusta(['Camila', 'Pedro'], 6, 'tu historia')).toBe(
      'A Camila, Pedro y otras 4 personas les gusta tu historia',
    );
  });

  it('sin nombres no se cae', () => {
    expect(textoMeGusta([], 1, 'tu historia')).toBe(
      'A Alguien le gusta tu historia',
    );
  });
});
