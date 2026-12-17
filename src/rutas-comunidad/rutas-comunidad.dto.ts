import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  DIFICULTADES,
  ETIQUETAS_RUTA,
  MOTIVOS_DENUNCIA_COMENTARIO,
  MOTIVOS_DENUNCIA_RUTA,
  OCULTO_MAXIMO_M,
  OCULTO_MINIMO_M,
  SUPERFICIES,
} from './reglas';

class DatosRutaDto {
  @IsString() @MinLength(3) @MaxLength(80) nombre: string;
  @IsString() @MinLength(10) @MaxLength(600) descripcion: string;
  @IsIn(DIFICULTADES) dificultad: string;
  @IsIn(SUPERFICIES) superficie: string;
  @IsString() @MinLength(5) @MaxLength(600) recomendaciones: string;

  // Foto opcional: direcciones de /uploads, ya achicadas. Van las dos.
  @IsOptional() @IsString() @MaxLength(300) fotoMiniUrl?: string;
  @IsOptional() @IsString() @MaxLength(300) fotoUrl?: string;
}

export class CrearRutaDto extends DatosRutaDto {
  @Type(() => Number) @IsInt() @Min(1) recorridoId: number;

  // Metros que se ocultan en cada extremo: nunca menos que el mínimo.
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(OCULTO_MINIMO_M)
  @Max(OCULTO_MAXIMO_M)
  ocultoInicioM?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(OCULTO_MINIMO_M)
  @Max(OCULTO_MAXIMO_M)
  ocultoFinM?: number;
}

export class EditarRutaDto extends DatosRutaDto {
  @IsOptional() @IsBoolean() quitarFoto?: boolean;
}

export class ValorarRutaDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(5) estrellas: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(5) satisfaccion: number;
  @IsOptional() @IsString() @MaxLength(500) comentario?: string;

  // Evaluación ampliada, todo opcional (ver ASPECTOS y ETIQUETAS_RUTA).
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(3) pavimento?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(3) trafico?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(3) bajadas?: number;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ETIQUETAS_RUTA.length)
  @IsIn(ETIQUETAS_RUTA, { each: true })
  etiquetas?: string[];
}

export class DenunciarRutaDto {
  @IsIn(MOTIVOS_DENUNCIA_RUTA) motivo: string;
}

export class DenunciarComentarioDto {
  @IsIn(MOTIVOS_DENUNCIA_COMENTARIO) motivo: string;
}

export class RevisarRutaDto {
  @IsIn(['aprobar', 'correccion', 'rechazar', 'retirar'])
  accion: 'aprobar' | 'correccion' | 'rechazar' | 'retirar';

  @IsOptional() @IsString() @MinLength(3) @MaxLength(300) motivo?: string;
}

export class ModerarComentarioDto {
  @IsIn(['ocultar', 'mostrar']) accion: 'ocultar' | 'mostrar';
  @IsOptional() @IsString() @MinLength(3) @MaxLength(200) motivo?: string;
}

export class ResolverDenunciaDto {
  @IsOptional() @IsString() @MaxLength(200) resolucion?: string;
}
