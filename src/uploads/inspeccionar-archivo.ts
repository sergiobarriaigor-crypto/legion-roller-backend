import {
  inspeccionarOle,
  inspeccionarOoxml,
  inspeccionarPdf,
} from './inspeccion-documentos';
import {
  contieneCodigo,
  detectarMedio,
  type Detectado,
} from './inspeccion-medios';
import { ArchivoNoPermitido, MENSAJE_FORMATO } from './tipos-permitidos';

const FIRMA_OLE = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const FIRMA_ZIP = Buffer.from('504b0304', 'hex');

// Decide qué es un archivo mirando solo su contenido. Todo lo que no coincide
// con un formato permitido (HTML, SVG, scripts, ejecutables...) se rechaza.
export async function inspeccionarArchivo(d: Buffer): Promise<Detectado> {
  try {
    if (d.subarray(0, 5).toString('latin1') === '%PDF-') {
      return await inspeccionarPdf(d);
    }
    if (d.subarray(0, 8).equals(FIRMA_OLE)) return inspeccionarOle(d);
    if (d.subarray(0, 4).equals(FIRMA_ZIP)) return await inspeccionarOoxml(d);

    const medio = detectarMedio(d);
    if (!medio || contieneCodigo(d)) {
      throw new ArchivoNoPermitido(MENSAJE_FORMATO);
    }
    return medio;
  } catch (error) {
    if (error instanceof ArchivoNoPermitido) throw error;
    // Un archivo mal formado puede apuntar fuera de sus propios límites.
    throw new ArchivoNoPermitido(MENSAJE_FORMATO);
  }
}
