import { Module } from '@nestjs/common';
import { NotificacionesPushModule } from '../notificaciones-push/notificaciones-push.module';
import { RutasComunidadController } from './rutas-comunidad.controller';
import { RutasComunidadService } from './rutas-comunidad.service';

@Module({
  imports: [NotificacionesPushModule],
  controllers: [RutasComunidadController],
  providers: [RutasComunidadService],
})
export class RutasComunidadModule {}
