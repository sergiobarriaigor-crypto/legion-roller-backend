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
import {
  DenunciarContenidoDto,
  DenunciarMensajeDto,
  ModerarMensajeDto,
} from './dto/convivencia.dto';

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

  // Publicación, comentario, historia o perfil de otra persona.
  @Post('denuncias/contenido')
  denunciarContenido(
    @Req() req: RequestConUsuario,
    @Body() dto: DenunciarContenidoDto,
  ) {
    return this.convivencia.denunciarContenido(req.user.id, dto);
  }

  @Roles('admin')
  @Get('moderacion')
  cola() {
    return this.convivencia.cola();
  }

  @Roles('admin')
  @Get('moderacion-contenido')
  colaContenido() {
    return this.convivencia.colaContenido();
  }

  @Roles('admin')
  @Post('moderacion-contenido/:tipo/:contenidoId')
  moderarContenido(
    @Req() req: RequestConUsuario,
    @Param('tipo') tipo: string,
    @Param('contenidoId', ParseIntPipe) contenidoId: number,
    @Body() dto: ModerarMensajeDto,
  ) {
    return this.convivencia.moderarContenido(
      req.user.id,
      tipo,
      contenidoId,
      dto,
    );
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
