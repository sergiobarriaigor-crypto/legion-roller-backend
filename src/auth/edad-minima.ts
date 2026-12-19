// Edad mínima para usar Legión Roller. Es la misma que se declaró en Google
// Play («público objetivo: 16 años en adelante») y la que dicen la política de
// privacidad y los términos. Si cambia, hay que cambiarla en los cuatro lados
// (y en frontend/src/lib/edadMinima.ts).
export const EDAD_MINIMA = 16;

export const MENSAJE_EDAD_MINIMA = `Debes tener al menos ${EDAD_MINIMA} años para usar Legión Roller.`;

// Fecha de hoy en Chile como "AAAA-MM-DD" (para no depender de la zona
// horaria del servidor).
function hoyEnChile(ahora: Date): string {
  return ahora.toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });
}

// `fechaNacimiento` llega como "AAAA-MM-DD" o como fecha ISO completa. Cumple
// si ya cumplió la edad mínima (el mismo día del cumpleaños ya cuenta).
// Una fecha ilegible o futura NO cumple.
export function cumpleEdadMinima(
  fechaNacimiento: string,
  ahora: Date = new Date(),
): boolean {
  const nacimiento = fechaNacimiento.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(nacimiento)) return false;
  if (Number.isNaN(new Date(nacimiento).getTime())) return false;
  const hoy = hoyEnChile(ahora);
  const limite = `${Number(hoy.slice(0, 4)) - EDAD_MINIMA}${hoy.slice(4)}`;
  return nacimiento <= limite;
}
