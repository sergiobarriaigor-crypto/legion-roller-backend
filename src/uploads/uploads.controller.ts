import {
  BadRequestException,
  Controller,
  Logger,
  PayloadTooLargeException,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import {
  codigoDeReclamo,
  type Firmante,
  hayClaveDeFirma,
  nombreMarcado,
} from '../common/firma-archivos';
import { inspeccionarArchivo } from './inspeccionar-archivo';
import type { Detectado } from './inspeccion-medios';
import {
  LIMITES,
  LimiteMiembroGuard,
  LimiteRegistroGuard,
  LimiteSubidas,
} from './limite-subidas';
import { ArchivoNoPermitido, type Categoria } from './tipos-permitidos';

const MB = 1024 * 1024;

// El video de 40 MB es el máximo general (Historias y chat); el resto no
// necesita tanto.
const MAXIMOS: Record<Categoria, number> = {
  imagen: 25 * MB,
  audio: 25 * MB,
  documento: 25 * MB,
  video: 40 * MB,
};

const EXTENSIONES_REGISTRO = ['jpg', 'png', 'webp'];

const carpetaUploads = () => join(process.cwd(), 'uploads');

// Los archivos llegan a una carpeta que no se publica y sin extensión; solo
// pasan a /uploads cuando se comprobó su contenido.
const almacenamiento = diskStorage({
  destination: (_req, _file, cb) => {
    const carpeta = join(carpetaUploads(), '.pendientes');
    try {
      mkdirSync(carpeta, { recursive: true });
      cb(null, carpeta);
    } catch (error) {
      cb(error as Error, carpeta);
    }
  },
  filename: (_req, _file, cb) => cb(null, randomBytes(16).toString('hex')),
});

const recibir = (maximo: number) =>
  FileInterceptor('archivo', {
    storage: almacenamiento,
    limits: { fileSize: maximo, files: 1, fields: 5, parts: 6 },
  });

@Controller('uploads')
export class UploadsController {
  private readonly logger = new Logger(UploadsController.name);

  constructor(private readonly limites: LimiteSubidas) {
    if (!hayClaveDeFirma()) {
      this.logger.error(
        'Falta FIRMA_ARCHIVOS_CLAVE (mínimo 32 caracteres): no se pueden subir archivos.',
      );
    }
  }

  @UseGuards(JwtAuthGuard, LimiteMiembroGuard)
  @Post()
  @UseInterceptors(recibir(MAXIMOS.video))
  async subir(
    @UploadedFile() archivo: Express.Multer.File,
    @Req() req: Request,
  ) {
    const { id } = (req as Request & { user: { id: number } }).user;
    const url = await this.publicar(archivo, req, id, ({ categoria }) => {
      if (archivo.size > MAXIMOS[categoria]) {
        throw new PayloadTooLargeException(
          `El archivo supera el máximo de ${MAXIMOS[categoria] / MB} MB.`,
        );
      }
    });
    this.limites.aceptadoMiembro(id, archivo.size);
    return { url };
  }

  // Sin JwtAuthGuard: la foto de perfil del formulario de registro se sube
  // antes de tener token. Por eso solo acepta fotos pequeñas y con límite de
  // intentos por conexión.
  @UseGuards(LimiteRegistroGuard)
  @Post('registro')
  @UseInterceptors(recibir(LIMITES.registro.maximoBytes))
  async subirRegistro(
    @UploadedFile() archivo: Express.Multer.File,
    @Req() req: Request,
  ) {
    const url = await this.publicar(
      archivo,
      req,
      'registro',
      ({ extension }) => {
        if (!EXTENSIONES_REGISTRO.includes(extension)) {
          throw new BadRequestException(
            'Solo se permiten fotos JPG, PNG o WEBP',
          );
        }
        if (archivo.size > this.limites.maximoRegistro()) {
          throw new PayloadTooLargeException(
            'La foto es demasiado pesada. Prueba con otra más liviana.',
          );
        }
      },
    );
    this.limites.aceptadoRegistro(archivo.size);
    // El código solo lo recibe quien subió la foto y se exige al registrarse.
    const nombre = url.slice(url.lastIndexOf('/') + 1);
    return { url: `${url}?reclamo=${codigoDeReclamo(nombre)}` };
  }

  // Nombre y extensión los pone el servidor según el contenido; el nombre lleva
  // la marca de quien sube.
  private async publicar(
    archivo: Express.Multer.File | undefined,
    req: Request,
    firmante: Firmante,
    exigir: (tipo: Detectado) => void,
  ): Promise<string> {
    if (!archivo) {
      throw new BadRequestException('No se recibió ningún archivo');
    }
    try {
      const tipo = await inspeccionarArchivo(await readFile(archivo.path));
      exigir(tipo);
      const nombre = nombreMarcado(firmante, tipo.extension);
      await rename(archivo.path, join(carpetaUploads(), nombre));
      return `${req.protocol}://${req.get('host')}/uploads/${nombre}`;
    } catch (error) {
      // Solo borra el temporal recién recibido, nunca algo ya publicado.
      await rm(archivo.path, { force: true });
      if (error instanceof ArchivoNoPermitido) {
        this.logger.warn(`Subida rechazada (${archivo.size} bytes)`);
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }
}
