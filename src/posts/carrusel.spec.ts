import {
  MAX_ELEMENTOS_CARRUSEL,
  MAX_ETIQUETAS_CARRUSEL,
  MAX_VIDEOS_CARRUSEL,
  esUrlDeVideo,
  guardarEtiquetas,
  leerEtiquetas,
  problemaDeCarrusel,
  problemaDeEtiquetas,
} from './carrusel';

const foto = (n: number) => `https://servidor.test/uploads/foto-${n}.jpg`;
const video = (n: number) => `https://servidor.test/uploads/video-${n}.mp4`;

describe('esUrlDeVideo', () => {
  it('reconoce los videos por su extensión', () => {
    expect(esUrlDeVideo(video(1))).toBe(true);
    expect(esUrlDeVideo('https://x.test/a.MOV')).toBe(true);
    expect(esUrlDeVideo('https://x.test/a.webm?x=1')).toBe(true);
  });

  it('no confunde las fotos con videos', () => {
    expect(esUrlDeVideo(foto(1))).toBe(false);
    expect(esUrlDeVideo('https://x.test/mp4/foto.png')).toBe(false);
  });
});

describe('problemaDeCarrusel', () => {
  it('acepta fotos y videos mezclados dentro de los límites', () => {
    expect(problemaDeCarrusel([foto(1), video(1), foto(2)])).toBeNull();
  });

  it('acepta el máximo de 20 elementos con 10 videos', () => {
    const lista = [
      ...Array.from({ length: MAX_VIDEOS_CARRUSEL }, (_, i) => video(i)),
      ...Array.from(
        { length: MAX_ELEMENTOS_CARRUSEL - MAX_VIDEOS_CARRUSEL },
        (_, i) => foto(i),
      ),
    ];
    expect(lista).toHaveLength(MAX_ELEMENTOS_CARRUSEL);
    expect(problemaDeCarrusel(lista)).toBeNull();
  });

  it('rechaza menos de 2 elementos', () => {
    expect(problemaDeCarrusel([])).toMatch(/al menos 2/);
    expect(problemaDeCarrusel([foto(1)])).toMatch(/al menos 2/);
  });

  it('rechaza más de 20 elementos', () => {
    const lista = Array.from({ length: MAX_ELEMENTOS_CARRUSEL + 1 }, (_, i) =>
      foto(i),
    );
    expect(problemaDeCarrusel(lista)).toMatch(/máximo de 20/);
  });

  it('rechaza más de 10 videos', () => {
    const lista = [
      ...Array.from({ length: MAX_VIDEOS_CARRUSEL + 1 }, (_, i) => video(i)),
      foto(1),
    ];
    expect(problemaDeCarrusel(lista)).toMatch(/máximo de 10 videos/);
  });

  it('rechaza elementos repetidos', () => {
    expect(problemaDeCarrusel([foto(1), foto(1)])).toMatch(/repetidos/);
  });
});

describe('problemaDeEtiquetas', () => {
  const e = (indice: number, miembroId: number) => ({ indice, miembroId });

  it('acepta etiquetas dentro de los elementos', () => {
    expect(problemaDeEtiquetas([e(0, 5), e(0, 6), e(2, 5)], 3)).toBeNull();
    expect(problemaDeEtiquetas([], 2)).toBeNull();
  });

  it('rechaza una etiqueta en un elemento que no existe', () => {
    expect(problemaDeEtiquetas([e(3, 5)], 3)).toMatch(/no existe/);
  });

  it('rechaza etiquetar a la misma persona dos veces en una foto', () => {
    expect(problemaDeEtiquetas([e(1, 5), e(1, 5)], 3)).toMatch(/dos veces/);
  });

  it('rechaza más de 20 etiquetas', () => {
    const muchas = Array.from({ length: MAX_ETIQUETAS_CARRUSEL + 1 }, (_, i) =>
      e(0, i + 1),
    );
    expect(problemaDeEtiquetas(muchas, 3)).toMatch(/hasta 20/);
  });
});

describe('guardar y leer etiquetas', () => {
  it('guarda y recupera las etiquetas', () => {
    const json = guardarEtiquetas([
      { indice: 1, miembroId: 7, x: 0.25, y: 0.5 },
    ]);
    expect(leerEtiquetas(json)).toEqual([{ i: 1, m: 7, x: 0.25, y: 0.5 }]);
  });

  it('sin etiquetas no guarda nada', () => {
    expect(guardarEtiquetas([])).toBeNull();
    expect(leerEtiquetas(null)).toEqual([]);
  });

  it('un dato dañado se ignora', () => {
    expect(leerEtiquetas('{no es json')).toEqual([]);
    expect(leerEtiquetas('{"a":1}')).toEqual([]);
    expect(
      leerEtiquetas('[{"i":"x","m":1,"x":0,"y":0},{"i":0,"m":2,"x":1,"y":1}]'),
    ).toEqual([{ i: 0, m: 2, x: 1, y: 1 }]);
  });
});
