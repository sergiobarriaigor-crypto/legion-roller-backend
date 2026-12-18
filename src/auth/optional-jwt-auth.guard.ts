import { ExecutionContext, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

// Igual que JwtAuthGuard pero sin rechazar: con sesión válida deja `req.user`;
// sin sesión (o con una vencida) deja pasar la petición como anónima. Sirve
// para listados públicos que, si se sabe quién mira, esconden lo bloqueado.
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  canActivate(context: ExecutionContext) {
    return super.canActivate(context);
  }

  handleRequest<TUser = { id: number }>(
    _err: unknown,
    user: TUser | false,
  ): TUser {
    return (user || null) as TUser;
  }
}
