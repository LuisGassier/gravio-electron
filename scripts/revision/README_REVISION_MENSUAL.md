# Revisión mensual de folios: Excel vs Supabase

Procedimiento para conciliar cada mes lo que hay en Supabase contra los Excel oficiales que manda Héctor Huerta (Relleno sanitario). Se hace una vez al mes, a inicios del mes siguiente.

## Objetivo

Los Excel son la **fuente de verdad** de lo que debe existir en `registros` para ese mes. Por cada empresa:

1. Se comparan los registros del mes (hora México) en Supabase contra el Excel.
2. Los que **faltan** en Supabase se agregan.
3. Los que **sobran** en Supabase se borran.
4. Antes de tocar nada se hace **backup** del mes.
5. Los folios se **renumeran sin huecos**: empiezan en (último folio del mes anterior + 1) y llegan hasta el último de la empresa.

Ejemplo: si el mes anterior terminó en `AMOZ-0001529` y el Excel trae 96 filas, el mes queda `AMOZ-0001530` a `AMOZ-0001625`.

## Reglas que no cambian

- **Llave de comparación: `fecha_entrada`, no el folio.** Los Excel traen los folios "viejos", previos a la renumeración. La fecha y hora de entrada, al segundo, son lo único estable. Se compara `Math.floor(ms/1000)`.
- **Hora México = UTC-6** (sin horario de verano). Las fechas del Excel se convierten sumando 6 h a UTC. Límites del mes en UTC:
  - Inicio: `YYYY-MM-01T06:00:00Z`
  - Fin: `YYYY-(MM+1)-01T06:00:00Z`
- **Se renumera desde el mes que se trabaja hasta hoy.** Después de los folios del mes, la renumeración continúa en cascada con **todos** los registros posteriores (por ejemplo los de noviembre si se trabaja octubre), incluidos los de hoy. Así no queda hueco ni choque entre meses. Con `--excluir-hoy` se dejan fuera los de hoy.
- **Solo se borra dentro del mes trabajado.** Los posteriores nunca se borran, solo se renumeran.
- **Orden de los folios:** por `fecha_entrada` ascendente.
- **Punto de partida:** el último folio del mes anterior **en la base**, filtrando por prefijo exacto. Así no se mezclan prefijos de la misma `clave_empresa`, como `PALA-MCUA-xxxx` en clave 8. No se usa ciegamente el "FOLIO CON EL QUE INICIAR" del Excel. En septiembre, el de Cuautlancingo traía un valor viejo de julio (`MCUA-0002282`) y la base decía `MCUA-0002775`. Se usó el de la base.
- **Dry run primero, siempre.** `reconciliar_mes.ts` no modifica la base a menos que se le pase `--ejecutar`.

## Empresas y claves

| Empresa | `clave_empresa` | Prefijo |
|---|---|---|
| Parques y Jardines | 3 | PYJR |
| OOSLMP (organismo) | 4 | OOSL |
| Central de Abastos | 5 | CEAB |
| Municipio de Amozoc | 6 | AMOZ |
| Municipio San Andrés Cholula | 7 | MSAC |
| Municipio de Cuautlancingo | 8 | MCUA |
| Municipio de San Pedro Cholula | 10 | MSPC |
| Municipio de Santa Clara Ocoyucan | 11 | MSCO |
| Municipio de Coronango | 12 | MCOR |

**No se tocan** (aparte de lo que Héctor indique cada mes): `PALA-CUAUTLANCINGO`, Municipio de Huejotzingo, Municipio de Tecali de Herrera. Son conceptos con folios propios y están bien.

## Formato del Excel

Se lee la primera hoja. Las columnas útiles:

| Col | Contenido |
|---|---|
| 0 | Folio (viejo, no se usa como llave) |
| 1 | Camión (no. económico) |
| 2 | Operador |
| 3 | Ruta |
| 5 | Fecha entrada (`dd/m/yyyy`, o `m/d/yy` si Excel la reformateó) |
| 6 | Hora entrada (`H:mm:ss`, hora México) |
| 7 | Peso bruto (kg) |
| 8 | Peso camión (kg) |
| 9 | Peso RSU (toneladas) |

- Arriba trae encabezados (`FOLIO ANTERIOR`, `OBJETIVO` en la col. 12, `FOLIO CON EL QUE INICIAR` con el valor en la celda de abajo). La fila de datos empieza después de la fila cuyo primer valor es `Folio`. Se detecta con `findIndex`, no con un índice fijo.
- Se ignoran las filas `TOTAL` y las vacías.
- Se aceptan fechas `dd/m/yyyy` y `m/d/yy`. Excel a veces reformatea las últimas filas del mes. En agosto pasó con las del 31/8.
- El OOSLMP no trae `FOLIO CON EL QUE INICIAR`.

