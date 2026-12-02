/**
 * Noviembre 2026, Cuautlancingo: iniciar el mes en MCUA-0002293 (folio del Excel de Héctor).
 *
 * Esos folios (2293..2297) los ocupan 5 registros del 1 y 2 de octubre, así que:
 *   1. Esos 5 registros de octubre se mueven a MCUA-0002946..0002950 (hueco libre justo antes
 *      del tramo 2951.. de octubre; son los más antiguos de octubre, se conserva el orden).
 *   2. Los registros de noviembre (por fecha_entrada) pasan a MCUA-0002293..
 * No se tocan los registros de diciembre ni folio_sequences (queda en 3201): así la app no
 * choca con el tramo 2640..2774 de agosto/septiembre.
 *
 * Uso (dry run por default):
 *   npx tsx scripts/revision/noviembre-revision/cuautlancingo_folio_inicial_2293.ts 2026-11
 *   npx tsx scripts/revision/noviembre-revision/cuautlancingo_folio_inicial_2293.ts 2026-11 --ejecutar
 */
import fs from 'fs'
import path from 'path'
import { crearContexto, traerRegistros, porFecha, formatFolio, numFolio, DbRow } from '../lib/revision-comun.ts'

const ctx = crearContexto()
const DRY = !ctx.ejecutar
const CLAVE = 8
const PREFIJO = 'MCUA'
const INICIO_NOV = 2293
const OCT_ACTUALES = [2293, 2294, 2295, 2296, 2297]
const OCT_DESTINO_INICIO = 2946

async function todosLosFolios(): Promise<Map<number, string>> {
  const m = new Map<number, string>()
  for (let from = 0; ; from += 1000) {
    const { data, error } = await ctx.supabase.from('registros').select('id,folio').eq('clave_empresa', CLAVE).range(from, from + 999).order('id')
    if (error) { console.error(error); process.exit(1) }
    for (const r of data!) { const n = numFolio(r.folio); if (r.folio.startsWith(`${PREFIJO}-`) && !Number.isNaN(n)) m.set(n, r.id) }
    if (data!.length < 1000) break
  }
  return m
}

async function main() {
  console.log(DRY ? '🔎 DRY RUN (no se modifica la base)\n' : '🔥 EJECUCIÓN REAL\n')

  const nov = (await traerRegistros(ctx, CLAVE, ctx.start, ctx.end)).filter(r => r.folio.startsWith(`${PREFIJO}-`)).sort(porFecha)
  const { data: octData, error } = await ctx.supabase.from('registros').select('*').eq('clave_empresa', CLAVE).in('folio', OCT_ACTUALES.map(n => formatFolio(PREFIJO, n)))
  if (error) { console.error(error); process.exit(1) }
  const oct = ((octData ?? []) as DbRow[]).sort(porFecha)

  console.log(`Noviembre: ${nov.length} registros (${nov[0]?.folio} -> ${nov[nov.length - 1]?.folio})`)
  console.log(`Octubre a mover: ${oct.length} registros: ${oct.map(r => `${r.folio}@${r.fecha_entrada.slice(0, 16)}`).join(', ')}`)
  if (oct.length !== OCT_ACTUALES.length) { console.error('❌ No se encontraron los 5 registros de octubre esperados.'); process.exit(1) }
  if (oct.some(r => new Date(r.fecha_entrada) >= new Date(ctx.start))) { console.error('❌ Alguno de los 5 no es anterior a noviembre.'); process.exit(1) }

  // Plan
  const plan = [
    ...oct.map((r, i) => ({ id: r.id, oldFolio: r.folio, newFolio: formatFolio(PREFIJO, OCT_DESTINO_INICIO + i), fecha: r.fecha_entrada, grupo: 'octubre' })),
    ...nov.map((r, i) => ({ id: r.id, oldFolio: r.folio, newFolio: formatFolio(PREFIJO, INICIO_NOV + i), fecha: r.fecha_entrada, grupo: 'noviembre' })),
  ]

  // Los folios destino no pueden estar ocupados por registros que no se mueven
  const movidos = new Set(plan.map(p => p.id))
  const ocupados = await todosLosFolios()
  const choques = plan.filter(p => { const holder = ocupados.get(numFolio(p.newFolio)); return holder && !movidos.has(holder) })
  if (choques.length) {
    console.error(`❌ ${choques.length} folio(s) destino ya están ocupados por registros que no se mueven:`, choques.slice(0, 10).map(c => c.newFolio))
    process.exit(1)
  }
  // El destino de octubre debe quedar después de los de octubre más antiguos y antes de 2951 (continuidad)
  const sig = ocupados.get(OCT_DESTINO_INICIO + oct.length)
  console.log(`Folio siguiente a los 5 de octubre (${formatFolio(PREFIJO, OCT_DESTINO_INICIO + oct.length)}): ${sig ? 'existe (registro de octubre)' : 'NO existe'}`)

  const ultimoNov = INICIO_NOV + nov.length - 1
  console.log(`\nOctubre: ${oct.map(r => r.folio).join(', ')} -> ${formatFolio(PREFIJO, OCT_DESTINO_INICIO)}..${formatFolio(PREFIJO, OCT_DESTINO_INICIO + oct.length - 1)}`)
  console.log(`Noviembre: ${formatFolio(PREFIJO, INICIO_NOV)} -> ${formatFolio(PREFIJO, ultimoNov)} (${nov.length} folios)`)
  console.log(`Total de registros que cambian de folio: ${plan.length}`)

  const backup = path.join(ctx.backupDir, 'MCUA_folio_inicial_2293_antes.json')
  fs.writeFileSync(backup, JSON.stringify([...oct, ...nov], null, 2), 'utf8')
  console.log(`💾 Respaldo: ${backup}`)

  if (DRY) { console.log('\n[DRY] Nada se modificó.'); return }

  for (const p of plan) {
    const { error } = await ctx.supabase.from('registros').update({ folio: `TMP-${p.id.slice(0, 8)}` }).eq('id', p.id)
    if (error) { console.error(`❌ Error asignando folio temporal a ${p.id}:`, error); process.exit(1) }
  }
  for (const p of plan) {
    const { error } = await ctx.supabase.from('registros').update({ folio: p.newFolio }).eq('id', p.id)
    if (error) { console.error(`❌ Error asignando folio final a ${p.id} (${p.newFolio}):`, error); process.exit(1) }
  }
  console.log('✅ Renumeración aplicada.')
}

main().catch(e => { console.error(e); process.exit(1) })
