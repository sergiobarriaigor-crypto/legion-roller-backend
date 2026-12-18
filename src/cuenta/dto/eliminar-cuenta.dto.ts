import { IsBoolean, IsString, MaxLength, MinLength } from 'class-validator';

export class EliminarCuentaDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  clave: string;

  // true = también se borran sus publicaciones, comentarios, historias y mensajes.
  @IsBoolean()
  borrarContenido: boolean;
}
