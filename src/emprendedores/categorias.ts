// Categorías fijas del directorio de Impulsa. La app (frontend) tiene la misma
// lista con nombres e íconos; acá solo importan las claves. Una ficha sin
// categoría (las creadas antes de que existiera) se muestra como "otros".
export const CATEGORIAS_EMPRENDEDOR = [
  'comida',
  'tienda',
  'deporte',
  'baile-arte',
  'salud',
  'belleza',
  'servicios',
  'educacion',
  'hogar',
  'otros',
] as const;

// Ciudades fijas del directorio ("lista, no texto libre": evita "Pto Montt" /
// "Puerto Montt" duplicados). Las coordenadas para "Cerca de mí" viven solo en
// la app. "delivery" = trabaja online o a domicilio, sin ciudad fija.
export const CIUDADES_EMPRENDEDOR = [
  'puerto-montt',
  'puerto-varas',
  'alerce',
  'llanquihue',
  'frutillar',
  'delivery',
  'otra',
] as const;
