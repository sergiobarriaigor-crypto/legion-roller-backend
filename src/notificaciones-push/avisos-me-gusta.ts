// Aviso fuera de la app por «me gusta» (publicaciones e historias).
//
// Cada «me gusta» nuevo avisa al autor. En la app nueva los avisos de una
// misma publicación se juntan en uno solo que se va actualizando («A Camila y
// Pedro les gusta…»), así que no se llena el teléfono. Para que quitar y
// volver a poner el «me gusta» no repita el aviso, se recuerda en memoria qué
// persona ya dio «me gusta» a qué cosa (se olvida a las 24 horas o al reiniciar
// el servidor; en ese caso lo peor que pasa es un aviso repetido, nunca uno
// perdido). No toca la base de datos.
const VIGENCIA_MS = 24 * 60 * 60 * 1000;
const MAX_REGISTROS = 5000;

export class RegistroMeGusta {
  private vistos = new Map<string, number>();

  // `clave` identifica a la persona y a la cosa, por ejemplo "post:12:7".
  debeAvisar(clave: string, ahora = Date.now()): boolean {
    const antes = this.vistos.get(clave);
    if (antes !== undefined && ahora - antes < VIGENCIA_MS) return false;
    this.vistos.set(clave, ahora);
    this.limpiar(ahora);
    return true;
  }

  private limpiar(ahora: number) {
    if (this.vistos.size <= MAX_REGISTROS) return;
    for (const [clave, momento] of this.vistos) {
      if (ahora - momento >= VIGENCIA_MS) this.vistos.delete(clave);
    }
    // Si aun así quedó pasado de tamaño, se descartan los más antiguos
    // (el mapa conserva el orden de inserción).
    for (const clave of this.vistos.keys()) {
      if (this.vistos.size <= MAX_REGISTROS) break;
      this.vistos.delete(clave);
    }
  }
}

// Mismo estilo que la campana de la app (AppHeader.textoMeGusta): 1 nombre,
// o los dos últimos + «y otras N personas». `nombres` va del más reciente al
// más antiguo; se usa solo el primer nombre de cada uno.
export function textoMeGusta(
  nombres: string[],
  total: number,
  que: string,
): string {
  const [n1 = 'Alguien', n2] = nombres.map((n) => n.trim().split(' ')[0]);
  if (total <= 1 || !n2) return `A ${n1} le gusta ${que}`;
  if (total === 2) return `A ${n1} y ${n2} les gusta ${que}`;
  return `A ${n1}, ${n2} y otras ${total - 2} personas les gusta ${que}`;
}
