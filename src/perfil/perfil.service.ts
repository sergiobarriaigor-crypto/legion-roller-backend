import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BloqueosService } from '../bloqueos/bloqueos.service';
import type { Miembro } from '../../generated/prisma/client';
import {
  borrarArchivoSiNadieLoUsa,
  publicarConArchivos,
} from '../common/archivos-en-uso';

const HORAS_ESTADO = 8;
const DIAS_VIGENCIA_RECO = 30;
const MAX_FOTOS_GALERIA = 9;

// Catálogo de claves válidas — debe reflejar CATALOGO_TECNICAS del frontend
// (frontend/src/lib/perfil.ts), que además guarda categoría + etiqueta de
// cada una. Acá solo se valida la clave, no hace falta duplicar las categorías.
const TECNICAS_VALIDAS = [
  'cuna',
  't',
  'soul',
  'power_slide',
  'magic_slide',
  'parallel_slide',
  'contra',
  'salto_frente',
  '180',
  'fakie_180',
  '360',
  'fakie_plano',
  'downhill_fakie',
];

@Injectable()
export class PerfilService {
  constructor(
    private prisma: PrismaService,
    private bloqueos: BloqueosService,
  ) {}

  // Perfil de otra persona: si hay un bloqueo entre ambas (en cualquier sentido)
  // se responde como si no existiera, sin revelar quién bloqueó a quién.
  async perfilVisible(miembroId: number, miembroIdActual: number) {
    if (
      miembroId !== miembroIdActual &&
      (await this.bloqueos.hayBloqueoEntre(miembroId, miembroIdActual))
    ) {
      throw new NotFoundException('Esta persona no está disponible.');
    }
    return this.perfilPublico(miembroId);
  }

  // Ajuste: los stats ya no se recalculan en vivo sumando Recorrido — se leen
  // directo de los contadores permanentes del Miembro (ver
  // mapa.service.ts guardarRecorrido, que los incrementa una sola vez al
  // terminar cada actividad y nunca los decrementa). Recibe el `miembro` ya
  // obtenido por el llamador para no repetir la query.
  private async calcularStats(miembro: Miembro) {
    // "asistencias" y "eventos" ya no cuentan el RSVP en sí (eso solo es
    // intención de ir), sino la asistencia confirmada: por GPS/ruta para
    // rodadas (AsistenciaRodada, ver mapa.service.ts) y por las reglas de
    // publicaciones.service.ts confirmarAsistenciaEvento para eventos
    // (AsistenciaEvento).
    const asistencias = await this.prisma.asistenciaRodada.count({
      where: { miembroId: miembro.id },
    });
    const eventos = await this.prisma.asistenciaEvento.count({
      where: { miembroId: miembro.id },
    });

    return {
      kmOficiales: Math.round(miembro.kmOficialesAcumulados * 100) / 100,
      kmTotales: Math.round(miembro.kmTotalesAcumulados * 100) / 100,
      numRutas: miembro.numRutasAcumuladas,
      asistencias,
      eventos,
      duracionMinutos: Math.round(miembro.duracionSegAcumulada / 60),
    };
  }

  private estadoVigente(miembro: {
    estadoTexto: string | null;
    estadoSetAt: Date | null;
  }) {
    if (!miembro.estadoTexto || !miembro.estadoSetAt) return null;
    const expiraEn =
      miembro.estadoSetAt.getTime() + HORAS_ESTADO * 60 * 60 * 1000;
    if (Date.now() > expiraEn) return null;
    return { texto: miembro.estadoTexto, setAt: miembro.estadoSetAt };
  }

  async perfilPublico(miembroId: number) {
    const miembro = await this.obtenerOFallar(miembroId);
    const stats = await this.calcularStats(miembro);
    const tecnicas = await this.prisma.miembroTecnica.findMany({
      where: { miembroId },
      select: { tecnica: true },
    });

    return {
      id: miembro.id,
      nombre: miembro.nombre,
      ciudad: miembro.ciudad,
      rol: miembro.rol,
      fotoUrl: miembro.fotoUrl,
      stats,
      mejorDistanciaRuta: miembro.mejorDistanciaRuta,
      tecnicas: tecnicas.map((t) => t.tecnica),
      estado: this.estadoVigente(miembro),
    };
  }

