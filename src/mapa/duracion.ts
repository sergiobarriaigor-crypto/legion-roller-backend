// Protección contra duraciones imposibles. Una app sin hora de inicio mandaba
// como duración la fecha completa contada en segundos, y eso quedaba sumado
// para siempre al tiempo del perfil. No se rechaza el recorrido (se perdería):
// se calcula la duración con los puntos grabados.

export const DURACION_MAXIMA_SEG = 24 * 60 * 60;

export function duracionConfiable(
  duracionSeg: number,
  puntos: { timestamp: number }[],
): number {
  if (duracionSeg <= DURACION_MAXIMA_SEG) return duracionSeg;

  if (puntos.length < 2) return 0;
  const segundos = Math.round(
    (puntos[puntos.length - 1].timestamp - puntos[0].timestamp) / 1000,
  );
  return segundos > 0 && segundos <= DURACION_MAXIMA_SEG ? segundos : 0;
}
