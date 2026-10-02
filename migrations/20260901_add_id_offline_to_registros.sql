-- Agrega id_offline: huella estable generada por el cliente al crear un
-- registro localmente (offline-first), independiente del `id` (PK), que en
-- teoría puede originarse en Supabase o en el cliente indistintamente.
--
-- Motivación: el cliente reintentaba sincronizar registros usando `id` como
-- clave (INSERT si no existe, PATCH si existe), pero un fallo no-transitorio
-- (folio ya no vigente por renumeración, trigger de límite mensual roto,
-- registro corregido manualmente en Supabase, etc.) dejaba el `id` local sin
-- fila correspondiente en Supabase. El PATCH sobre ese `id` no encontraba
-- nada (0 filas con .single() -> 406 de PostgREST), y el fallback a INSERT
-- podía volver a chocar con el mismo folio ya usado -> otro 406. El cliente
-- no distinguía esto de un fallo transitorio y reintentaba indefinidamente
-- cada 5 minutos (ver incidente de egress anómalo 2026-09-01, ~235
-- registros en loop infinito).
--
-- Con id_offline como clave de conflicto en un UPSERT, reintentar el mismo
-- registro con los mismos datos siempre converge a la misma fila — nunca
-- puede fallar por "0 filas afectadas", sin importar qué le haya pasado al
-- `id` o al folio entre intentos.
--
-- Nullable: los ~48,897 registros existentes no tienen id_offline (se
-- migran perezosamente si vuelven a sincronizar; no es necesario para
-- registros ya sincronizados).

ALTER TABLE public.registros
  ADD COLUMN IF NOT EXISTS id_offline uuid;

-- Índice único NO parcial: PostgREST/postgrest-js genera
-- `ON CONFLICT (id_offline)` sin predicado WHERE al hacer upsert(), y
-- Postgres exige que el índice de conflicto matchee exactamente (un índice
-- parcial `WHERE id_offline IS NOT NULL` no sirve como target de
-- ON CONFLICT sin repetir el mismo predicado ahí). Un índice único normal
-- es seguro aquí porque NULL <> NULL para Postgres: los ~48,897 registros
-- existentes sin id_offline no chocan entre sí.
CREATE UNIQUE INDEX IF NOT EXISTS idx_registros_id_offline
  ON public.registros (id_offline);
