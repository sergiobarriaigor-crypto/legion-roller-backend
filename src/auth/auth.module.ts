import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtStrategy } from './jwt.strategy';
import { LimiteAcceso } from './limite-acceso';
import { CuentaController } from '../cuenta/cuenta.controller';
import { CuentaService } from '../cuenta/cuenta.service';

@Module({
  imports: [
    PassportModule,
    JwtModule.register({
      secret: process.env.JWT_SECRET ?? 'dev-secret-cambiar-en-produccion',
      signOptions: { expiresIn: '30d' },
    }),
  ],
  controllers: [AuthController, CuentaController],
  providers: [AuthService, JwtStrategy, LimiteAcceso, CuentaService],
  // La moderación del chat grupal reutiliza el bloqueo y la eliminación de cuentas.
  exports: [AuthService],
})
export class AuthModule {}
