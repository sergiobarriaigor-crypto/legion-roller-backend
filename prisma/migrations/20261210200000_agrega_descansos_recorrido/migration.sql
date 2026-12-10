-- GPS-06: descansos voluntarios. Columnas nuevas y opcionales; no cambia ni
-- reescribe filas existentes.
ALTER TABLE "Recorrido" ADD COLUMN     "descansos" TEXT,
ADD COLUMN     "descansoSeg" INTEGER,
ADD COLUMN     "distanciaDescansoKm" DOUBLE PRECISION;
