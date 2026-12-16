import { HttpException } from '@nestjs/common';
import { LimiteAcceso } from './limite-acceso';

// H-50: frenar intentos repetidos sin molestar a quien escribe bien su clave.
describe('LimiteAcceso', () => {
  const MIN = 60 * 1000;
  let limite: LimiteAcceso;

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-16T12:00:00Z') });
    limite = new LimiteAcceso();
  });
  afterEach(() => jest.useRealTimers());

  const fallar = (veces: number, correo = 'a@b.cl', ip = '1.1.1.1') => {
    for (let i = 0; i < veces; i++) limite.intentoDeIngreso(correo, ip);
  };
  const espera = (accion: () => void) => {
    try {
      accion();
    } catch (error) {
      expect((error as HttpException).getStatus()).toBe(429);
      return (error as HttpException).getResponse() as {
        reintentarEnSeg: number;
        message: string;
      };
    }
    return null;
  };

  it('permite cinco errores y frena el sexto durante un minuto', () => {
    fallar(5);
    const r = espera(() => fallar(1));
    expect(r?.reintentarEnSeg).toBe(60);
    expect(r?.message).toContain('Espera 1 min');
    jest.advanceTimersByTime(MIN);
    expect(espera(() => fallar(1))).toBeNull();
  });

  it('duplica la espera y no pasa de quince minutos', () => {
    fallar(5);
    const esperas: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = espera(() => fallar(1));
      esperas.push(r!.reintentarEnSeg / 60);
      jest.advanceTimersByTime(r!.reintentarEnSeg * 1000);
      fallar(1);
    }
    expect(esperas).toEqual([1, 2, 4, 8, 15, 15]);
  });

  it('insistir durante la espera no la alarga', () => {
    fallar(5);
    jest.advanceTimersByTime(30 * 1000);
    expect(espera(() => fallar(1))?.reintentarEnSeg).toBe(30);
    expect(espera(() => fallar(1))?.reintentarEnSeg).toBe(30);
  });

  it('un ingreso correcto borra los errores anteriores', () => {
    fallar(4);
    limite.intentoDeIngreso('a@b.cl', '1.1.1.1');
    limite.devolverIntento('a@b.cl', '1.1.1.1');
    expect(espera(() => fallar(5))).toBeNull();
  });

  it('no deja fuera a la misma cuenta desde otra conexión', () => {
    fallar(5);
    expect(espera(() => fallar(1, 'a@b.cl', '2.2.2.2'))).toBeNull();
  });

  it('no distingue mayúsculas ni espacios en el correo', () => {
    fallar(5);
    expect(espera(() => fallar(1, ' A@B.CL '))).not.toBeNull();
  });

  it('olvida tras una hora sin intentos', () => {
    fallar(5);
    jest.advanceTimersByTime(60 * MIN);
    expect(espera(() => fallar(5))).toBeNull();
  });

  it('frena una conexión que prueba muchas cuentas', () => {
    for (let i = 0; i < 40; i++) fallar(1, `u${i}@b.cl`);
    expect(espera(() => fallar(1, 'otro@b.cl'))).not.toBeNull();
    jest.advanceTimersByTime(15 * MIN);
    expect(espera(() => fallar(1, 'otro@b.cl'))).toBeNull();
  });

  it('los ingresos correctos no gastan el cupo de la conexión', () => {
    for (let i = 0; i < 100; i++) {
      limite.intentoDeIngreso(`u${i}@b.cl`, '1.1.1.1');
      limite.devolverIntento(`u${i}@b.cl`, '1.1.1.1');
    }
    expect(espera(() => fallar(1))).toBeNull();
  });

  it('limita las solicitudes de registro por conexión', () => {
    for (let i = 0; i < 10; i++) limite.intentoDeRegistro('1.1.1.1');
    expect(espera(() => limite.intentoDeRegistro('1.1.1.1'))).not.toBeNull();
    expect(espera(() => limite.intentoDeRegistro('2.2.2.2'))).toBeNull();
  });
});
