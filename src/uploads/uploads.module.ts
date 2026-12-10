import {
  Injectable,
  Logger,
  Module,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { recuperarArchivosApartados } from '../common/archivos-en-uso';
import { PrismaService } from '../prisma/prisma.service';
import { LimiteSubidas } from './limite-subidas';
import { UploadsController } from './uploads.controller';

// SEG-12 · Recupera los archivos que un proceso dejó "apartados" al morir en
// medio de un borrado. Cada instancia lo hace por su cuenta, a intervalos (no
// depende de un reinicio); entre instancias se coordinan con el mismo cerrojo
// de PostgreSQL, así que no se pisan. Ver recuperarArchivosApartados.
@Injectable()
export class RecuperacionDeArchivos implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('RecuperacionDeArchivos');
  private intervalo?: NodeJS.Timeout;
  private primera?: NodeJS.Timeout;
  private enCurso = false;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    // En pruebas se controla a mano (iniciar/barrer).
    if (process.env.NODE_ENV === 'test') return;
    // Revisa cada 30 s lo apartado hace más de 35 s (más que la transacción máxima de 30 s).
    this.iniciar(30_000, 35_000);
  }

  iniciar(intervaloMs: number, graciaMs: number, primeraMs = 15_000) {
    this.detener();
    this.primera = setTimeout(() => void this.barrer(graciaMs), primeraMs);
    this.intervalo = setInterval(() => void this.barrer(graciaMs), intervaloMs);
    this.primera.unref();
    this.intervalo.unref();
  }

  async barrer(graciaMs: number) {
    if (this.enCurso) return;
    this.enCurso = true;
    try {
      await recuperarArchivosApartados(this.prisma, { graciaMs });
    } catch (e) {
      this.logger.warn(`Barrido sin completar: ${(e as Error)?.name}`);
    } finally {
      this.enCurso = false;
    }
  }

  detener() {
    clearTimeout(this.primera);
    clearInterval(this.intervalo);
  }

  onModuleDestroy() {
    this.detener();
  }
}

@Module({
  controllers: [UploadsController],
  providers: [LimiteSubidas, RecuperacionDeArchivos],
})
export class UploadsModule {}
