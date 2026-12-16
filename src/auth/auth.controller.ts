import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { claveConexion } from '../uploads/limite-subidas';
import { AuthService } from './auth.service';
import { LimiteAcceso } from './limite-acceso';
import { LoginDto } from './dto/login.dto';
import { RegistroDto } from './dto/registro.dto';
import { AprobarSolicitudDto } from './dto/aprobar-solicitud.dto';
import { CambiarCategoriaDto } from './dto/cambiar-categoria.dto';
import { BloquearMiembroDto } from './dto/bloquear-miembro.dto';
import { CambiarClaveDto } from './dto/cambiar-clave.dto';
import { JwtAuthGuard } from './jwt-auth.guard';
import { RolesGuard } from './roles.guard';
import { Roles } from './roles.decorator';

@Controller('auth')
export class AuthController {
  constructor(
    private authService: AuthService,
    private limite: LimiteAcceso,
  ) {}

  @Post('login')
  async login(@Body() dto: LoginDto, @Req() req: Request) {
    const conexion = claveConexion(req);
    this.limite.intentoDeIngreso(dto.correo, conexion);
    try {
      const sesion = await this.authService.login(dto);
      this.limite.devolverIntento(dto.correo, conexion);
      return sesion;
    } catch (error) {
      // Solo cuenta como error la clave o el correo equivocados.
      if (!(error instanceof UnauthorizedException)) {
        this.limite.devolverIntento(dto.correo, conexion);
      }
      throw error;
    }
  }

  @Post('registro')
  registrar(@Body() dto: RegistroDto, @Req() req: Request) {
    this.limite.intentoDeRegistro(claveConexion(req));
    return this.authService.registrar(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  me(@Req() req: { user: unknown }) {
    return req.user;
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('solicitudes')
  solicitudesPendientes() {
    return this.authService.listarSolicitudesPendientes();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('miembros')
  miembros() {
    return this.authService.miembros();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('solicitudes/:id/aprobar')
  aprobar(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AprobarSolicitudDto,
  ) {
    return this.authService.aprobarSolicitud(id, dto.categoria);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('solicitudes/:id/rechazar')
  rechazar(@Param('id', ParseIntPipe) id: number) {
    return this.authService.rechazarSolicitud(id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('miembros/:id/categoria')
  cambiarCategoria(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CambiarCategoriaDto,
  ) {
    return this.authService.cambiarCategoria(id, dto.categoria);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('miembros/:id/bloquear')
  bloquear(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: BloquearMiembroDto,
  ) {
    return this.authService.bloquearMiembro(id, dto.dias, dto.motivo);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('miembros/:id/desbloquear')
  desbloquear(@Param('id', ParseIntPipe) id: number) {
    return this.authService.desbloquearMiembro(id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('miembros/:id/restablecer-clave')
  restablecerClave(@Param('id', ParseIntPipe) id: number) {
    return this.authService.restablecerClave(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('cambiar-clave')
  cambiarClave(
    @Req() req: { user: { id: number } },
    @Body() dto: CambiarClaveDto,
  ) {
    return this.authService.cambiarClaveTemporal(req.user.id, dto.claveNueva);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Delete('miembros/:id')
  eliminar(@Param('id', ParseIntPipe) id: number) {
    return this.authService.eliminarMiembro(id);
  }
}