## Flujo paso a paso

Desde octubre 2026 hay **dos scripts generales** que sirven para cualquier mes, sin copiarlos ni editarlos:

| Script | Qué hace |
|---|---|
| `scripts/revision/analizar_mes.ts` | Solo lectura. Compara Excel vs Supabase. |
| `scripts/revision/reconciliar_mes.ts` | Backup, borrado, corrección de pesos y renumeración. Dry run por default. |
| `scripts/revision/lib/revision-comun.ts` | Código compartido (lectura del Excel, fechas, consultas). |

Cada mes solo cambia la carpeta `scripts/revision/<mes>-revision/` con los Excel y un `config.json`. Requiere `.env.backfill` o `.env` en la raíz con `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`.

> Los scripts por mes de `agosto-revision/` y `septiembre-revision/` se conservan como referencia histórica.

### 0. Preparar

1. Crear `<mes>-revision/` (en minúsculas y en español: `noviembre-revision`) y poner ahí los Excel.
2. Crear `<mes>-revision/config.json` con **solo las empresas que mandó Héctor**. Copiar `octubre-revision/config.json` y ajustar los nombres de archivo:

```json
{
  "targets": [
    { "file": "Amozoc_octubre 2026.xlsx", "claveEmpresa": 6, "prefijo": "AMOZ" },
    { "claveEmpresa": 4, "prefijo": "OOSL", "organismo": true }
  ],
  "organismo": { "ruta": "Recolección diferenciada", "clave_ruta": 130, "operador": "Operador OOSLMP", "clave_operador": 301 }
}
```

   - Lo que no está en `targets` no se toca.
   - El organismo (`organismo: true`) no lleva `file`. Quitar esa línea si ese mes no se trabaja.
