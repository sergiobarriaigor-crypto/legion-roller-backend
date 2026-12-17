import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { ConvivenciaService } from './convivencia.service';
import { DenunciarMensajeDto, ModerarMensajeDto } from './dto/convivencia.dto';

interface RequestConUsuario {
  user: { id: number };
}

@Controller('convivencia')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ConvivenciaController {
  constructor(private convivencia: ConvivenciaService) {}

  // Normas aceptadas y advertencia por confirmar de quien consulta.
  @Get('estado')
  estado(@Req() req: RequestConUsuario) {
    return this.convivencia.estado(req.user.id);
  }

  @Post('normas')
  aceptarNormas(@Req() req: RequestConUsuario) {
    return this.convivencia.aceptarNormas(req.user.id);
  }

  @Post('advertencias/:id/vista')
  advertenciaVista(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.convivencia.marcarAdvertenciaVista(req.user.id, id);
  }

  @Post('denuncias')
  denunciar(@Req() req: RequestConUsuario, @Body() dto: DenunciarMensajeDto) {
    return this.convivencia.denunciar(req.user.id, dto);
  }

  @Roles('admin')
  @Get('moderacion')
  cola() {
    return this.convivencia.cola();
  }

  @Roles('admin')
  @Post('moderacion/:mensajeId')
  moderar(
    @Req() req: RequestConUsuario,
    @Param('mensajeId', ParseIntPipe) mensajeId: number,
    @Body() dto: ModerarMensajeDto,
  ) {
    return this.convivencia.moderar(req.user.id, mensajeId, dto);
  }

  @Roles('admin')
  @Get('historial/:miembroId')
  historial(@Param('miembroId', ParseIntPipe) miembroId: number) {
    return this.convivencia.historial(miembroId);
  }
}
