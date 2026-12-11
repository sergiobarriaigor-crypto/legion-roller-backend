-- CreateTable
CREATE TABLE "RutaComunidad" (
    "id" SERIAL NOT NULL,
    "autorId" INTEGER NOT NULL,
    "recorridoId" INTEGER NOT NULL,
    "nombre" VARCHAR(80) NOT NULL,
    "descripcion" VARCHAR(600) NOT NULL,
    "dificultad" TEXT NOT NULL,
    "superficie" TEXT NOT NULL,
    "recomendaciones" VARCHAR(600) NOT NULL,
    "distanciaKm" DOUBLE PRECISION NOT NULL,
    "puntos" TEXT NOT NULL,
    "resumen" TEXT NOT NULL,
    "centroLat" DOUBLE PRECISION NOT NULL,
    "centroLon" DOUBLE PRECISION NOT NULL,
    "ocultoInicioM" INTEGER NOT NULL,
    "ocultoFinM" INTEGER NOT NULL,
    "fotoMiniUrl" TEXT,
    "fotoUrl" TEXT,
    "estado" TEXT NOT NULL DEFAULT 'pendiente',
    "mensajeAdmin" VARCHAR(300),
    "revisadaPorId" INTEGER,
    "revisadaEn" TIMESTAMP(3),
    "aprobadaEn" TIMESTAMP(3),
    "creadaEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadaEn" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RutaComunidad_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ValoracionRuta" (
    "id" SERIAL NOT NULL,
    "rutaId" INTEGER NOT NULL,
    "autorId" INTEGER NOT NULL,
    "estrellas" INTEGER NOT NULL,
    "satisfaccion" INTEGER NOT NULL,
    "comentario" VARCHAR(500),
    "oculto" BOOLEAN NOT NULL DEFAULT false,
    "motivoOculto" VARCHAR(200),
    "creadaEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadaEn" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ValoracionRuta_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FavoritoRuta" (
    "rutaId" INTEGER NOT NULL,
    "miembroId" INTEGER NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FavoritoRuta_pkey" PRIMARY KEY ("rutaId","miembroId")
);

-- CreateTable
CREATE TABLE "EventoRutaComunidad" (
    "id" SERIAL NOT NULL,
    "rutaId" INTEGER NOT NULL,
    "actorId" INTEGER,
    "accion" TEXT NOT NULL,
    "motivo" TEXT,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventoRutaComunidad_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RutaComunidad_autorId_estado_idx" ON "RutaComunidad"("autorId", "estado");

-- CreateIndex
CREATE INDEX "RutaComunidad_estado_idx" ON "RutaComunidad"("estado");

-- CreateIndex
CREATE INDEX "RutaComunidad_recorridoId_idx" ON "RutaComunidad"("recorridoId");

-- CreateIndex
CREATE INDEX "ValoracionRuta_autorId_idx" ON "ValoracionRuta"("autorId");

-- CreateIndex
CREATE UNIQUE INDEX "ValoracionRuta_rutaId_autorId_key" ON "ValoracionRuta"("rutaId", "autorId");

-- CreateIndex
CREATE INDEX "FavoritoRuta_miembroId_idx" ON "FavoritoRuta"("miembroId");

-- CreateIndex
CREATE INDEX "EventoRutaComunidad_rutaId_creadoEn_idx" ON "EventoRutaComunidad"("rutaId", "creadoEn");

-- AddForeignKey
ALTER TABLE "ValoracionRuta" ADD CONSTRAINT "ValoracionRuta_rutaId_fkey" FOREIGN KEY ("rutaId") REFERENCES "RutaComunidad"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FavoritoRuta" ADD CONSTRAINT "FavoritoRuta_rutaId_fkey" FOREIGN KEY ("rutaId") REFERENCES "RutaComunidad"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventoRutaComunidad" ADD CONSTRAINT "EventoRutaComunidad_rutaId_fkey" FOREIGN KEY ("rutaId") REFERENCES "RutaComunidad"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

