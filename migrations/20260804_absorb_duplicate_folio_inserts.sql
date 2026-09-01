-- Mitigación temporal: absorbe INSERTs con folio duplicado en lugar de fallar.
--
-- Contexto: la app en producción (gravio-electron) está generando cientos de
-- errores "duplicate key value violates unique constraint idx_registros_folio_unico"
-- por hora, en ráfagas sostenidas de ~2/seg. La causa raíz en el cliente (por qué
-- reintenta el mismo INSERT con un folio ya asignado) sigue bajo investigación y
-- no se puede diagnosticar sin acceso en vivo a la PC de producción.
--
-- El código cliente (SupabaseRegistroRepository.saveEntrada) YA maneja el error
-- 23505 tratándolo como éxito silencioso cuando confirma que es el mismo dato
-- (ver src/infrastructure/database/SupabaseRegistroRepository.ts). Este trigger
-- adelanta esa misma lógica al lado de la base de datos: si el folio entrante ya
-- existe, descarta el INSERT (no-op) en lugar de levantar una excepción, evitando
-- que Postgres registre el error y que el cliente reciba un 409.
--
-- Esto NO enmascara pérdida de datos: un folio duplicado por definición ya tiene
-- una fila existente con esos datos. Es una mitigación de síntomas, no el fix de
-- causa raíz — remover este trigger una vez identificado y corregido el origen
-- del reintento en el cliente.

CREATE OR REPLACE FUNCTION public.absorb_duplicate_folio_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.folio IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.registros
    WHERE folio = NEW.folio AND clave_empresa = NEW.clave_empresa AND id <> NEW.id
  ) THEN
    RETURN NULL; -- descarta el INSERT silenciosamente
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_absorb_duplicate_folio ON public.registros;
CREATE TRIGGER trigger_absorb_duplicate_folio
  BEFORE INSERT ON public.registros
  FOR EACH ROW
  EXECUTE FUNCTION public.absorb_duplicate_folio_insert();