  async miPerfil(miembroId: number) {
    const publico = await this.perfilPublico(miembroId);
    const miembro = await this.obtenerOFallar(miembroId);
    const limite = new Date(
      Date.now() - DIAS_VIGENCIA_RECO * 24 * 60 * 60 * 1000,
    );

    const reconocimientos = await this.prisma.reconocimientoRecibido.findMany({
      where: { paraId: miembroId, createdAt: { gte: limite } },
      orderBy: { createdAt: 'desc' },
      include: { de: { select: { nombre: true, fotoUrl: true } } },
    });

    await this.prisma.reconocimientoRecibido.updateMany({
      where: { paraId: miembroId, leida: false },
      data: { leida: true },
    });

    return {
      ...publico,
      modoOculto: miembro.modoOculto,
      reconocimientos: reconocimientos.map((r) => ({
        id: r.id,
        deNombre: r.de.nombre,
        deFotoUrl: r.de.fotoUrl,
        texto: r.texto,
        createdAt: r.createdAt,
        leida: r.leida,
      })),
    };
  }

  async setModoOculto(miembroId: number, activo: boolean) {
    await this.prisma.miembro.update({
      where: { id: miembroId },
      data: { modoOculto: activo },
    });
    return { modoOculto: activo };
  }

  async toggleTecnica(miembroId: number, tecnica: string) {
    if (!TECNICAS_VALIDAS.includes(tecnica)) {
      throw new BadRequestException('Técnica no válida');
    }
    await this.obtenerOFallar(miembroId);

    const existente = await this.prisma.miembroTecnica.findUnique({
      where: { miembroId_tecnica: { miembroId, tecnica } },
    });

    if (existente) {
      await this.prisma.miembroTecnica.delete({ where: { id: existente.id } });
    } else {
      await this.prisma.miembroTecnica.create({ data: { miembroId, tecnica } });
    }

    return { tecnica, activo: !existente };
  }

  async setEstado(miembroId: number, texto: string) {
    await this.prisma.miembro.update({
      where: { id: miembroId },
      data: { estadoTexto: texto, estadoSetAt: new Date() },
    });
    return { texto, setAt: new Date() };
  }

  async limpiarEstado(miembroId: number) {
    await this.prisma.miembro.update({
      where: { id: miembroId },
      data: { estadoTexto: null, estadoSetAt: null },
    });
    return { mensaje: 'Estado eliminado' };
  }

  async setFoto(miembroId: number, fotoUrl: string) {
    const anterior = await this.prisma.miembro.findUnique({
      where: { id: miembroId },
      select: { fotoUrl: true },
    });
    await publicarConArchivos(
      this.prisma,
      {
        urls: [fotoUrl],
        dueno: miembroId,
        actuales: async (db) => {
          const vigente = await db.miembro.findUnique({
            where: { id: miembroId },
            select: { fotoUrl: true },
          });
          if (!vigente) throw new NotFoundException('Miembro no encontrado');
          return [vigente.fotoUrl];
        },
      },
      (db) =>
        db.miembro.update({
          where: { id: miembroId },
          data: { fotoUrl },
        }),
    );
    // update() devuelve el estado NUEVO, por eso el valor viejo se lee antes
    // — si no se borra acá, el archivo anterior queda huérfano en cada
    // cambio de foto de perfil.
    if (anterior?.fotoUrl && anterior.fotoUrl !== fotoUrl) {
      await borrarArchivoSiNadieLoUsa(this.prisma, anterior.fotoUrl);
    }
    return { fotoUrl };
  }

  async quitarFoto(miembroId: number) {
    const anterior = await this.prisma.miembro.findUnique({
      where: { id: miembroId },
      select: { fotoUrl: true },
    });
    await this.prisma.miembro.update({
      where: { id: miembroId },
      data: { fotoUrl: null },
    });
    await borrarArchivoSiNadieLoUsa(this.prisma, anterior?.fotoUrl);
    return { mensaje: 'Foto de perfil eliminada' };
  }

