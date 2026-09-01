-- Instrumenta el trigger de mitigación de folios duplicados (ver
-- 20260804_absorb_duplicate_folio_inserts.sql) para que cada intento
-- absorbido quede registrado, en vez de simplemente descartarse en
-- silencio. Esto permite diagnosticar remotamente qué está reintentando
-- la app cliente sin necesitar acceso físico a la PC de producción.

CREATE TABLE IF NOT EXISTS public.duplicate_folio_insert_log (
  id BIGSERIAL PRIMARY KEY,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempted_id UUID,
  existing_id UUID,
  folio VARCHAR(20),
  clave_empresa INTEGER,
  registrado_por TEXT,
  row_data JSONB
);

COMMENT ON TABLE public.duplicate_folio_insert_log IS
  'Diagnóstico: registra cada INSERT en registros que fue absorbido por '
  'trigger_absorb_duplicate_folio por traer un folio ya existente. Ayuda a '
  'identificar la causa raíz del reintento en el cliente sin acceso a la '
  'máquina de producción. Eliminar esta tabla y el trigger de logging una '
  'vez resuelta la causa raíz.';

ALTER TABLE public.duplicate_folio_insert_log ENABLE ROW LEVEL SECURITY;

-- Solo el service_role (backend/admin) puede leer o escribir directamente;
-- la app cliente nunca inserta aquí a propósito (lo hace el trigger, que
-- corre con los privilegios de quien ejecuta el INSERT original, así que
-- permitimos INSERT a cualquier rol autenticado/anon para no romper el
-- flujo normal de la app, pero solo service_role puede leer el historial).
CREATE POLICY "service_role_all" ON public.duplicate_folio_insert_log
  FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "allow_insert_from_trigger" ON public.duplicate_folio_insert_log
  FOR INSERT TO anon, authenticated WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.absorb_duplicate_folio_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_existing_id UUID;
BEGIN
  IF NEW.folio IS NOT NULL THEN
    SELECT id INTO v_existing_id
    FROM public.registros
    WHERE folio = NEW.folio AND clave_empresa = NEW.clave_empresa AND id <> NEW.id
    LIMIT 1;

    IF v_existing_id IS NOT NULL THEN
      INSERT INTO public.duplicate_folio_insert_log
        (attempted_id, existing_id, folio, clave_empresa, registrado_por, row_data)
      VALUES
        (NEW.id, v_existing_id, NEW.folio, NEW.clave_empresa, NEW.registrado_por, to_jsonb(NEW));

      RETURN NULL; -- descarta el INSERT silenciosamente
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
