import { Module } from '@nestjs/common';
import { NotificacionesPushModule } from '../notificaciones-push/notificaciones-push.module';
import { RutasComunidadController } from './rutas-comunidad.controller';
import { RutasComunidadLimpiezaScheduler } from './rutas-comunidad-limpieza.scheduler';
import { RutasComunidadService } from './rutas-comunidad.service';

@Module({
  imports: [NotificacionesPushModule],
  controllers: [RutasComunidadController],
  providers: [RutasComunidadService, RutasComunidadLimpiezaScheduler],
})
export class RutasComunidadModule {}
