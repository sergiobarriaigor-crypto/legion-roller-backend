import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { LimiteAcceso } from '../auth/limite-acceso';
import { claveConexion } from '../uploads/limite-subidas';
import { ClaveIncorrectaException, CuentaService } from './cuenta.service';
import { EliminarCuentaDto } from './dto/eliminar-cuenta.dto';

@Controller('cuenta')
export class CuentaController {
  constructor(
    private cuenta: CuentaService,
    private limite: LimiteAcceso,
  ) {}

  // La persona elimina su propia cuenta: pide la contraseña (aunque tenga la
  // sesión abierta) y los intentos fallidos se frenan como en el ingreso.
  @UseGuards(JwtAuthGuard)
  @Post('eliminar')
  async eliminar(
    @Req() req: Request & { user: { id: number } },
    @Body() dto: EliminarCuentaDto,
  ) {
    const conexion = claveConexion(req);
    const clave = `eliminar-cuenta:${req.user.id}`;
    this.limite.intentoDeIngreso(clave, conexion);
    try {
      const r = await this.cuenta.eliminarConClave(
        req.user.id,
        dto.clave,
        dto.borrarContenido,
      );
      this.limite.devolverIntento(clave, conexion);
      return r;
    } catch (error) {
      // Solo cuenta como error la contraseña equivocada.
      if (!(error instanceof ClaveIncorrectaException)) {
        this.limite.devolverIntento(clave, conexion);
      }
      throw error;
    }
  }
}
