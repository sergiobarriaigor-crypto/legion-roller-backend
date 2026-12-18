// Reglas de conservación de los videos 3D (flyover). Solo cuentas con fechas: sin base de
// datos ni archivos, para poder probarlas solas.

// Un video listo se conserva este tiempo desde que se generó.
export const DIAS_VIGENCIA_VIDEO = 7;
// Los videos generados ANTES de esta fecha ya tenían prometidos 15 días: conservan ese plazo.
export const DIAS_VIGENCIA_VIDEO_ANTIGUO = 15;
export const INICIO_REGLA_7_DIAS = new Date('2026-12-17T00:00:00.000Z');
// Un intento fallido deja su registro (para ver el motivo y reintentar) y después se borra.
export const DIAS_CONSERVAR_ERRORES = 3;
// Un pedido «pendiente» que lleva esto sin estar en la cola del servidor se da por perdido
// (la cola vive en memoria: un reinicio la vacía).
export const MIN_PENDIENTE_SIN_COLA = 10;

const MS_DIA = 24 * 60 * 60 * 1000;

export function haceDias(ahora: Date, dias: number): Date {
  return new Date(ahora.getTime() - dias * MS_DIA);
}

// Plazo de vida de un video según cuándo se generó.
export function diasDeVigencia(creado: Date): number {
  return creado.getTime() < INICIO_REGLA_7_DIAS.getTime()
    ? DIAS_VIGENCIA_VIDEO_ANTIGUO
    : DIAS_VIGENCIA_VIDEO;
}

export function haVencido(creado: Date, ahora: Date): boolean {
  return creado.getTime() <= haceDias(ahora, diasDeVigencia(creado)).getTime();
}

// Filtro de Prisma equivalente a haVencido, para pedir a la base solo los vencidos.
export function filtroVencidos(ahora: Date) {
  return {
    OR: [
      {
        createdAt: {
          gte: INICIO_REGLA_7_DIAS,
          lte: haceDias(ahora, DIAS_VIGENCIA_VIDEO),
        },
      },
      {
        createdAt: {
          lt: INICIO_REGLA_7_DIAS,
          lte: haceDias(ahora, DIAS_VIGENCIA_VIDEO_ANTIGUO),
        },
      },
    ],
  };
}
