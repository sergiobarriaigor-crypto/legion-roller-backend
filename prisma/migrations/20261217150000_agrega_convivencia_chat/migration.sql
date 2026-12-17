-- AlterTable
ALTER TABLE "Miembro" ADD COLUMN     "normasChatAceptadasEn" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "SancionConvivencia" (
    "id" SERIAL NOT NULL,
    "miembroId" INTEGER NOT NULL,
    "tipo" TEXT NOT NULL,
    "numero" INTEGER,
    "motivo" TEXT NOT NULL,
    "detalle" VARCHAR(200),
    "dias" INTEGER,
    "copia" JSONB,
    "moderadorId" INTEGER NOT NULL,
    "creadaEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "vistaEn" TIMESTAMP(3),

    CONSTRAINT "SancionConvivencia_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SancionConvivencia_miembroId_tipo_idx" ON "SancionConvivencia"("miembroId", "tipo");

-- CreateIndex
CREATE INDEX "SancionConvivencia_miembroId_vistaEn_idx" ON "SancionConvivencia"("miembroId", "vistaEn");
