import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

const MINUTO = 60 * 1000;
const HORA = 60 * MINUTO;

export const LIMITES_ACCESO = {
  // Por cuenta Y conexión juntas: fallar a propósito con el correo de otra
  // persona no la deja fuera cuando ella entra desde su propio teléfono.
  cuenta: {
    intentosLibres: 5,
    primeraEspera: MINUTO,
    esperaMaxima: 15 * MINUTO,
    olvido: HORA,
  },
  // Por conexión, contra probar una clave común en muchas cuentas. Holgado
  // porque en redes móviles varias personas comparten la misma dirección.
  conexion: { intentos: 40, ventana: 15 * MINUTO },
  registro: { intentos: 10, ventana: HORA },
};

interface Cuenta {
  intentos: number;
  ultimo: number;
  esperarHasta: number;
}

// Contadores en memoria, como los de subidas: alcanzan mientras el backend
// tenga una sola réplica y se reinician con cada despliegue.
@Injectable()
export class LimiteAcceso {
  private cuentas = new Map<string, Cuenta>();
  private ventanas = new Map<string, number[]>();

  private clave(correo: string, conexion: string) {
    return `${correo.trim().toLowerCase()}|${conexion}`;
  }

  private frenar(esperaMs: number): never {
    const segundos = Math.ceil(esperaMs / 1000);
    const minutos = Math.max(1, Math.ceil(esperaMs / MINUTO));
    throw new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        message: `Demasiados intentos. Espera ${minutos} min y vuelve a probar.`,
        reintentarEnSeg: segundos,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private limpiar(ahora: number) {
    if (this.cuentas.size > 5000) {
      for (const [k, v] of this.cuentas) {
        if (v.ultimo <= ahora - LIMITES_ACCESO.cuenta.olvido) {
          this.cuentas.delete(k);
        }
      }
    }
    if (this.ventanas.size > 5000) {
      for (const [k, v] of this.ventanas) {
        if (!v.length || v[v.length - 1] <= ahora - HORA) {
          this.ventanas.delete(k);
        }
      }
    }
  }

  private recientes(clave: string, ventana: number, ahora: number) {
    const lista = (this.ventanas.get(clave) ?? []).filter(
      (t) => t > ahora - ventana,
    );
    this.ventanas.set(clave, lista);
    return lista;
  }

  // Anota el intento ANTES de comprobar la clave: así una ráfaga de pedidos
  // simultáneos no pasa entera antes de que se cuente el primer error.
  intentoDeIngreso(correo: string, conexion: string) {
    const ahora = Date.now();
    this.limpiar(ahora);
    const { cuenta: regla, conexion: tope } = LIMITES_ACCESO;

    const clave = this.clave(correo, conexion);
    let cuenta = this.cuentas.get(clave);
    if (!cuenta || cuenta.ultimo <= ahora - regla.olvido) {
      cuenta = { intentos: 0, ultimo: ahora, esperarHasta: 0 };
    }
    if (ahora < cuenta.esperarHasta) this.frenar(cuenta.esperarHasta - ahora);

    const lista = this.recientes(`ingreso:${conexion}`, tope.ventana, ahora);
    if (lista.length >= tope.intentos) {
      this.frenar(lista[0] + tope.ventana - ahora);
    }

    lista.push(ahora);
    cuenta.intentos += 1;
    cuenta.ultimo = ahora;
    if (cuenta.intentos >= regla.intentosLibres) {
      const espera =
        regla.primeraEspera * 2 ** (cuenta.intentos - regla.intentosLibres);
      cuenta.esperarHasta = ahora + Math.min(espera, regla.esperaMaxima);
    }
    this.cuentas.set(clave, cuenta);
  }

  // La clave no era incorrecta: borra el historial de esa cuenta y no le
  // cuenta este intento a la conexión.
  devolverIntento(correo: string, conexion: string) {
    this.cuentas.delete(this.clave(correo, conexion));
    this.ventanas.get(`ingreso:${conexion}`)?.pop();
  }

  intentoDeRegistro(conexion: string) {
    const ahora = Date.now();
    this.limpiar(ahora);
    const tope = LIMITES_ACCESO.registro;
    const lista = this.recientes(`registro:${conexion}`, tope.ventana, ahora);
    if (lista.length >= tope.intentos) {
      this.frenar(lista[0] + tope.ventana - ahora);
    }
    lista.push(ahora);
  }
}
