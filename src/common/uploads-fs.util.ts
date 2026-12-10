import { join } from 'node:path';

const PREFIJO_UPLOADS = '/uploads/';
// Base ficticia para resolver direcciones relativas igual que un navegador.
const BASE_RELATIVA = 'http://relativa.invalid';

export type Direccion =
  // No apunta a /uploads/: no es un archivo de este servidor.
  | { tipo: 'externa' }
  // Apunta a /uploads/ pero no a un archivo simple dentro de la carpeta.
  | { tipo: 'invalida' }
  // exacta = termina en el nombre tal cual, sin "?", "#" ni caracteres
  // codificados, como las que genera el servidor.
  | { tipo: 'archivo'; nombre: string; exacta: boolean };

// El dominio no se considera: un mismo archivo tiene un solo nombre en disco.
export function leerDireccion(url: string): Direccion {
  let destino: URL;
  try {
    destino = new URL(url, BASE_RELATIVA);
  } catch {
    return { tipo: 'externa' };
  }
  if (destino.protocol !== 'http:' && destino.protocol !== 'https:') {
    return { tipo: 'externa' };
  }
  // Express entrega /uploads sin distinguir mayúsculas en el prefijo.
  if (!destino.pathname.toLowerCase().startsWith(PREFIJO_UPLOADS)) {
    return { tipo: 'externa' };
  }
  const nombre = destino.pathname.slice(PREFIJO_UPLOADS.length);
  // Ni subcarpetas, ni archivos ocultos, ni los atajos de Windows (":" y
  // punto final) que harían apuntar dos nombres distintos al mismo archivo.
  if (
    !nombre ||
    /[/\\:\0]/.test(nombre) ||
    nombre.startsWith('.') ||
    nombre.endsWith('.')
  ) {
    return { tipo: 'invalida' };
  }
  // El lector de direcciones descarta tabuladores y saltos de línea: sin la
  // comprobación del final, se podría guardar un nombre que luego no se
  // encontraría al buscar quién usa el archivo.
  const exacta =
    !/[?#]/.test(url) && !nombre.includes('%') && url.endsWith(`/${nombre}`);
  return { tipo: 'archivo', nombre, exacta };
}

// Mismo directorio ('uploads' bajo process.cwd()) que usan uploads.controller.ts
// y main.ts para guardar y servir los archivos.
export function rutaDeArchivo(nombre: string): string {
  return join(process.cwd(), 'uploads', nombre);
}
