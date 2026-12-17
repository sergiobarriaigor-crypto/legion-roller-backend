import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ChatModule } from '../chat/chat.module';
import { NotificacionesPushModule } from '../notificaciones-push/notificaciones-push.module';
import { ConvivenciaController } from './convivencia.controller';
import { ConvivenciaService } from './convivencia.service';

@Module({
  imports: [AuthModule, ChatModule, NotificacionesPushModule],
  controllers: [ConvivenciaController],
  providers: [ConvivenciaService],
})
export class ConvivenciaModule {}