  async enviarReconocimiento(deId: number, paraId: number, texto: string) {
    if (deId === paraId) {
      throw new BadRequestException(
        'No puedes enviarte un reconocimiento a ti mismo',
      );
    }
    await this.obtenerOFallar(paraId);
    if (await this.bloqueos.hayBloqueoEntre(deId, paraId)) {
      throw new NotFoundException('Esta persona no está disponible.');
    }
    const reconocimiento = await this.prisma.reconocimientoRecibido.create({
      data: { deId, paraId, texto },
    });
    return { id: reconocimiento.id, mensaje: 'Reconocimiento enviado' };
  }

  // Visible para cualquiera (como un mini-feed de posts dentro del perfil).
  async galeriaDe(miembroId: number, miembroIdSolicitante: number) {
    await this.obtenerOFallar(miembroId);
    if (
      miembroId !== miembroIdSolicitante &&
      (await this.bloqueos.hayBloqueoEntre(miembroId, miembroIdSolicitante))
    ) {
      return [];
    }
    const fotos = await this.prisma.fotoGaleria.findMany({
      where: { miembroId },
      orderBy: { createdAt: 'desc' },
      include: { reacciones: { select: { miembroId: true } } },
    });

    return fotos.map((f) => ({
      id: f.id,
      url: f.url,
      createdAt: f.createdAt,
      reaccionesCount: f.reacciones.length,
      miReaccion: f.reacciones.some(
        (r) => r.miembroId === miembroIdSolicitante,
      ),
    }));
  }

  async agregarFotoGaleria(miembroId: number, url: string) {
    const total = await this.prisma.fotoGaleria.count({ where: { miembroId } });
    if (total >= MAX_FOTOS_GALERIA) {
      throw new ConflictException(
        `Tu galería admite un máximo de ${MAX_FOTOS_GALERIA} fotografías.`,
      );
    }
    const foto = await publicarConArchivos(
      this.prisma,
      { urls: [url], dueno: miembroId },
      (db) => db.fotoGaleria.create({ data: { miembroId, url } }),
    );
    return {
      id: foto.id,
      url: foto.url,
      createdAt: foto.createdAt,
      reaccionesCount: 0,
      miReaccion: false,
    };
  }

  async eliminarFotoGaleria(fotoId: number, miembroId: number, rol: string) {
    const foto = await this.prisma.fotoGaleria.findUnique({
      where: { id: fotoId },
    });
    if (!foto) throw new NotFoundException('Foto no encontrada');
    if (foto.miembroId !== miembroId && rol !== 'admin') {
      throw new ForbiddenException('No puedes eliminar esta foto');
    }
    await this.prisma.reaccionFotoGaleria.deleteMany({ where: { fotoId } });
    await this.prisma.fotoGaleria.delete({ where: { id: fotoId } });
    await borrarArchivoSiNadieLoUsa(this.prisma, foto.url);
    return { mensaje: 'Foto eliminada' };
  }

  async toggleReaccionFoto(fotoId: number, miembroId: number) {
    const foto = await this.prisma.fotoGaleria.findUnique({
      where: { id: fotoId },
    });
    if (!foto) throw new NotFoundException('Foto no encontrada');

    const existente = await this.prisma.reaccionFotoGaleria.findUnique({
      where: { fotoId_miembroId: { fotoId, miembroId } },
    });

    if (existente) {
      await this.prisma.reaccionFotoGaleria.delete({
        where: { id: existente.id },
      });
    } else {
      await this.prisma.reaccionFotoGaleria.create({
        data: { fotoId, miembroId },
      });
    }

    const total = await this.prisma.reaccionFotoGaleria.count({
      where: { fotoId },
    });
    return { reaccionesCount: total, miReaccion: !existente };
  }

  private async obtenerOFallar(id: number) {
    const miembro = await this.prisma.miembro.findUnique({ where: { id } });
    if (!miembro) throw new NotFoundException('Miembro no encontrado');
    return miembro;
  }
}
