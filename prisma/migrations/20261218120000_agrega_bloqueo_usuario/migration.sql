-- CreateTable
CREATE TABLE "BloqueoUsuario" (
    "id" SERIAL NOT NULL,
    "bloqueadorId" INTEGER NOT NULL,
    "bloqueadoId" INTEGER NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BloqueoUsuario_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BloqueoUsuario_bloqueadoId_idx" ON "BloqueoUsuario"("bloqueadoId");

-- CreateIndex
CREATE UNIQUE INDEX "BloqueoUsuario_bloqueadorId_bloqueadoId_key" ON "BloqueoUsuario"("bloqueadorId", "bloqueadoId");
