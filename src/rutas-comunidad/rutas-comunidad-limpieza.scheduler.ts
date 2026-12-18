import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { RutasComunidadService } from './rutas-comunidad.service';

// Cierra las denuncias de las rutas que su autor retiró hace más de 3 días (nada se borra).
@Injectable()
export class RutasComunidadLimpiezaScheduler {
  private readonly logger = new Logger(RutasComunidadLimpiezaScheduler.name);

  constructor(private rutas: RutasComunidadService) {}

  @Cron(CronExpression.EVERY_HOUR)
  async cerrarDenuncias() {
    const cantidad = await this.rutas.cerrarDenunciasDeRutasRetiradas();
    if (cantidad > 0) {
      this.logger.log(
        `Denuncias de rutas retiradas por su autor cerradas: ${cantidad}`,
      );
    }
  }
}
