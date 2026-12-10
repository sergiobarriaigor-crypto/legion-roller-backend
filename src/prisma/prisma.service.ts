import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import type { Socket } from 'node:net';
import { PrismaClient } from '../../generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

// H-42: sin plazos, una consulta sobre una conexión muerta espera para siempre.
// Se exportan para poder comprobarlos en las pruebas.
export const plazosDeBaseDeDatos = {
  // Silencio máximo mientras se espera una respuesta de PostgreSQL.
  sinRespuestaMs: 20_000,
  // Máximo para obtener una conexión (abrirla o recibirla del pool).
  conexionMs: 10_000,
  // PostgreSQL cierra la sesión que quede en una transacción sin hacer nada.
  // Se pide por cada conexión de la aplicación: no cambia el servidor.
  transaccionInactivaMs: 40_000,
};

interface ConexionPg {
  stream: Socket;
  prependListener(evento: 'readyForQuery', alQuedarLista: () => void): void;
}

// El plazo cuenta SOLO mientras se espera una respuesta: se arma al enviar y se
// desarma cuando PostgreSQL queda listo. Una transacción que no espera nada (por
// ejemplo, mientras se copia un video) no se toca.
function vigilarRespuestas(cliente: unknown): void {
  const { connection } = cliente as { connection: ConexionPg };
  const flujo = connection.stream;
  flujo.on('timeout', () =>
    flujo.destroy(
      Object.assign(new Error('Sin respuesta de PostgreSQL'), {
        code: 'ETIMEDOUT',
        syscall: 'read',
        errno: -110,
      }),
    ),
  );
  // Antes que el propio cliente, que al recibirlo envía la consulta siguiente.
  connection.prependListener('readyForQuery', () => flujo.setTimeout(0));
  const salida = flujo as unknown as { write: (...a: unknown[]) => boolean };
  const escribir = salida.write;
  salida.write = (...a) => {
    flujo.setTimeout(plazosDeBaseDeDatos.sinRespuestaMs);
    return Reflect.apply(escribir, flujo, a);
  };
}

// Fase 12: Postgres en producción (Railway) vía el adapter oficial de Prisma
// (obligatorio desde Prisma 7, ya no basta con una URL en el datasource).
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor() {
    const configuracion = {
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: plazosDeBaseDeDatos.conexionMs,
      idle_in_transaction_session_timeout:
        plazosDeBaseDeDatos.transaccionInactivaMs,
      onConnect: vigilarRespuestas,
    };
    super({ adapter: new PrismaPg(configuracion) });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
