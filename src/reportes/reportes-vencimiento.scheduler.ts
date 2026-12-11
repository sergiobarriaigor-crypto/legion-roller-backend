import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ReportesService } from './reportes.service';

// Marca como archivados los reportes vencidos (nunca se borran).
@Injectable()
export class ReportesVencimientoScheduler {
  private readonly logger = new Logger(ReportesVencimientoScheduler.name);

  constructor(private reportes: ReportesService) {}

  @Cron(CronExpression.EVERY_HOUR)
  async archivar() {
    const cantidad = await this.reportes.archivarVencidos();
    if (cantidad > 0) {
      this.logger.log(`Reportes vencidos archivados: ${cantidad}`);
    }
    const fotos = await this.reportes.borrarFotosVencidas();
    if (fotos > 0) {
      this.logger.log(`Fotos de reportes borradas por plazo: ${fotos}`);
    }
  }
}
