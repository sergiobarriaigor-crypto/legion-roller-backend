import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import {
  ACCIONES,
  DIAS_SUSPENSION,
  MOTIVOS,
  TIPOS_CONTENIDO_USUARIO,
} from '../reglas';

// Denuncia de una publicación, comentario, historia o perfil.
export class DenunciarContenidoDto {
  @IsIn(TIPOS_CONTENIDO_USUARIO)
  tipo: string;

  @IsInt()
  contenidoId: number;

  @IsIn(MOTIVOS)
  motivo: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  detalle?: string;
}

export class DenunciarMensajeDto {
  @IsInt()
  mensajeId: number;

  @IsIn(MOTIVOS)
  motivo: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  detalle?: string;
}

export class ModerarMensajeDto {
  @IsIn(ACCIONES)
  accion: string;

  // Obligatorio al advertir, suspender o eliminar (lo valida el servicio).
  @IsOptional()
  @IsIn(MOTIVOS)
  motivo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  detalle?: string;

  @IsOptional()
  @IsInt()
  @IsIn(DIAS_SUSPENSION)
  dias?: number;

  // Además de la acción elegida, borra el mensaje para todos.
  @IsOptional()
  @IsBoolean()
  borrarMensaje?: boolean;
}
