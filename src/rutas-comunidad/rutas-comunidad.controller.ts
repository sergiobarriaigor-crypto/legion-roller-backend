import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { RutasComunidadService } from './rutas-comunidad.service';
import {
  CrearRutaDto,
  DenunciarComentarioDto,
  DenunciarRutaDto,
  EditarRutaDto,
  ModerarComentarioDto,
  ResolverDenunciaDto,
  RevisarRutaDto,
  ValorarRutaDto,
} from './rutas-comunidad.dto';

interface RequestConUsuario {
  user: { id: number };
}

// Las rutas fijas (mias, admin, valoraciones) van antes que ":id".
@Controller('rutas-comunidad')
@UseGuards(JwtAuthGuard, RolesGuard)
export class RutasComunidadController {
  constructor(private rutas: RutasComunidadService) {}

  @Get()
  listar(@Req() req: RequestConUsuario) {
    return this.rutas.listar(req.user.id);
  }

  @Post()
  crear(@Req() req: RequestConUsuario, @Body() dto: CrearRutaDto) {
    return this.rutas.crear(req.user.id, dto);
  }

  @Get('mias')
  mias(@Req() req: RequestConUsuario) {
    return this.rutas.mias(req.user.id);
  }

  @Roles('admin')
  @Get('admin/cola')
  cola() {
    return this.rutas.cola();
  }

  @Roles('admin')
  @Post('admin/rutas/:id/revisar')
  revisar(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RevisarRutaDto,
  ) {
    return this.rutas.revisar(req.user.id, id, dto);
  }

  @Roles('admin')
  @Post('admin/valoraciones/:id/moderar')
  moderarComentario(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ModerarComentarioDto,
  ) {
    return this.rutas.moderarComentario(req.user.id, id, dto);
  }

  @Roles('admin')
  @Post('admin/denuncias/:id/resolver')
  resolverDenuncia(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResolverDenunciaDto,
  ) {
    return this.rutas.resolverDenuncia(req.user.id, id, dto.resolucion);
  }

  @Post('valoraciones/:id/denunciar')
  denunciarComentario(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DenunciarComentarioDto,
  ) {
    return this.rutas.denunciarComentario(req.user.id, id, dto.motivo);
  }

  @Get(':id')
  obtener(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.rutas.obtener(req.user.id, id);
  }

  @Put(':id')
  editar(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditarRutaDto,
  ) {
    return this.rutas.editar(req.user.id, id, dto);
  }

  @Post(':id/retirar')
  retirar(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.rutas.retirar(req.user.id, id);
  }

  @Put(':id/valoracion')
  valorar(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ValorarRutaDto,
  ) {
    return this.rutas.valorar(req.user.id, id, dto);
  }

  @Delete(':id/valoracion')
  quitarValoracion(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.rutas.quitarValoracion(req.user.id, id);
  }

  @Post(':id/favorito')
  agregarFavorito(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.rutas.favorito(req.user.id, id, true);
  }

  @Delete(':id/favorito')
  quitarFavorito(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.rutas.favorito(req.user.id, id, false);
  }

  @Post(':id/denunciar')
  denunciar(
    @Req() req: RequestConUsuario,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DenunciarRutaDto,
  ) {
    return this.rutas.denunciarRuta(req.user.id, id, dto.motivo);
  }
}
