import {
  MAX_ELEMENTOS_CARRUSEL,
  MAX_VIDEOS_CARRUSEL,
  esUrlDeVideo,
  problemaDeCarrusel,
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
