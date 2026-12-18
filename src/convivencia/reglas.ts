// Normas de convivencia del chat grupal. Nada se sanciona solo: las denuncias
// llegan a una cola privada y un moderador (Admin) decide.

export const MOTIVOS = [
  'insultos',
  'spam',
  'venta',
  'inapropiado',
  'datos',
  'otro',
] as const;
export type Motivo = (typeof MOTIVOS)[number];

export const ETIQUETA_MOTIVO: Record<Motivo, string> = {
  insultos: 'Insultos o acoso',
  spam: 'Spam o publicidad',
  venta: 'Venta de artículos',
  inapropiado: 'Contenido inapropiado',
  datos: 'Datos personales de alguien',
  otro: 'Otro motivo',
};

export const ACCIONES = [
  'descartar',
  'solo_borrar',
  'advertir',
  'suspender',
  'eliminar',
] as const;
export type Accion = (typeof ACCIONES)[number];

// Tipo de contenido con el que se guarda la denuncia en la tabla Denuncia.
export const TIPO_CONTENIDO_CHAT = 'mensaje_chat';

// Contenido de integrantes que también se puede denunciar (además del chat
// grupal, que tiene su propia cola). Es el `contenidoTipo` de la tabla Denuncia.
export const TIPOS_CONTENIDO_USUARIO = [
  'post',
  'comentario_post',
  'historia',
  'comentario_historia',
  'perfil',
] as const;
export type TipoContenidoUsuario = (typeof TIPOS_CONTENIDO_USUARIO)[number];

export const ETIQUETA_TIPO_CONTENIDO: Record<TipoContenidoUsuario, string> = {
  post: 'Publicación',
  comentario_post: 'Comentario en publicación',
  historia: 'Historia',
  comentario_historia: 'Comentario en historia',
  perfil: 'Perfil',
};

// Tope de denuncias por persona en 24 horas (frena el abuso).
export const MAX_DENUNCIAS_POR_DIA = 10;

// Una advertencia no sanciona sola: es la referencia que se le muestra al
// moderador y a la persona («advertencia 1 de 2»).
export const ADVERTENCIAS_ANTES_DE_SUSPENDER = 2;

// Duraciones de suspensión que puede elegir el moderador.
export const DIAS_SUSPENSION = [1, 3, 7, 30] as const;

export const MS_DIA = 24 * 60 * 60 * 1000;

export function etiquetaDeMotivo(motivo: string): string {
  return ETIQUETA_MOTIVO[motivo as Motivo] ?? motivo;
}
