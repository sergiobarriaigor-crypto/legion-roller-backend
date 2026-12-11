-- Foto de respaldo opcional en los reportes de la vía (solo agrega columnas).
ALTER TABLE "ReporteVia" ADD COLUMN "fotoMiniUrl" TEXT,
ADD COLUMN "fotoUrl" TEXT;
