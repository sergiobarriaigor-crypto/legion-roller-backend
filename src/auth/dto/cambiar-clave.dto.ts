import { IsString, Matches, MinLength } from 'class-validator';

// Mismas reglas que la clave del registro (ver registro.dto.ts).
export class CambiarClaveDto {
  @IsString()
  @MinLength(8)
  @Matches(/[A-Z]/, {
    message: 'La contraseña debe contener al menos una letra mayúscula',
  })
  claveNueva: string;
}
