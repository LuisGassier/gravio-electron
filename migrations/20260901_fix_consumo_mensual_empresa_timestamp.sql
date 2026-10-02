-- Corrige error de sintaxis de timestamp en consumo_mensual_empresa().
--
-- Síntoma: cada INSERT en `registros` para una empresa con
-- empresa_limites.habilitado = true fallaba con:
--   ERROR: invalid input syntax for type timestamp: "2026-10-01 00:00:00 00:00:00"
-- porque v_fin se calculaba como:
--   ((make_date(...) + interval '1 month')::text || ' 00:00:00')::timestamp
-- pero `make_date(...) + interval '1 month'` ya es un timestamp (con
-- "00:00:00" incluido), así que el `::text || ' 00:00:00'` duplicaba el
-- sufijo de hora, produciendo un literal inválido.
--
-- Esto abortaba el INSERT (trigger BEFORE INSERT trg_registros_limite_mensual)
-- sin un mensaje de error reconocible por el cliente, y PostgREST devolvía 406
-- al pedir .select().single() sobre 0 filas. El cliente no distinguía esto de
-- un folio duplicado, nunca marcaba el registro como sincronizado, y lo
-- reintentaba indefinidamente cada 5 minutos — causa raíz de ~235 registros
-- huérfanos en loop infinito de reintento (ver egress/advisor anómalo del
-- 2026-09-01).
--
-- Fix: construir v_fin como fecha (date) antes de convertir a texto, igual
-- que v_inicio, evitando el doble sufijo de hora.

CREATE OR REPLACE FUNCTION public.consumo_mensual_empresa(
  p_clave_empresa integer,
  p_anio integer DEFAULT NULL::integer,
  p_mes integer DEFAULT NULL::integer
)
RETURNS numeric
LANGUAGE plpgsql
STABLE SECURITY DEFINER
AS $$
DECLARE
  v_anio   integer;
  v_mes    integer;
  v_inicio timestamptz;
  v_fin    timestamptz;
  v_total  numeric;
BEGIN
  v_anio := COALESCE(p_anio, EXTRACT(YEAR  FROM now() AT TIME ZONE 'America/Mexico_City')::integer);
  v_mes  := COALESCE(p_mes,  EXTRACT(MONTH FROM now() AT TIME ZONE 'America/Mexico_City')::integer);

  v_inicio := (make_date(v_anio, v_mes, 1)::text || ' 00:00:00')::timestamp
              AT TIME ZONE 'America/Mexico_City';
  v_fin    := ((make_date(v_anio, v_mes, 1) + interval '1 month')::date::text || ' 00:00:00')::timestamp
              AT TIME ZONE 'America/Mexico_City';

  SELECT COALESCE(SUM((r.peso_entrada - r.peso_salida) / 1000.0), 0)
  INTO v_total
  FROM public.registros r
  WHERE r.clave_empresa = p_clave_empresa
    AND r.peso_entrada  IS NOT NULL
    AND r.peso_salida   IS NOT NULL
    AND r.peso_entrada  > r.peso_salida
    AND r.fecha_entrada >= v_inicio
    AND r.fecha_entrada <  v_fin;

  RETURN COALESCE(v_total, 0);
END;
$$;
