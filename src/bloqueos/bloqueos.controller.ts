import {
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { BloqueosService } from './bloqueos.service';

interface RequestConUsuario {
  user: { id: number };
}

@Controller('bloqueos')
@UseGuards(JwtAuthGuard)
export class BloqueosController {
  constructor(private bloqueos: BloqueosService) {}

  // Personas que bloqueé (para la pantalla «Personas bloqueadas»).
  @Get()
  listar(@Req() req: RequestConUsuario) {
    return this.bloqueos.listar(req.user.id);
  }

  // Ids que no debo ver (los dos sentidos): el cliente los usa para filtrar lo
  // que llega en vivo por el chat. No revela quién bloqueó a quién.
  @Get('ocultos')
  ocultos(@Req() req: RequestConUsuario) {
    return this.bloqueos.ocultosPara(req.user.id);
  }

  @Post(':id')
  bloquear(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.bloqueos.bloquear(req.user.id, id);
  }

  @Delete(':id')
  desbloquear(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.bloqueos.desbloquear(req.user.id, id);
  }
}
