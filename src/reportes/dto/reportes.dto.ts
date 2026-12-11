import { Type } from 'class-transformer';
import {
  IsIn,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { GRAVEDADES, TIPOS } from '../reglas';

export class AreaDto {
  @Type(() => Number) @IsLatitude() s: number;
  @Type(() => Number) @IsLongitude() o: number;
  @Type(() => Number) @IsLatitude() n: number;
  @Type(() => Number) @IsLongitude() e: number;

  @IsOptional()
  @IsIn(['todos', 'importantes', 'conteos'])
  nivel?: 'todos' | 'importantes' | 'conteos';

  @IsOptional()
  @IsIn(['todo', 'cuidado', 'bueno'])
  filtro?: 'todo' | 'cuidado' | 'bueno';
}

export class CrearReporteDto {
  @IsIn(TIPOS) tipo: string;

  @IsOptional() @IsIn(GRAVEDADES) gravedad?: string;

  @IsNumber() @IsLatitude() lat: number;
  @IsNumber() @IsLongitude() lon: number;

  // Dónde está quien reporta: solo para comprobar la distancia, no se guarda.
  @IsNumber() @IsLatitude() posLat: number;
  @IsNumber() @IsLongitude() posLon: number;

  @IsOptional() @IsString() @MaxLength(140) comentario?: string;

  // Foto de respaldo opcional: direcciones de /uploads, ya achicadas. Van las dos.
  @IsOptional() @IsString() @MaxLength(300) fotoMiniUrl?: string;
  @IsOptional() @IsString() @MaxLength(300) fotoUrl?: string;
}

export class DenunciarReporteDto {
  @IsIn([
    'La información es falsa',
    'Contenido ofensivo',
    'Foto inapropiada',
    'Está duplicado',
    'Muestra datos de otra persona',
  ])
  motivo: string;
}

export class ModerarReporteDto {
  @IsIn(['ocultar', 'restaurar', 'mantener'])
  accion: 'ocultar' | 'restaurar' | 'mantener';

  @IsOptional() @IsString() @MinLength(3) @MaxLength(200) motivo?: string;
}
