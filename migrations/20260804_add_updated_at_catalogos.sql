-- Agrega updated_at a vehiculos, operadores y rutas para permitir sincronización
-- incremental (delta sync) desde el cliente Electron y reducir egress de Supabase.
-- Antes, syncEntities.ts descargaba estas tablas completas en cada corrida porque
-- no existía una columna de timestamp para filtrar por cambios recientes.

CREATE OR REPLACE FUNCTION public.set_updated_at_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- vehiculos
ALTER TABLE public.vehiculos
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW();

UPDATE public.vehiculos SET updated_at = COALESCE(created_at, NOW()) WHERE updated_at IS NULL;

DROP TRIGGER IF EXISTS trigger_set_updated_at ON public.vehiculos;
CREATE TRIGGER trigger_set_updated_at
  BEFORE UPDATE ON public.vehiculos
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- operadores
ALTER TABLE public.operadores
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW();

UPDATE public.operadores SET updated_at = COALESCE(created_at, NOW()) WHERE updated_at IS NULL;

DROP TRIGGER IF EXISTS trigger_set_updated_at ON public.operadores;
CREATE TRIGGER trigger_set_updated_at
  BEFORE UPDATE ON public.operadores
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- rutas (no tenía ni created_at ni updated_at)
ALTER TABLE public.rutas
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW();

ALTER TABLE public.rutas
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW();

DROP TRIGGER IF EXISTS trigger_set_updated_at ON public.rutas;
CREATE TRIGGER trigger_set_updated_at
  BEFORE UPDATE ON public.rutas
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();
