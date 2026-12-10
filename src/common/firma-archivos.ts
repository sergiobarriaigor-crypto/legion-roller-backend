// Marca de subida: permite comprobar quién subió un archivo sin guardar nada en
// la base de datos. El servidor la calcula (HMAC-SHA256) con una clave que solo
// existe en su entorno y la incluye en el nombre que él mismo asigna:
//   <hora>-<azar>-<marca>.<extensión>
// La marca depende de quién sube y del resto del nombre: no revela la identidad,
// no se puede fabricar sin la clave y no sirve para otro archivo.
import { ServiceUnavailableException } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// El id del miembro, o 'registro' para quien todavía no tiene cuenta.
export type Firmante = number | 'registro';

const LARGO_MINIMO_CLAVE = 32;
const NOMBRE_MARCADO = /^(\d{13}-[0-9a-f]{24})-([0-9a-f]{32})(\.[a-z0-9]+)$/;

// Sin valor por defecto: sin clave no se marca ni se da por válida ninguna marca.
function clave(): string | null {
  const valor = process.env.FIRMA_ARCHIVOS_CLAVE;
  return valor && valor.length >= LARGO_MINIMO_CLAVE ? valor : null;
}

export const hayClaveDeFirma = () => clave() !== null;

function exigirClave(): string {
  const valor = clave();
  if (!valor) {
    throw new ServiceUnavailableException(
      'No se pueden subir archivos en este momento.',
    );
  }
  return valor;
}

// El propósito separa los dos usos: una marca nunca sirve como reclamo.
const calcular = (
  secreto: string,
  proposito: 'subida' | 'reclamo',
  datos: string,
) =>
  createHmac('sha256', secreto)
    .update(`${proposito}\n${datos}`)
    .digest('hex')
    .slice(0, 32);

function iguales(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function nombreMarcado(firmante: Firmante, extension: string): string {
  const secreto = exigirClave();
  const base = `${Date.now()}-${randomBytes(12).toString('hex')}`;
  const marca = calcular(
    secreto,
    'subida',
    `${firmante}\n${base}.${extension}`,
  );
  return `${base}-${marca}.${extension}`;
}

// Aunque la marca no se pueda comprobar, distingue estos nombres de los
// anteriores a la marca.
export const llevaMarca = (nombre: string) =>
  new RegExp(NOMBRE_MARCADO.source, 'i').test(nombre);

export function loSubio(nombre: string, firmante: Firmante): boolean {
  const secreto = clave();
  const partes = NOMBRE_MARCADO.exec(nombre);
  if (!secreto || !partes) return false;
  const [, base, marca, extension] = partes;
  return iguales(
    marca,
    calcular(secreto, 'subida', `${firmante}\n${base}${extension}`),
  );
}

// Registro: quien sube todavía no tiene identidad. Recibe además un código para
// ese archivo, que no forma parte de la dirección pública que se guarda.
export function codigoDeReclamo(nombre: string): string {
  return calcular(exigirClave(), 'reclamo', nombre);
}

export function reclamoValido(nombre: string, codigo: string): boolean {
  const secreto = clave();
  return !!secreto && iguales(codigo, calcular(secreto, 'reclamo', nombre));
}
