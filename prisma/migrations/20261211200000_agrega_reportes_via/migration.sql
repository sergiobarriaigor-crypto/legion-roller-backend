-- AlterTable
ALTER TABLE "Miembro" ADD COLUMN     "normasAceptadasEn" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ReporteVia" (
    "id" SERIAL NOT NULL,
    "autorId" INTEGER NOT NULL,
    "tipo" TEXT NOT NULL,
    "gravedad" TEXT,
    "lat" DOUBLE PRECISION NOT NULL,
    "lon" DOUBLE PRECISION NOT NULL,
    "comentario" VARCHAR(140),
    "estado" TEXT NOT NULL DEFAULT 'sin_confirmar',
    "causaArchivo" TEXT,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "renovadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "vigenteHasta" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReporteVia_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VotoReporte" (
    "reporteId" INTEGER NOT NULL,
    "miembroId" INTEGER NOT NULL,
    "confirmoEn" TIMESTAMP(3),
    "yaNoEstaEn" TIMESTAMP(3),
    "ocultadoEn" TIMESTAMP(3),

    CONSTRAINT "VotoReporte_pkey" PRIMARY KEY ("reporteId","miembroId")
);

-- CreateTable
CREATE TABLE "EventoReporte" (
    "id" SERIAL NOT NULL,
    "reporteId" INTEGER NOT NULL,
    "actorId" INTEGER,
    "accion" TEXT NOT NULL,
    "motivo" TEXT,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventoReporte_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Denuncia" (
    "id" SERIAL NOT NULL,
    "contenidoTipo" TEXT NOT NULL,
    "contenidoId" INTEGER NOT NULL,
    "denuncianteId" INTEGER NOT NULL,
    "denunciadoId" INTEGER NOT NULL,
    "motivo" TEXT NOT NULL,
    "copia" JSONB NOT NULL,
    "estado" TEXT NOT NULL DEFAULT 'pendiente',
    "resueltaPorId" INTEGER,
    "resolucion" TEXT,
    "creadaEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resueltaEn" TIMESTAMP(3),

    CONSTRAINT "Denuncia_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReporteVia_lat_lon_idx" ON "ReporteVia"("lat", "lon");

-- CreateIndex
CREATE INDEX "ReporteVia_estado_vigenteHasta_idx" ON "ReporteVia"("estado", "vigenteHasta");

-- CreateIndex
CREATE INDEX "ReporteVia_autorId_creadoEn_idx" ON "ReporteVia"("autorId", "creadoEn");

-- CreateIndex
CREATE INDEX "VotoReporte_miembroId_idx" ON "VotoReporte"("miembroId");

-- CreateIndex
CREATE INDEX "EventoReporte_reporteId_creadoEn_idx" ON "EventoReporte"("reporteId", "creadoEn");

-- CreateIndex
CREATE INDEX "Denuncia_estado_contenidoTipo_idx" ON "Denuncia"("estado", "contenidoTipo");

-- CreateIndex
CREATE UNIQUE INDEX "Denuncia_contenidoTipo_contenidoId_denuncianteId_key" ON "Denuncia"("contenidoTipo", "contenidoId", "denuncianteId");

-- AddForeignKey
ALTER TABLE "VotoReporte" ADD CONSTRAINT "VotoReporte_reporteId_fkey" FOREIGN KEY ("reporteId") REFERENCES "ReporteVia"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventoReporte" ADD CONSTRAINT "EventoReporte_reporteId_fkey" FOREIGN KEY ("reporteId") REFERENCES "ReporteVia"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

