import { ForbiddenException, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));

import {
  ClaveIncorrectaException,
  CuentaService,
  direccionesGuardadas,
} from './cuenta.service';

describe('direccionesGuardadas', () => {
  it('lee una dirección simple', () => {
    expect(direccionesGuardadas('/uploads/a.jpg')).toEqual(['/uploads/a.jpg']);
  });

  it('lee una lista JSON de direcciones y de {url}', () => {
    expect(direccionesGuardadas('["/uploads/a.jpg","/uploads/b.jpg"]')).toEqual(
      ['/uploads/a.jpg', '/uploads/b.jpg'],
    );
    expect(direccionesGuardadas('[{"url":"/uploads/c.jpg"},{"x":1}]')).toEqual([
      '/uploads/c.jpg',
    ]);
  });

  it('ignora vacíos y JSON roto', () => {
    expect(direccionesGuardadas(null)).toEqual([]);
    expect(direccionesGuardadas('')).toEqual([]);
    expect(direccionesGuardadas('[roto')).toEqual([]);
    expect(direccionesGuardadas('{"a":1}')).toEqual([]);
  });
});

describe('CuentaService.eliminarConClave', () => {
  function servicio(miembro: Record<string, unknown> | null) {
    const prisma = {
      miembro: { findUnique: jest.fn().mockResolvedValue(miembro) },
    };
    const svc = new CuentaService(prisma as never);
    const eliminar = jest.spyOn(svc, 'eliminar').mockResolvedValue(undefined);
    return { svc, eliminar };
  }
  const hash = bcrypt.hashSync('Clave1234', 4);

  it('con la clave correcta elimina y pasa la elección de contenido', async () => {
    const { svc, eliminar } = servicio({
      id: 5,
      rol: 'miembro',
      passwordHash: hash,
      eliminadoEn: null,
    });
    await expect(svc.eliminarConClave(5, 'Clave1234', true)).resolves.toEqual({
      mensaje: 'Cuenta eliminada',
    });
    expect(eliminar).toHaveBeenCalledWith(5, { borrarContenido: true });
  });

  it('con la clave incorrecta no elimina nada', async () => {
    const { svc, eliminar } = servicio({
      id: 5,
      rol: 'miembro',
      passwordHash: hash,
      eliminadoEn: null,
    });
    await expect(svc.eliminarConClave(5, 'otra', false)).rejects.toBeInstanceOf(
      ClaveIncorrectaException,
    );
    expect(eliminar).not.toHaveBeenCalled();
  });

  it('una cuenta de administración no se puede eliminar', async () => {
    const { svc, eliminar } = servicio({
      id: 4,
      rol: 'admin',
      passwordHash: hash,
      eliminadoEn: null,
    });
    await expect(
      svc.eliminarConClave(4, 'Clave1234', false),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(eliminar).not.toHaveBeenCalled();
  });

  it('una cuenta inexistente o ya eliminada da error', async () => {
    const a = servicio(null);
    await expect(
      a.svc.eliminarConClave(9, 'Clave1234', false),
    ).rejects.toBeInstanceOf(NotFoundException);
    const b = servicio({
      id: 9,
      rol: 'miembro',
      passwordHash: hash,
      eliminadoEn: new Date(),
    });
    await expect(
      b.svc.eliminarConClave(9, 'Clave1234', false),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
