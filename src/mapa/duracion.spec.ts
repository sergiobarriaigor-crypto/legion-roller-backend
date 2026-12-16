import { DURACION_MAXIMA_SEG, duracionConfiable } from './duracion';

const INICIO = 1_797_000_000_000;
const puntos = [{ timestamp: INICIO }, { timestamp: INICIO + 840_000 }];

describe('duracionConfiable', () => {
  it('no toca una duración normal, aunque los puntos abarquen menos', () => {
    expect(duracionConfiable(2497, puntos)).toBe(2497);
    expect(duracionConfiable(DURACION_MAXIMA_SEG, puntos)).toBe(
      DURACION_MAXIMA_SEG,
    );
  });

  it('usa los puntos cuando llega la fecha como duración', () => {
    expect(duracionConfiable(1_797_372_813, puntos)).toBe(840);
  });

  it('deja 0 si los puntos no sirven para calcularla', () => {
    expect(duracionConfiable(1_797_372_813, [])).toBe(0);
    expect(duracionConfiable(1_797_372_813, [puntos[1], puntos[0]])).toBe(0);
    expect(
      duracionConfiable(1_797_372_813, [{ timestamp: 0 }, puntos[0]]),
    ).toBe(0);
  });
});
