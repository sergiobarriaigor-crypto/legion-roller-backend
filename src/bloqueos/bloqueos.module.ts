import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BloqueosController } from './bloqueos.controller';
import { BloqueosService } from './bloqueos.service';

// Global a propósito: lo usan posts, historias, chat, perfil y mapa para
// esconder el contenido de personas bloqueadas, sin tener que importarlo en
// cada módulo.
@Global()
@Module({
  imports: [AuthModule],
  controllers: [BloqueosController],
  providers: [BloqueosService],
  exports: [BloqueosService],
})
export class BloqueosModule {}
