import { ValidationPipe } from '@nestjs/common';
import { RecorridoDto } from './dto/recorrido.dto';
import { resumirDescansos } from './descansos';

const T0 = 1_800_000_000_000;
const s = (seg: number) => T0 + seg * 1000;
// 0,001 grados de latitud son unos 111 m.
const punto = (seg: number, pasos: number) => ({
  lat: -41.47 + pasos * 0.001,
  lon: -72.94,
  timestamp: s(seg),
});
const puntos = [
  punto(0, 0),
  punto(60, 1),
  punto(120, 2), // durante el descanso 100-400: caminando
  punto(200, 3), // ídem
  punto(460, 4),
];

describe('resumirDescansos (GPS-06)', () => {
  it('suma el tiempo y la distancia de los descansos', () => {
    const r = resumirDescansos(
      [{ inicio: s(100), fin: s(400), origen: 'manual' }],
      puntos,
      600,
    )!;
    expect(r.descansoSeg).toBe(300);
    expect(r.distanciaDescansoKm).toBeCloseTo(0.222, 2);
    expect(r.descansos).toHaveLength(1);
  });

  it('varios descansos se suman y quedan ordenados', () => {
    const r = resumirDescansos(
      [
        { inicio: s(420), fin: s(450), origen: 'termino' },
        { inicio: s(100), fin: s(160), origen: 'automatico' },
      ],
      puntos,
      600,
    )!;
    expect(r.descansoSeg).toBe(90);
    expect(r.descansos.map((d) => d.origen)).toEqual(['automatico', 'termino']);
  });

  it('sin descansos no hay resumen (no es "0 descansos")', () => {
    expect(resumirDescansos(undefined, puntos, 600)).toBeNull();
    expect(resumirDescansos([], puntos, 600)).toBeNull();
  });

  it('descarta datos mal formados sin fallar', () => {
    const basura = [
      null,
      7,
      'x',
      {},
      { inicio: s(10), fin: s(5), origen: 'manual' },
      { inicio: s(10), fin: s(10), origen: 'manual' },
      { inicio: 'a', fin: s(20), origen: 'manual' },
      { inicio: s(30), fin: s(40), origen: 'otro' },
      { inicio: s(30), fin: Infinity, origen: 'manual' },
    ];
    expect(resumirDescansos(basura, puntos, 600)).toBeNull();
    expect(resumirDescansos('texto', puntos, 600)).toBeNull();
  });

  it('ignora superpuestos y nunca supera la duración del recorrido', () => {
    const r = resumirDescansos(
      [
        { inicio: s(0), fin: s(5000), origen: 'manual' },
        { inicio: s(10), fin: s(90), origen: 'manual' },
      ],
      puntos,
      600,
    )!;
    expect(r.descansos).toHaveLength(1);
    expect(r.descansoSeg).toBe(600);
  });

  it('el servidor acepta descansos y también un recorrido de una app anterior', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    const base = {
      tipo: 'libre',
      distanciaKm: 1,
      duracionSeg: 600,
      mapeado: true,
      puntos,
    };
    const meta = { type: 'body' as const, metatype: RecorridoDto };
    const sin = (await pipe.transform(base, meta)) as RecorridoDto;
    expect(sin.descansos).toBeUndefined();
    const con = (await pipe.transform(
      {
        ...base,
        descansos: [{ inicio: s(100), fin: s(400), origen: 'manual' }],
      },
      meta,
    )) as RecorridoDto;
    expect(con.descansos).toEqual([
      { inicio: s(100), fin: s(400), origen: 'manual' },
    ]);
    await expect(
      pipe.transform({ ...base, descansos: 'texto' }, meta),
    ).rejects.toThrow();
  });
});
