-- Corrige condición de carrera en la generación de folios.
--
-- Síntoma: cientos de errores "duplicate key value violates unique constraint
-- idx_registros_folio_unico" en producción, con la app funcionando normalmente
-- (múltiples registros con IDs distintos, no un retry loop de un solo registro).
--
-- Causa raíz: get_next_folio_number() calculaba el siguiente folio con
--   SELECT MAX(...) FROM registros WHERE clave_empresa = X
-- sin ningún bloqueo. Cuando dos INSERTs concurrentes con folio=NULL llegan
-- casi al mismo tiempo (varias PCs/básculas sincronizando, o varios triggers
-- de auto-sync corriendo en paralelo entre procesos), ambos leen el mismo MAX
-- antes de que el otro confirme su INSERT, calculan el mismo número, y uno
-- de los dos viola el índice único al hacer commit.
--
-- Fix: usar la tabla folio_sequences (ya existente y mantenida) como contador
-- atómico. UPSERT con UNIQUE(clave_empresa) toma un row lock por empresa,
-- serializando la asignación sin bloquear inserts de otras empresas.

-- Resincronizar folio_sequences con el máximo real de registros antes de
-- activar el contador atómico. clave_empresa=4 (OOSLMP) quedó desfasada
-- (secuencia=1149 vs max_real=1552), probablemente por el backfill fallido;
-- sin este paso el fix generaría folios que colisionan con los existentes.
INSERT INTO public.folio_sequences (clave_empresa, prefijo_empresa, ultimo_numero, updated_at)
SELECT
  r.clave_empresa,
  MAX(SPLIT_PART(r.folio, '-', 1)),
  MAX(CAST(SPLIT_PART(r.folio, '-', 2) AS INTEGER)),
  now()
FROM registros r
WHERE r.folio ~ '^[A-Z]{4}-[0-9]{7}$'
GROUP BY r.clave_empresa
ON CONFLICT (clave_empresa) DO UPDATE
  SET ultimo_numero = GREATEST(folio_sequences.ultimo_numero, EXCLUDED.ultimo_numero),
      updated_at    = now();

CREATE OR REPLACE FUNCTION public.get_next_folio_number(p_clave_empresa integer)
RETURNS INTEGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_siguiente INTEGER;
  v_prefijo VARCHAR(4);
BEGIN
  SELECT prefijo INTO v_prefijo FROM empresa WHERE clave_empresa = p_clave_empresa;

  INSERT INTO public.folio_sequences (clave_empresa, prefijo_empresa, ultimo_numero, updated_at)
  VALUES (p_clave_empresa, COALESCE(v_prefijo, ''), 1, now())
  ON CONFLICT (clave_empresa) DO UPDATE
    SET ultimo_numero = folio_sequences.ultimo_numero + 1,
        updated_at    = now()
  RETURNING ultimo_numero INTO v_siguiente;

  RETURN v_siguiente;
END;
$$;
