// Categorías de aviso fuera de la app: las mismas que ve el usuario en los
// ajustes de Android (un canal por categoría) y con los colores de la campana
// (AvisosCampana.tsx). Los ids de canal deben coincidir con CANALES_PUSH en
// frontend/src/lib/pushNativo.ts, que los crea en el dispositivo -- sin
// decirle a FCM qué canal usar, Android manda la notificación al canal por
// defecto (importancia media) y no aparece emergente.
export type CategoriaPush =
  | 'chat'
  | 'comunidad'
  | 'agenda'
  | 'rutas'
  | 'impulsa'
  | 'seguridad'
  | 'admin'
  | 'general';

// Dibujito de la insignia del cuadro de color del aviso (lo dibuja la app
// Android, ver AvisoIcono.java). Si el aviso no dice cuál, se usa el de su
// categoría.
export type GlifoPush =
  | 'chat'
  | 'megusta'
  | 'comunidad'
  | 'agenda'
  | 'alerta'
  | 'ruta'
  | 'estrella'
  | 'escudo'
  | 'campana';

export const GLIFO_POR_CATEGORIA: Record<CategoriaPush, GlifoPush> = {
  chat: 'chat',
  comunidad: 'comunidad',
  agenda: 'agenda',
  rutas: 'ruta',
  impulsa: 'estrella',
  seguridad: 'alerta',
  admin: 'escudo',
  general: 'campana',
};

export const DORADO = '#e7c168';
export const ROJO = '#e5675a';
export const AZUL = '#4a9de0';
export const MORADO = '#9b7fd4';
export const VERDE = '#5fae4e';

export const CATEGORIAS_PUSH: Record<
  CategoriaPush,
  { canal: string; color: string }
> = {
  chat: { canal: 'legion_chat', color: AZUL },
  comunidad: { canal: 'legion_comunidad', color: DORADO },
  agenda: { canal: 'legion_agenda', color: MORADO },
  rutas: { canal: 'legion_rutas', color: VERDE },
  impulsa: { canal: 'legion_impulsa', color: AZUL },
  seguridad: { canal: 'legion_seguridad', color: ROJO },
  admin: { canal: 'legion_admin', color: ROJO },
  // Canal original: lo siguen usando los avisos sin categoría.
  general: { canal: 'legion_alertas', color: DORADO },
};
