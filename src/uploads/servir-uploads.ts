import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Response } from 'express';
import { extname, join } from 'node:path';
import { TIPOS } from './tipos-permitidos';

// Extensiones equivalentes que pueden existir en archivos subidos antes.
const ALIAS = new Map([
  ['jpeg', 'jpg'],
  ['jpe', 'jpg'],
  ['jfif', 'jpg'],
  ['m4v', 'mp4'],
  ['opus', 'ogg'],
]);

// Nada de lo servido desde aquí puede ejecutar código en el navegador.
const POLITICA =
  "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'";

export function cabecerasDeArchivo(ruta: string): Record<string, string> {
  const extension = extname(ruta).slice(1).toLowerCase();
  const tipo = TIPOS.get(ALIAS.get(extension) ?? extension);
  const cabeceras: Record<string, string> = {
    'Content-Type': tipo?.mime ?? 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': POLITICA,
  };
  // Documentos y archivos antiguos no reconocidos: siempre se descargan y van
  // aislados. A fotos, videos y audios no se les pone "sandbox" porque impide
  // reproducirlos al abrirlos solos.
  if (!tipo || tipo.categoria === 'documento') {
    cabeceras['Content-Disposition'] = 'attachment';
    cabeceras['Content-Security-Policy'] += '; sandbox';
  } else {
    // Cada archivo subido lleva un nombre nuevo y no se reescribe, así que el
    // teléfono puede guardarlo 30 días y mostrarlo sin volver a preguntar.
    cabeceras['Cache-Control'] = 'public, max-age=2592000, immutable';
  }
  return cabeceras;
}

// Solo cambia las cabeceras de la respuesta: los archivos en disco no se tocan.
// "dotfiles: ignore" deja fuera la carpeta .pendientes (sin revisar todavía).
export function servirUploads(app: NestExpressApplication) {
  app.useStaticAssets(join(process.cwd(), 'uploads'), {
    prefix: '/uploads/',
    dotfiles: 'ignore',
    setHeaders: (res: Response, ruta: string) => {
      for (const [nombre, valor] of Object.entries(cabecerasDeArchivo(ruta))) {
        res.setHeader(nombre, valor);
      }
    },
  });
}
