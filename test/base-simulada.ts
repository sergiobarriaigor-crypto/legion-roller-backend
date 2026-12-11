// Base de datos SIMULADA en memoria para las pruebas de archivos (SEG-02).
/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return */
export type Fila = Record<string, any>;

function coincide(fila: Fila, where: Fila = {}): boolean {
  return Object.entries(where).every(([campo, v]) => {
    if (campo === 'OR') return (v as Fila[]).some((w) => coincide(fila, w));
    if (v === undefined) return true;
    if (v === null || typeof v !== 'object' || v instanceof Date) {
      return (fila[campo] ?? null) === v;
    }
    if ('contains' in v) {
      const texto = String(fila[campo] ?? '');
      return v.mode === 'insensitive'
        ? texto.toLowerCase().includes(String(v.contains).toLowerCase())
        : texto.includes(v.contains);
    }
    if ('in' in v) return v.in.includes(fila[campo]);
    if ('not' in v) return (fila[campo] ?? null) !== v.not;
    if ('lt' in v) return fila[campo] < v.lt;
    if ('lte' in v) return fila[campo] <= v.lte;
    if ('gte' in v) return fila[campo] >= v.gte;
    if ('equals' in v) {
      return (
        String(fila[campo] ?? '').toLowerCase() ===
        String(v.equals).toLowerCase()
      );
    }
    // Un filtro desconocido no debe dar un resultado por supuesto.
    throw new Error(`filtro no soportado en ${campo}`);
  });
}

const sinUndefined = (data: Fila) =>
  Object.fromEntries(
    Object.entries(data).filter(([, v]) => v !== undefined),
  ) as Fila;

export function crearBase() {
  const tablas = new Map<string, any>();
  let siguiente = 1000;
  const tabla = (nombre: string) => {
    let t = tablas.get(nombre);
    if (t) return t;
    const filas: Fila[] = [];
    const quitar = (where: Fila) => {
      const fuera = filas.filter((f) => coincide(f, where));
      for (const f of fuera) filas.splice(filas.indexOf(f), 1);
      return fuera;
    };
    const agregar = (data: Fila) => {
      const id = data.id ?? ++siguiente;
      const persona = { id: data.autorId ?? id, nombre: 'x', fotoUrl: null };
      const fila: Fila = {
        createdAt: new Date(),
        autor: persona,
        creador: persona,
        miembro: persona,
        reacciones: [],
        anuncios: [],
        menciones: [],
        invitados: [],
        respuestaA: null,
        encuesta: null,
        _count: { resenas: 0, comentarios: 0 },
        ...sinUndefined(data),
        id,
      };
      for (const campo of ['menciones', 'invitados']) {
        if (!Array.isArray(fila[campo])) fila[campo] = [];
      }
      filas.push(fila);
      return fila;
    };
    t = {
      filas,
      sembrar: agregar,
      findMany: async ({ where }: Fila = {}) =>
        filas.filter((f) => coincide(f, where)).map((f) => ({ ...f })),
      findUnique: async ({ where }: Fila) => {
        const f = filas.find((x) => coincide(x, where));
        return f ? { ...f } : null;
      },
      findFirst: async ({ where }: Fila = {}) => {
        const f = filas.find((x) => coincide(x, where));
        return f ? { ...f } : null;
      },
      count: async ({ where }: Fila = {}) =>
        filas.filter((f) => coincide(f, where)).length,
      create: async ({ data }: Fila) => ({ ...agregar(data) }),
      update: async ({ where, data }: Fila) => {
        const f = filas.find((x) => coincide(x, where));
        if (!f) throw new Error(`sin fila en ${nombre}`);
        return { ...Object.assign(f, sinUndefined(data)) };
      },
      updateMany: async ({ where, data }: Fila) => {
        const afectadas = filas.filter((x) => coincide(x, where));
        for (const f of afectadas) Object.assign(f, sinUndefined(data));
        return { count: afectadas.length };
      },
      delete: async ({ where }: Fila) => quitar(where)[0],
      deleteMany: async ({ where }: Fila) => ({ count: quitar(where).length }),
      upsert: async () => ({}),
    };
    tablas.set(nombre, t);
    return t;
  };
  // SEG-12: los cerrojos y las transacciones de PostgreSQL no existen en la base
  // simulada. La "transacción" es la propia base; el cerrojo siempre se obtiene.
  // `perderConexion` simula que la conexión del cerrojo cae.
  const control = { perderConexion: false, soloLecturas: false };
  let base: any;
  const sinConexion = () => {
    if (control.perderConexion) {
      throw new Error('Client has encountered a connection error and is not queryable');
    }
  };
  const raw = {
    $transaction: async (fn: (tx: any) => unknown) => fn(base),
    $executeRaw: async () => (sinConexion(), 0),
    $executeRawUnsafe: async () => (sinConexion(), 0),
    $queryRaw: async () => (sinConexion(), [{ ok: true, '?column?': 1 }]),
    $control: control,
  } as Record<string, unknown>;
  base = new Proxy({} as any, {
    get: (_, nombre: string) =>
      nombre in raw ? raw[nombre] : tabla(nombre),
  });
  return base;
}
