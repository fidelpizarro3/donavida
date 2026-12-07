-- AlterTable
ALTER TABLE "donante" ADD COLUMN     "grupo_verificado" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "regla_elegibilidad" ADD COLUMN     "maximo_por_anio" INTEGER,
ADD COLUMN     "meses_diferimiento" INTEGER;

-- AlterTable
ALTER TABLE "turno" ALTER COLUMN "id_alerta" DROP NOT NULL;


-- ─── Agregado a mano: grupo verificado y reglas reales de donación ──────────────────────────────────────
-- Fuente: Ministerio de Salud de la Nación, https://www.argentina.gob.ar/salud/donarsangre/faq
--   "Se puede donar sangre con un intervalo mínimo de 2 meses. Los hombres pueden donar hasta 4 veces en un año
--    y las mujeres, 3." Requisitos generales: tener entre 16 y 65 años y pesar más de 50 kg.
-- En cada donación el laboratorio determina el grupo y el factor (además de las serologías).

-- 1. Grupo verificado: el de la última donación realizada con el grupo determinado por el laboratorio.
--    Si el donante había declarado otro, queda corregido (antes se guardaba el del laboratorio solo si no tenía).
UPDATE "donante" d
SET "grupo_sanguineo" = u."grupo_confirmado", "factor_rh" = u."factor_rh_confirmado", "grupo_verificado" = true
FROM (
  SELECT DISTINCT ON ("id_donante") "id_donante", "grupo_confirmado", "factor_rh_confirmado"
  FROM "donacion"
  WHERE "resultado" = 'realizada' AND "grupo_confirmado" IS NOT NULL AND "factor_rh_confirmado" IS NOT NULL
  ORDER BY "id_donante", "fecha" DESC
) u
WHERE d."id_donante" = u."id_donante";

-- 2. Intervalo entre donaciones: 2 meses (antes, 56 días)
UPDATE "regla_elegibilidad"
SET "dias_diferimiento" = NULL,
    "meses_diferimiento" = 2,
    "fuente_normativa" = 'Ministerio de Salud de la Nación: intervalo mínimo de 2 meses entre donaciones'
WHERE "codigo" = 'INTERVALO_SANGRE_ENTERA';

-- 3. Tope de donaciones en 12 meses (según sexo_aplica; con sexo "x" rige el más bajo), edad y peso
INSERT INTO "regla_elegibilidad" ("id_regla_elegibilidad", "codigo", "tipo", "sexo_aplica", "maximo_por_anio", "edad_min", "edad_max", "peso_min", "dias_diferimiento", "vigente_desde", "fuente_normativa") VALUES
  (gen_random_uuid(), 'MAXIMO_ANUAL_HOMBRES', 'intervalo_donacion', 'masculino', 4,    NULL, NULL, NULL, NULL, '2026-01-01', 'Ministerio de Salud de la Nación: los hombres pueden donar hasta 4 veces en un año'),
  (gen_random_uuid(), 'MAXIMO_ANUAL_MUJERES', 'intervalo_donacion', 'femenino',  3,    NULL, NULL, NULL, NULL, '2026-01-01', 'Ministerio de Salud de la Nación: las mujeres pueden donar hasta 3 veces en un año'),
  (gen_random_uuid(), 'EDAD_PARA_DONAR',      'edad',               'todos',     NULL, 16,   65,   NULL, NULL, '2026-01-01', 'Ministerio de Salud de la Nación: tener entre 16 y 65 años'),
  (gen_random_uuid(), 'PESO_MINIMO',          'peso',               'todos',     NULL, NULL, NULL, 50,   NULL, '2026-01-01', 'Ministerio de Salud de la Nación: pesar más de 50 kg');

-- 4. El peso se pregunta en el cuestionario (versión 2). Se repregunta: puede cambiar
INSERT INTO "pregunta" ("id_pregunta", "codigo", "texto", "tipo", "version_formulario", "puede_cambiar", "id_regla_elegibilidad")
SELECT gen_random_uuid(), 'PESO_MINIMO', '¿Pesás menos de 50 kg?', 'si_no', 2, true, r."id_regla_elegibilidad"
FROM "regla_elegibilidad" r
WHERE r."codigo" = 'PESO_MINIMO';
