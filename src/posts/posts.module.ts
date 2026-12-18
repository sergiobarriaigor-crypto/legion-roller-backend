import { Module } from '@nestjs/common';
import { ChatModule } from '../chat/chat.module';
import { NotificacionesPushModule } from '../notificaciones-push/notificaciones-push.module';
import { PostsController } from './posts.controller';
import { PostsService } from './posts.service';
import { PostsLimpiezaScheduler } from './posts-limpieza.scheduler';

@Module({
  imports: [ChatModule, NotificacionesPushModule],
  controllers: [PostsController],
  providers: [PostsService, PostsLimpiezaScheduler],
  // ConvivenciaModule lo usa para ocultar una publicación denunciada.
  exports: [PostsService],
})
export class PostsModule {}
