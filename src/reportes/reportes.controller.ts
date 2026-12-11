import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { ReportesService } from './reportes.service';
import {
  AreaDto,
  CrearReporteDto,
  DenunciarReporteDto,
  ModerarReporteDto,
} from './dto/reportes.dto';

interface RequestConUsuario {
  user: { id: number };
}

@Controller('reportes')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ReportesController {
  constructor(private reportes: ReportesService) {}

  @Get()
  listar(@Req() req: RequestConUsuario, @Query() area: AreaDto) {
    return this.reportes.listar(req.user.id, area);
  }

  @Post()
  crear(@Req() req: RequestConUsuario, @Body() dto: CrearReporteDto) {
    return this.reportes.crear(req.user.id, dto);
  }

  @Get('normas')
  normas(@Req() req: RequestConUsuario) {
    return this.reportes.normas(req.user.id);
  }

  @Post('normas')
  aceptarNormas(@Req() req: RequestConUsuario) {
    return this.reportes.aceptarNormas(req.user.id);
  }

  @Roles('admin')
  @Get('moderacion')
  cola() {
    return this.reportes.colaModeracion();
  }

  @Roles('admin')
  @Post('moderacion/:id')
  moderar(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ModerarReporteDto,
  ) {
    return this.reportes.moderar(req.user.id, id, dto);
  }

  @Roles('admin')
  @Get('moderacion/:id/autor')
  autor(@Req() req: RequestConUsuario, @Param('id', ParseIntPipe) id: number) {
    return this.reportes.autor(req.user.id, id);
  }

  @Roles('admin')
  @Get('moderacion/:id/historial')
  historial(@Param('id', ParseIntPipe) id: number) {
    return this.reportes.historial(id);
  }

  @Post(':id/confirmar')
  confirmar(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.reportes.confirmar(req.user.id, id);
  }

  @Post(':id/ya-no-esta')
  yaNoEsta(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.reportes.yaNoEsta(req.user.id, id);
  }

  @Post(':id/ocultar')
  ocultar(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.reportes.ocultarParaMi(req.user.id, id);
  }

  @Post(':id/denunciar')
  denunciar(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DenunciarReporteDto,
  ) {
    return this.reportes.denunciar(req.user.id, id, dto.motivo);
  }

  @Delete(':id')
  retirar(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.reportes.retirar(req.user.id, id);
  }
}
