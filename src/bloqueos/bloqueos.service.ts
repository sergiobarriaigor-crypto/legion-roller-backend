import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

// Bloqueo entre integrantes. Lo decide cada persona (no el Admin) y vale en los
// dos sentidos: quien bloquea no ve a la otra y la otra no ve a quien bloqueó,
// ni pueden escribirse por chat privado. La persona bloqueada no recibe aviso.
@Injectable()
export class BloqueosService {
  constructor(private prisma: PrismaService) {}

  // Ids de las personas que `miembroId` no debe ver ni contactar: las que
  // bloqueó y las que lo bloquearon a él. Devuelve [] cuando no hay ninguna
  // (el caso normal), para poder usarlo directo en `notIn`.
  async ocultosPara(miembroId: number | undefined | null): Promise<number[]> {
    if (!miembroId) return [];
    const filas = await this.prisma.bloqueoUsuario.findMany({
      where: {
        OR: [{ bloqueadorId: miembroId }, { bloqueadoId: miembroId }],
      },
      select: { bloqueadorId: true, bloqueadoId: true },
    });
    const ids = new Set<number>();
    for (const f of filas) {
      ids.add(f.bloqueadorId === miembroId ? f.bloqueadoId : f.bloqueadorId);
    }
    return [...ids];
  }

  // ¿Hay un bloqueo, en cualquier sentido, entre estas dos personas?
  async hayBloqueoEntre(a: number, b: number): Promise<boolean> {
    const fila = await this.prisma.bloqueoUsuario.findFirst({
      where: {
        OR: [
          { bloqueadorId: a, bloqueadoId: b },
          { bloqueadorId: b, bloqueadoId: a },
        ],
      },
      select: { id: true },
    });
    return !!fila;
  }

  async bloquear(miembroId: number, otroId: number) {
    if (miembroId === otroId) {
      throw new BadRequestException('No puedes bloquearte a ti mismo.');
    }
    const [yo, otro] = await Promise.all([
      this.prisma.miembro.findUnique({
        where: { id: miembroId },
        select: { rol: true },
      }),
      this.prisma.miembro.findUnique({
        where: { id: otroId },
        select: { rol: true, eliminadoEn: true },
      }),
    ]);
    if (!otro || otro.eliminadoEn) {
      throw new NotFoundException('Persona no encontrada.');
    }
    // El Admin modera: no se bloquea ni bloquea (para eso están la denuncia y
    // las sanciones), así nadie queda sin recibir los avisos oficiales.
    if (otro.rol === 'admin' || yo?.rol === 'admin') {
      throw new ForbiddenException(
        'No se puede bloquear a un administrador. Puedes denunciarlo.',
      );
    }
    await this.prisma.bloqueoUsuario.createMany({
      data: { bloqueadorId: miembroId, bloqueadoId: otroId },
      skipDuplicates: true,
    });
    return { ok: true };
  }

  async desbloquear(miembroId: number, otroId: number) {
    await this.prisma.bloqueoUsuario.deleteMany({
      where: { bloqueadorId: miembroId, bloqueadoId: otroId },
    });
    return { ok: true };
  }

  // Solo las personas que YO bloqueé (no quienes me bloquearon: eso no se ve).
  async listar(miembroId: number) {
    const filas = await this.prisma.bloqueoUsuario.findMany({
      where: { bloqueadorId: miembroId },
      orderBy: { creadoEn: 'desc' },
    });
    if (filas.length === 0) return [];
    const personas = await this.prisma.miembro.findMany({
      where: { id: { in: filas.map((f) => f.bloqueadoId) } },
      select: { id: true, nombre: true, fotoUrl: true },
    });
    const porId = new Map(personas.map((p) => [p.id, p]));
    return filas.flatMap((f) => {
      const p = porId.get(f.bloqueadoId);
      if (!p) return [];
      return [
        {
          id: p.id,
          nombre: p.nombre,
          fotoUrl: p.fotoUrl,
          bloqueadoEn: f.creadoEn,
        },
      ];
    });
  }
}
