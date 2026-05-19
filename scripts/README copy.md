# Pasos para hacer el backfill de cualquier mes

1. Ejecutar `scripts/backfill_ooslmp.ts` con el mes/año deseado, asegurando que se use `.env.backfill` para no afectar el entorno de producción. (no recuerdo si ese es el script )

2. Ejecutar `scripts/verify_rules_general_comprehensive.ts` para el mes/año, revisando que no haya violaciones de reglas.

3. Si hay violaciones, aplicar correcciones específicas con un script dedicado (ej. `scripts/fix_february_2026_rules.ts`), asegurando preservar el total de RSU mensual. (creo que hay un script general para esto, no recuerdo el nombre)