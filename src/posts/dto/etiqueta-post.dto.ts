import { IsInt, IsNumber, Max, Min } from 'class-validator';

// Una persona etiquetada en una foto o video de un carrusel. La posición va como
// fracción del ancho y del alto (0 a 1); el nombre se obtiene del miembro.
export class EtiquetaPostDto {
  @IsInt()
  @Min(0)
  @Max(19)
  indice: number;

  @IsInt()
  @Min(1)
  miembroId: number;

  @IsNumber()
  @Min(0)
  @Max(1)
  x: number;

  @IsNumber()
  @Min(0)
  @Max(1)
  y: number;
}
