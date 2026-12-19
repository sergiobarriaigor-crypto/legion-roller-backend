import { IsBoolean, IsOptional, IsString } from 'class-validator';

export class TokenNativoDto {
  @IsString()
  token: string;

  // La app nueva avisa que sabe armar el aviso ella misma (foto, color,
  // agrupado). Las anteriores no mandan el campo: quedan como siempre.
  @IsOptional()
  @IsBoolean()
  avisosNativos?: boolean;
}
