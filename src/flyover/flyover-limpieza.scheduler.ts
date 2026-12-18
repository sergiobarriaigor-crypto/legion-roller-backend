import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { borrarArchivoSiNadieLoUsa } from '../common/archivos-en-uso';
import { FlyoverService } from './flyover.service';
import {
  DIAS_CONSERVAR_ERRORES,
  filtroVencidos,
  haceDias,
  MIN_PENDIENTE_SIN_COLA,
} from './flyover-reglas';

// Si un job queda "procesando" más de esto sin actualizarse, asumimos que el
// backend se reinició a mitad del proceso (Railway redeployando) y lo
// marcamos como error -- sin reencolar automáticamente, mejor que el usuario
// reintente desde la UI.
const MIN_JOB_ATASCADO = 10;

@Injectable()
export class FlyoverLimpiezaScheduler {
  private readonly logger = new Logger(FlyoverLimpiezaScheduler.name);

  constructor(
    private prisma: PrismaService,
    private flyoverService: FlyoverService,
  ) {}

  // Cada día: borra los videos listos que ya cumplieron su plazo (7 días; 15 los generados antes
  // de esta regla) y los registros de intentos fallidos con más de 3 días. Al vencer un video se
  // borra también su registro: así la pestaña 3D vuelve a ofrecer «Generar video 3D». Si el
  // archivo está en una publicación, se conserva (borrarArchivoSiNadieLoUsa lo comprueba).
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async purgarVideosVencidos() {
    const ahora = new Date();
    const vencidos = await this.prisma.videoFlyover.findMany({
      where: { estado: 'listo', ...filtroVencidos(ahora) },
      select: { id: true, videoUrl: true },
    });

    for (const v of vencidos) {
      await this.prisma.videoFlyover.delete({ where: { id: v.id } });
      await borrarArchivoSiNadieLoUsa(this.prisma, v.videoUrl);
    }
    if (vencidos.length > 0) {
      this.logger.log(
        `Video(s) flyover vencido(s) purgado(s): ${vencidos.length}`,
      );
    }

    // Intentos fallidos: no tienen archivo (videoUrl nulo), solo el registro.
    const errores = await this.prisma.videoFlyover.deleteMany({
      where: {
        estado: 'error',
        videoUrl: null,
        actualizadoEn: { lt: haceDias(ahora, DIAS_CONSERVAR_ERRORES) },
      },
    });
    if (errores.count > 0) {
      this.logger.log(
        `Registro(s) flyover con error borrado(s): ${errores.count}`,
      );
    }
  }

  @Cron(CronExpression.EVERY_10_MINUTES)
  async recuperarJobsAtascados() {
    const limite = new Date(Date.now() - MIN_JOB_ATASCADO * 60 * 1000);
    const atascados = await this.prisma.videoFlyover.findMany({
      where: { estado: 'procesando', actualizadoEn: { lt: limite } },
      select: { id: true },
    });

    for (const job of atascados) {
      await this.prisma.videoFlyover.update({
        where: { id: job.id },
        data: {
          estado: 'error',
          errorMsg: 'Proceso interrumpido (reinicio del servidor)',
        },
      });
    }

    if (atascados.length > 0) {
      this.logger.warn(
        `Job(s) flyover atascado(s) recuperado(s): ${atascados.length}`,
      );
    }

    // «Pendiente» que ya no está en la cola en memoria: se perdió en un reinicio y nunca
    // se va a procesar. Los que sí están esperando su turno en la cola no se tocan.
    const pendientes = await this.prisma.videoFlyover.findMany({
      where: {
        estado: 'pendiente',
        createdAt: {
          lt: new Date(Date.now() - MIN_PENDIENTE_SIN_COLA * 60 * 1000),
        },
      },
      select: { id: true },
    });
    const perdidos = pendientes.filter(
      (p) => !this.flyoverService.estaEnCola(p.id),
    );
    for (const p of perdidos) {
      await this.prisma.videoFlyover.update({
        where: { id: p.id },
        data: {
          estado: 'error',
          errorMsg: 'El pedido se perdió (reinicio del servidor)',
        },
      });
    }
    if (perdidos.length > 0) {
      this.logger.warn(
        `Pedido(s) flyover perdido(s) marcado(s) con error: ${perdidos.length}`,
      );
    }
  }
}