3. Leer el mensaje de Héctor para saber qué conceptos entran. Ver [Particularidades de cada mes](#particularidades-de-cada-mes).

### 1. Analizar (solo lectura)

```bash
npx tsx scripts/revision/analizar_mes.ts 2026-10
```

Compara cada Excel contra Supabase por `fecha_entrada` e imprime:

- Filas del Excel vs. filas en la base.
- **SOBRAN** en la base (no están en el Excel) y su peso en toneladas.
- **FALTAN** en la base (están en el Excel y no en la base).
- Timestamps duplicados en el Excel y filas que no se pudieron parsear.
- Suma de RSU del Excel contra el neto de la base de los registros que coinciden. Debe cuadrar con el `OBJETIVO`.
- `PESO DIFERENTE`: registros que coinciden por fecha pero con distinto neto.
- Para el organismo, las rutas y operadores del Excel y el rango de folios.

Revisar la salida antes de seguir. Si hay FALTANTES, ver el paso 3.

### 2. Backup

`reconciliar_mes.ts` respalda antes de modificar, aun en dry run, en `<mes>-revision/backup/`:

- `<PREFIJO>_<mes><año>_completo.json`: **todos** los registros del mes más los posteriores, para poder restaurar cualquier cosa.
- `<PREFIJO>_borrados_<mes><año>.json`: solo los que se van a borrar.

No hay paso aparte: el backup es parte del mismo comando.

### 3. Agregar los que faltan

**Ningún script actual inserta registros.** `reconciliar_mes.ts` solo avisa: `fila(s) del Excel NO existen en Supabase (no se crean)`. En julio, agosto y septiembre el Excel siempre fue un subconjunto de la base, así que nunca hizo falta.

Si el análisis muestra FALTANTES hay que agregarlos **antes de renumerar**, para que entren en la secuencia. Hay que crear un script de inserción que:

- Tome del Excel `fecha_entrada` (convertida a UTC), camión, operador, ruta, `peso_entrada` (bruto) y `peso_salida` (camión).
- Rellene la `clave_empresa` y los campos obligatorios de `registros`. Tomar de ejemplo un registro existente de la misma empresa.
- Use un folio temporal (`TMP-…`). El folio definitivo lo asigna el paso 5.
- Se pruebe primero en dry run.

> ⚠️ Pendiente confirmar con quien ya lo hizo antes si hay un patrón para insertar. En el repo solo hay inserciones en los `backfill_ooslmp_*.ts`, que generan los registros virtuales del organismo.

### 4. Borrar los que sobran

`reconciliar_mes.ts` borra de Supabase los registros del mes cuyo `fecha_entrada` no está en el Excel:

- Borra en lotes de 50 por `id`.
- Verifica que se borraron todas las filas del lote. Si no, **se detiene antes de renumerar**. Es la protección contra RLS bloqueando el borrado.
- Solo borra dentro del mes trabajado y solo registros con el prefijo de la empresa.
- Para el organismo (OOSLMP) **no borra nada** en los meses en que se conserva lo de la base.

### 5. Corregir pesos

Para los registros conservados, si el neto de la base (`peso_entrada - peso_salida`) difiere del `Peso RSU` del Excel por más de 10 kg:

- Si `bruto - camión` del Excel coincide con el RSU, se usan el bruto y el camión del Excel.
- Si coincide con el signo invertido, se invierten entrada y salida para que el neto sea positivo.
- Si el Excel es inconsistente consigo mismo, se respeta el RSU y el bruto, y se marca `⚠️ EXCEL INCONSISTENTE` en el log.

Opcional: `agosto-revision/fill_missing_peso_salida.ts` rellena `peso_salida` y `fecha_salida` faltantes de registros anteriores a hoy, usando el rango histórico del mismo camión.

### 6. Renumerar sin huecos

1. `lastBefore` = último folio numérico de la empresa **antes** del mes, filtrando por `like 'PREFIJO-%'`.
2. `startNum = lastBefore + 1`.
3. Se ordenan los registros conservados por `fecha_entrada` y se asigna `PREFIJO-` + número a 7 dígitos (`AMOZ-0001530`).
4. **Cascada:** todos los registros posteriores al mes, hasta hoy y **incluidos los de hoy**, se renumeran a continuación para no chocar ni dejar un hueco.
5. Se aplica en dos fases por el unique constraint de `folio`: primero todos a `TMP-<id8>` y luego al folio final.
6. Se actualiza `folio_sequences.ultimo_numero` de la empresa con el último folio asignado. Si se usó `--excluir-hoy` y algún registro excluido tiene un folio mayor, se usa ese máximo, para que el siguiente folio que genere la app no choque. Con `--excluir-hoy`, si el folio de un registro de hoy cae dentro del rango nuevo, el script omite esa empresa y avisa.

El log imprime el rango final, por ejemplo `octubre: AMOZ-0001626 -> AMOZ-0001703 (78 folios)`. Compara con el "FOLIO CON EL QUE INICIAR" del Excel y avisa si no coincide.

### 7. Ejecutar

```bash
# 1) Dry run: revisar TODA la salida (respalda, pero no modifica la base)
npx tsx scripts/revision/reconciliar_mes.ts 2026-10

# 2) En firme
npx tsx scripts/revision/reconciliar_mes.ts 2026-10 --ejecutar | tee scripts/revision/octubre-revision/execution_output.log
```

Opciones: `--excluir-hoy` no renumera los registros de hoy. Guardar el log de ejecución en la carpeta del mes.

### 8. Verificar

Volver a correr el análisis después de ejecutar:

```bash
npx tsx scripts/revision/analizar_mes.ts 2026-10
```

Debe mostrar por empresa: **SOBRAN 0**, **FALTAN 0**, suma del Excel = `OBJETIVO` = total de Supabase, y el mes iniciando en el folio esperado. Si algo no cuadra, el backup `_completo.json` permite restaurar.

## OOSLMP (organismo, clave 4)

Es distinto a los demás:

- **No hay borrado ni creación** en julio, agosto y septiembre. Se conserva lo que ya está en la base.
- Solo se **renumera** consecutivo desde el último folio del mes anterior, y se deja **todo el mes** con:
  - Ruta `Recolección diferenciada` (`clave_ruta` 130)
  - Operador `Operador OOSLMP` (`clave_operador` 301)
- Los registros virtuales del organismo los genera `backfill_ooslmp_*.ts`. Los scripts de `revision/` no los crean.
- Referencia de incidentes con el organismo: `renumber_folios_august_2026.ts`, `fix_stuck_temp_folios_august_2026.ts` y `fix_null_peso_august_2026.ts`, en `scripts/`. Si se interrumpe la renumeración, pueden quedar folios `TMP-…` o `TEMP-…`. Si hay registros en vivo ese mismo día, se pueden pisar números.

## Particularidades de cada mes

Cada mes Héctor manda por WhatsApp qué conceptos entran y qué excepciones hay. Se lee antes de configurar `FILES`.

| Mes | Qué se hizo |
|---|---|
| **Junio** | Primera revisión. Borrados en `revision/backup/*_borrados_junio2026.json`. Scripts base en la raíz de `revision/` (`convert_and_compare.ts`, `delete_extra_and_renumber.ts`) y sus logs. |
| **Julio** | Se comparan los folios del Excel contra los de la base con `_extract.py` y `_diff.py` (Python). El trabajo con Cuautlancingo en julio dejó un rastro: `MCUA_julio_2282-2288_borrados.json`. |
| **Agosto** | `convert_and_compare.ts` convierte a CSV y compara por folio. Luego `compare_by_timestamp.ts`, porque el folio ya había cambiado. Después `resumen_borrar_mantener.ts` y `delete_extra_and_renumber.ts` (borra y renumera desde julio). Se agregan `check_totales_y_consecutivos.ts` y `fill_missing_peso_salida.ts`. Se hizo backup de agosto completo y de los huérfanos del 31 de julio. |
| **Septiembre** | 8 conceptos con Excel más OOSLMP. Todo se unifica en un solo script con backup, borrado, corrección de pesos y renumeración en cascada. Comparación por `fecha_entrada`. Resultado: se borraron 125 de Amozoc, 239 de San Andrés, 160 de Cuautlancingo, 198 de San Pedro, 57 de Coronango, 81 de Central de Abastos y 35 de Parques y Jardines. Ocoyucan y OOSLMP quedaron sin borrados. |
| **Octubre** | Excel en `octubre-revision/`. Ver abajo. |
| **Noviembre** | 9 Excel (8 conceptos más OOSL, que este mes sí trajo Excel). Se borraron 580 registros y se renumeró en cascada hasta el 1/dic. Ver abajo. |

### Octubre 2026: instrucciones de Héctor (3/nov)

- Los folios de los conceptos del Excel deben quedar consecutivos hasta el valor total final. Los folios de sobra se depuran y se eliminan.
- **No se modifican:** `PALA-CUAUTLANCINGO` y Municipio de Huejotzingo.
- **OOSLMP:** se conserva lo que hay en la base. Solo se cambia el folio a consecutivo, con Ruta `Recolección diferenciada` y Operador `OOSLMP`. **Este mes no se crea ningún ticket del Organismo.**
- Excel recibidos (7): Amozoc, Central de Abastos, Coronango, Parques y Jardines, San Andrés Cholula, San Pedro Cholula y Santa Clara Ocoyucan. **Solo se trabajan esos.** Municipio de Cuautlancingo no se toca este mes.
- Configuración lista en `octubre-revision/config.json`, que incluye el organismo (OOSLMP) sin Excel.
- Dry run ya corrido (`octubre-revision/dryrun_output.log`). Backups completos en `octubre-revision/backup/`.
- Resultado esperado del análisis: en las 7 empresas FALTAN 0, la suma del Excel coincide con el OBJETIVO y el folio inicial del Excel coincide con el de la base. Sobran por empresa: Amozoc 166, San Andrés 278, San Pedro 243, Coronango 62, Ocoyucan 37, Central de Abastos 70, Parques y Jardines 47.
- Los registros de noviembre (hasta hoy) se renumeran a continuación de octubre.

### Noviembre 2026: ejecutado el 1/dic

- Excel recibidos (9), en `noviembre-revision/`: Amozoc, San Andrés Cholula, Cuautlancingo, San Pedro Cholula, Coronango, Santa Clara Ocoyucan, Central de Abastos, Parques y Jardines y OOSL. La carpeta llegó como `nov-2026-revision` y se renombró a `noviembre-revision`, porque los scripts buscan `<mes completo>-revision`. Hay que cuidar eso con los Excel nuevos: nombre de carpeta en español y sin comas en los archivos.
- `config.json` con las 9 empresas. OOSL va **con su Excel y sin** `organismo: true`, para compararlo como a las demás.
- Análisis: en las 9 empresas FALTAN 0 y la suma de RSU del Excel coincide con el `OBJETIVO` y con la base.
- Dry run y ejecución en firme, sin `--excluir-hoy`: se borraron **580** registros y se renumeró en cascada hasta el 1/dic.

| Empresa | Borrados | Se conservan | Folios de noviembre |
|---|---|---|---|
| Amozoc | 79 | 145 | AMOZ-0001704 a 0001848 |
| San Andrés Cholula | 121 | 341 | MSAC-0003298 a 0003638 |
| Cuautlancingo | 96 | 68 | MCUA-0003128 a 0003195 |
| San Pedro Cholula | 102 | 246 | MSPC-0002829 a 0003074 |
| Coronango | 49 | 75 | MCOR-0000986 a 0001060 |
| Santa Clara Ocoyucan | 39 | 71 | MSCO-0001095 a 0001165 |
| Central de Abastos | 56 | 15 | CEAB-0000510 a 0000524 |
| Parques y Jardines | 38 | 15 | PYJR-0000294 a 0000308 |
| OOSL | 0 | 90 | OOSL-0001839 a 0001928 |

- **OOSL:** no se borró nada. Renumeró 84 de 91 folios porque la base tenía huecos. Después, con un script de una sola vez (no está en el repo), se dejaron los 90 registros de noviembre con Ruta `Recolección diferenciada` (130) y Operador `Operador OOSLMP` (301). Antes tenían rutas y operadores reales (Centro 1, Parque Analco, etc.). Respaldo de ese estado: `noviembre-revision/backup/OOSL_ruta_operador_antes_noviembre2026.json`. `reconciliar_mes.ts` solo aplica ruta y operador con `organismo: true`, y entonces no compara contra el Excel.
- **Cuautlancingo:** el Excel trae `FOLIO CON EL QUE INICIAR` = `MCUA-0002293`. `reconciliar_mes.ts` usó primero el de la base (`MCUA-0003128`), y después se corrigió con `noviembre-revision/cuautlancingo_folio_inicial_2293.ts` (dry run por default, `--ejecutar` en firme). La numeración de la base viene en tramos (1 a 2297, 2640 a 2774 y 2951 en adelante) y los folios 2293 a 2297 los ocupaban 5 registros del 1 y 2 de octubre, por lo que el script:
  - Movió esos 5 registros de octubre a `MCUA-0002946` a `0002950`, el hueco libre justo antes del tramo 2951.
  - Dejó noviembre en `MCUA-0002293` a `0002360`, consecutivo y por `fecha_entrada`.
  - **No** tocó los 6 registros de diciembre (`MCUA-0003196` a `0003201`) ni `folio_sequences` (3201), para que la app no choque con el tramo 2640 a 2774.
  - Respaldo en `backup/MCUA_folio_inicial_2293_antes.json`. Logs: `mcua_2293_dryrun.log` y `mcua_2293_execution.log`.
  - ⚠️ **Efecto en los scripts generales:** `ultimoFolioAntesDelMes` toma el mayor folio anterior al mes. Para diciembre eso da 3127 (octubre) y no 2360, y `analizar_mes.ts` de noviembre ahora muestra `3128` como esperado y un aviso de "NO coincide". Con el Excel de diciembre de Cuautlancingo hay que revisar el folio inicial a mano: o continúa la serie de Héctor (2361) o la de la base (3128).
- Logs en `noviembre-revision/`: `dryrun_output.log`, `execution_output.log` y `verificacion_output.log`. Backups en `noviembre-revision/backup/`.

## Problemas conocidos

- **Celdas de fecha/hora mezcladas.** Algunos Excel traen números de serie de Excel y otros texto `d/m/yyyy`. El texto formateado de las celdas numéricas puede venir como `H:mm` sin segundos, y entonces no coincide con Supabase. Por eso el parser lee los valores crudos (`raw: true`) y convierte el número de serie a segundos exactos.
- **Unique constraint de `folio`:** por eso la renumeración usa la fase `TMP-`. Si el proceso se corta a la mitad, pueden quedar folios `TMP-…`. Reparar asignando los siguientes números libres, como hizo `fix_stuck_temp_folios_august_2026.ts`.
- **Folios en vivo mientras se renumera:** la app sigue generando folios. Se actualiza `folio_sequences` al final, y los registros de hoy no se tocan.
- **RLS:** el borrado debe usar la `SUPABASE_SERVICE_ROLE_KEY`. Con la clave anon el borrado no falla pero no borra, y por eso el script verifica el conteo.
- **Excel inconsistente** (`bruto - camión` ≠ `RSU`): se respeta el RSU porque cuenta para el `OBJETIVO`.
- **Prefijos mezclados** en la misma `clave_empresa` (`PALA-…`): filtrar siempre por `like 'PREFIJO-%'` al buscar el último folio.

## Estructura de carpetas

```
scripts/revision/
├── README_REVISION_MENSUAL.md   ← este documento
├── analizar_mes.ts              ← GENERAL: análisis solo lectura
├── reconciliar_mes.ts           ← GENERAL: backup, borrado, pesos, renumeración
├── lib/revision-comun.ts        ← código compartido
├── convert_and_compare.ts       ← junio (histórico)
├── delete_extra_and_renumber.ts ← junio (histórico)
├── backup/                      ← borrados de junio
├── julio-revision/              ← Excel + _extract.py / _diff.py
├── agosto-revision/             ← scripts del mes (histórico), CSV, reportes, backups
├── septiembre-revision/         ← script del mes (histórico), backups, log
├── octubre-revision/            ← Excel, config.json, dryrun_output.log, backup/
└── noviembre-revision/          ← Excel, config.json, logs (dry run, ejecución, verificación), backup/
```
