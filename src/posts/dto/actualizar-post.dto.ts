import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { MAX_ETIQUETAS_CARRUSEL } from '../carrusel';
import { EtiquetaPostDto } from './etiqueta-post.dto';

export class ActualizarPostDto {
  @IsOptional()
  @IsString()
  titulo?: string;

  @IsOptional()
  @IsString()
  resena?: string;

  @IsOptional()
  @IsString()
  ubicacion?: string;

  @IsOptional()
  @IsIn(['foto', 'video', 'carrusel'])
  tipo?: 'foto' | 'video' | 'carrusel';

  @IsOptional()
  @IsArray()
  @IsUrl({ require_tld: false }, { each: true })
  fotos?: string[];

  @IsOptional()
  @IsUrl({ require_tld: false })
  videoUrl?: string;

  // Solo carrusel. null quita la canción (al editar).
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9-]{1,40}$/)
  musicaId?: string | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(600)
  musicaInicioSeg?: number | null;

  // Solo carrusel. Lista vacía quita todas las etiquetas (al editar).
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ETIQUETAS_CARRUSEL)
  @ValidateNested({ each: true })
  @Type(() => EtiquetaPostDto)
  etiquetas?: EtiquetaPostDto[];
}
