import { Module } from '@nestjs/common';
import { NotificacionesPushModule } from '../notificaciones-push/notificaciones-push.module';
import { ReportesController } from './reportes.controller';
import { ReportesService } from './reportes.service';
import { ReportesVencimientoScheduler } from './reportes-vencimiento.scheduler';

@Module({
  imports: [NotificacionesPushModule],
  controllers: [ReportesController],
  providers: [ReportesService, ReportesVencimientoScheduler],
})
export class ReportesModule {}
