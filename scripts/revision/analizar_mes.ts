/**
 * SOLO LECTURA. Compara cada Excel del mes contra Supabase (por fecha_entrada, no por folio).
 *
 * Uso: npx tsx scripts/revision/analizar_mes.ts 2026-10
 *
 * Lee <mes>-revision/config.json. Por empresa imprime: filas Excel vs base, SOBRAN, FALTAN,
 * pesos distintos, total RSU vs OBJETIVO, y el folio con el que debe iniciar el mes.
 */

import path from 'path'
import fs from 'fs'
import { crearContexto, leerExcel, traerRegistros, ultimoFolioAntesDelMes, dbSeconds, formatFolio, numFolio, DbRow } from './lib/revision-comun.ts'

const ctx = crearContexto()
const neto = (r: DbRow) => (Number(r.peso_entrada) - Number(r.peso_salida)) / 1000

async function main() {
  console.log(`Revisión ${ctx.nombreMes} ${ctx.anio} (hora México): ${ctx.start} -> ${ctx.end}`)

  for (const t of ctx.targets) {
    const { file, claveEmpresa, prefijo, organismo } = t
    console.log(`\n=== ${file ?? 'ORGANISMO'} (${prefijo}, clave ${claveEmpresa}) ===`)

    const todos = await traerRegistros(ctx, claveEmpresa, ctx.start, ctx.end)
    const db = todos.filter(r => r.folio.startsWith(`${prefijo}-`))
    const otros = todos.length - db.length
    if (otros > 0) console.log(`  ℹ️ ${otros} registro(s) del mes con otro prefijo en esta clave (no se tocan)`)

    const ultimoAnterior = await ultimoFolioAntesDelMes(ctx, claveEmpresa, prefijo)
    const esperadoInicio = formatFolio(prefijo, ultimoAnterior + 1)

    if (organismo || !file) {
      const nums = db.map(r => numFolio(r.folio))
      console.log(`  DB: ${db.length} registros | último folio del mes anterior: ${ultimoAnterior === 0 ? 'N/A' : formatFolio(prefijo, ultimoAnterior)} | debe iniciar en ${esperadoInicio}`)
      if (nums.length) console.log(`  Folios actuales: ${Math.min(...nums)}..${Math.max(...nums)}`)
      const c: Record<string, number> = {}
      db.forEach(r => { const k = `${r.ruta} | ${r.operador}`; c[k] = (c[k] || 0) + 1 })
      console.log('  Ruta | Operador actuales:', c)
      continue
    }

    const filePath = path.join(ctx.dir, file)
    if (!fs.existsSync(filePath)) {
      console.error(`  ❌ No se encontró ${filePath}`)
      continue
    }
    const ex = leerExcel(filePath)
    const exSecs = new Set(ex.rows.map(r => r.seconds))
    const dbSecs = new Set(db.map(dbSeconds))
    const sobran = db.filter(r => !exSecs.has(dbSeconds(r)))
    const faltan = ex.rows.filter(r => !dbSecs.has(r.seconds))
    const duplicadosExcel = ex.rows.length - exSecs.size
    const duplicadosDb = db.length - dbSecs.size

    const sumExcel = ex.rows.reduce((s, r) => s + (Number.isNaN(r.rsuKg) ? 0 : r.rsuKg), 0) / 1000
    const netoCoincide = db.filter(r => exSecs.has(dbSeconds(r))).reduce((s, r) => s + neto(r), 0)
    const netoSobran = sobran.reduce((s, r) => s + neto(r), 0)

    console.log(`  Excel: ${ex.rows.length} filas | DB: ${db.length} | OBJETIVO: ${ex.objetivo ?? 'N/A'} t`)
    console.log(`  Suma RSU Excel: ${sumExcel.toFixed(2)} t | DB que coincide con Excel: ${netoCoincide.toFixed(2)} t`)
    console.log(`  SOBRAN en DB (se borrarían): ${sobran.length} (${netoSobran.toFixed(2)} t) | FALTAN en DB: ${faltan.length} | sin parsear: ${ex.sinParsear.length} | timestamps repetidos Excel/DB: ${duplicadosExcel}/${duplicadosDb}`)
    sobran.slice(0, 3).forEach(r => console.log(`     sobra ${r.folio} ${r.fecha_entrada}`))
    faltan.slice(0, 5).forEach(r => console.log(`     FALTA ${r.folio} (${new Date(r.seconds * 1000).toISOString()})`))
    ex.sinParsear.slice(0, 5).forEach(f => console.log(`     ⚠️ sin parsear fecha/hora: ${f}`))

    const exBySec = new Map(ex.rows.map(r => [r.seconds, r]))
    let pesosDistintos = 0
    for (const r of db) {
      const e = exBySec.get(dbSeconds(r))
      if (!e) continue
      if (Math.abs(neto(r) - e.rsuKg / 1000) > 0.011) {
        pesosDistintos++
        if (pesosDistintos <= 5) console.log(`     PESO DIFERENTE ${r.folio} (excel ${e.folio}): excel=${(e.rsuKg / 1000).toFixed(3)} t, db=${neto(r).toFixed(3)} t`)
      }
    }
    if (pesosDistintos > 5) console.log(`     ... y ${pesosDistintos - 5} más con peso diferente`)

    const nKeep = db.length - sobran.length
    console.log(`  Último folio del mes anterior: ${ultimoAnterior === 0 ? 'N/A' : formatFolio(prefijo, ultimoAnterior)} -> el mes debe iniciar en ${esperadoInicio} y terminar en ${formatFolio(prefijo, ultimoAnterior + nKeep + faltan.length)}`)
    const okInicio = ex.inicio === esperadoInicio
    console.log(`  "FOLIO CON EL QUE INICIAR" del Excel: ${ex.inicio ?? 'N/A'} ${okInicio ? '✔ coincide' : '⚠️ NO coincide (se usa el de la base)'}`)
    if (Math.abs(sumExcel - netoCoincide) > 0.05) console.log(`  ⚠️ Suma Excel (${sumExcel.toFixed(2)}) ≠ DB que coincide (${netoCoincide.toFixed(2)}): revisar PESO DIFERENTE / FALTAN`)
  }
}

main().catch(e => { console.error(e); process.exit(1) })
