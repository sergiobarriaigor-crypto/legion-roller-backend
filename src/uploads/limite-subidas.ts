import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';

const MB = 1024 * 1024;
const HORA = 60 * 60 * 1000;
const DIA = 24 * HORA;

export const LIMITES = {
  registro: { intentosPorHora: 10, maximoBytes: 1 * MB },
  // En vez de un tope global de intentos (que cualquiera podría agotar para
  // impedir registros), si entra mucho volumen anónimo solo se aprietan los
  // límites: la foto real del registro (260x260) sigue pasando.
  saturacion: {
    // Sobre las últimas 24 h: así no basta esperar una hora para repetir.
    bytesPorDia: 20 * MB,
    intentosPorHora: 2,
    maximoBytes: 200 * 1024,
  },
  // Última barrera para el disco.
  anonimoBytesPorDia: 200 * MB,
  miembro: { intentosPorHora: 120, bytesPorHora: 500 * MB },
};

interface Consumo {
  momento: number;
  bytes: number;
}

// Contadores en memoria: alcanzan mientras el backend tenga una sola réplica y
// se reinician con cada despliegue.
@Injectable()
export class LimiteSubidas {
  private intentos = new Map<string, number[]>();
  private anonimo: Consumo[] = [];
  private porMiembro = new Map<number, Consumo[]>();

  private sumar(lista: Consumo[], desde: number) {
    return lista.reduce((t, c) => (c.momento > desde ? t + c.bytes : t), 0);
  }

  saturado(): boolean {
    const usado = this.sumar(this.anonimo, Date.now() - DIA);
    return usado >= LIMITES.saturacion.bytesPorDia;
  }

  maximoRegistro(): number {
    return this.saturado()
      ? LIMITES.saturacion.maximoBytes
      : LIMITES.registro.maximoBytes;
  }

  // Devuelve null si se permite, o los segundos que hay que esperar.
  private intento(clave: string, maximo: number): number | null {
    const ahora = Date.now();
    if (this.intentos.size > 5000) {
      for (const [k, v] of this.intentos) {
        if (v[v.length - 1] <= ahora - HORA) this.intentos.delete(k);
      }
    }
    const recientes = (this.intentos.get(clave) ?? []).filter(
      (t) => t > ahora - HORA,
    );
    this.intentos.set(clave, recientes);
    if (recientes.length >= maximo) {
      const libera = recientes[recientes.length - maximo] + HORA;
      return Math.ceil((libera - ahora) / 1000);
    }
    recientes.push(ahora);
    return null;
  }

  intentoRegistro(conexion: string): number | null {
    const hoy = this.sumar(this.anonimo, Date.now() - DIA);
    if (hoy >= LIMITES.anonimoBytesPorDia) return HORA / 1000;
    const maximo = this.saturado()
      ? LIMITES.saturacion.intentosPorHora
      : LIMITES.registro.intentosPorHora;
    return this.intento(`registro:${conexion}`, maximo);
  }

  intentoMiembro(id: number): number | null {
    const usado = this.sumar(this.porMiembro.get(id) ?? [], Date.now() - HORA);
    if (usado >= LIMITES.miembro.bytesPorHora) return HORA / 1000;
    return this.intento(`miembro:${id}`, LIMITES.miembro.intentosPorHora);
  }

  aceptadoRegistro(bytes: number) {
    const ahora = Date.now();
    this.anonimo = this.anonimo.filter((c) => c.momento > ahora - DIA);
    this.anonimo.push({ momento: ahora, bytes });
  }

  aceptadoMiembro(id: number, bytes: number) {
    const ahora = Date.now();
    const recientes = (this.porMiembro.get(id) ?? []).filter(
      (c) => c.momento > ahora - HORA,
    );
    recientes.push({ momento: ahora, bytes });
    this.porMiembro.set(id, recientes);
  }
}

// Identifica la conexión para el límite anónimo.
export function claveConexion(req: Request): string {
  // En Railway la IP del visitante llega en X-Real-IP (documentado). Fuera de
  // Railway esa cabecera la podría inventar cualquiera, así que se ignora.
  const enRailway = !!process.env.RAILWAY_PROJECT_ID;
  const real = enRailway ? req.headers['x-real-ip'] : undefined;
  let ip =
    (typeof real === 'string' && real.trim()) ||
    req.ip ||
    req.socket.remoteAddress ||
    'desconocida';
  ip = ip.replace(/^::ffff:(?=\d+\.)/i, '');
  if (!ip.includes(':')) return ip;
  // IPv6: un mismo cliente dispone de un bloque /64 completo.
  const [antes, despues] = ip.split('::');
  const inicio = antes ? antes.split(':') : [];
  const final = despues ? despues.split(':') : [];
  const ceros = Array<string>(
    Math.max(0, 8 - inicio.length - final.length),
  ).fill('0');
  return [...inicio, ...(despues === undefined ? [] : ceros), ...final]
    .slice(0, 4)
    .map((g) => parseInt(g || '0', 16).toString(16))
    .join(':');
}

function frenar(context: ExecutionContext, esperaSeg: number | null) {
  if (esperaSeg === null) return true;
  context
    .switchToHttp()
    .getResponse<Response>()
    .setHeader('Retry-After', String(esperaSeg));
  const minutos = Math.max(1, Math.ceil(esperaSeg / 60));
  throw new HttpException(
    `Se subieron demasiados archivos. Intenta de nuevo en ${minutos} min.`,
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

// Los guards corren antes de recibir el archivo: lo bloqueado no toca el disco.
@Injectable()
export class LimiteRegistroGuard implements CanActivate {
  constructor(private readonly limites: LimiteSubidas) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    return frenar(context, this.limites.intentoRegistro(claveConexion(req)));
  }
}

// Va siempre después de JwtAuthGuard, que deja el miembro en req.user.
@Injectable()
export class LimiteMiembroGuard implements CanActivate {
  constructor(private readonly limites: LimiteSubidas) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ user: { id: number } }>();
    return frenar(context, this.limites.intentoMiembro(req.user.id));
  }
}
