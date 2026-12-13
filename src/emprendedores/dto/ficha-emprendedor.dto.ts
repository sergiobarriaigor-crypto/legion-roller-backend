import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
} from 'class-validator';
import { CATEGORIAS_EMPRENDEDOR, CIUDADES_EMPRENDEDOR } from '../categorias';

export class FichaEmprendedorDto {
  @IsString()
  nombreNegocio: string;

  @IsString()
  rubro: string;

  // Opcionales para no romper versiones anteriores de la app: si no vienen, la
  // ficha conserva la categoría y la ciudad que ya tenía.
  @IsOptional()
  @IsIn(CATEGORIAS_EMPRENDEDOR)
  categoria?: string;

  @IsOptional()
  @IsIn(CIUDADES_EMPRENDEDOR)
  ciudad?: string;

  @IsString()
  descripcion: string;

  @IsOptional()
  @IsString()
  contacto?: string;

  @IsOptional()
  @IsString()
  ubicacion?: string;

  @IsString()
  instagram: string;

  @IsOptional()
  @IsString()
  facebook?: string;

  @IsOptional()
  @IsString()
  tiktok?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @IsUrl({ require_tld: false }, { each: true })
  fotos?: string[];
}
