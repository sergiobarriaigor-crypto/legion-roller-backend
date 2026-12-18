import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ChatModule } from '../chat/chat.module';
import { HistoriasModule } from '../historias/historias.module';
import { NotificacionesPushModule } from '../notificaciones-push/notificaciones-push.module';
import { PostsModule } from '../posts/posts.module';
import { ConvivenciaController } from './convivencia.controller';
import { ConvivenciaService } from './convivencia.service';

@Module({
  imports: [
    AuthModule,
    ChatModule,
    HistoriasModule,
    NotificacionesPushModule,
    PostsModule,
  ],
  controllers: [ConvivenciaController],
  providers: [ConvivenciaService],
})
export class ConvivenciaModule {}
