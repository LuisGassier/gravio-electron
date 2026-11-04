/**
 * Cierre mensual (hora México). Por cada empresa de <mes>-revision/config.json:
 *
 * CONCEPTOS (con Excel):
 *  1. Respalda a JSON todos los registros del mes y los posteriores.
 *  2. Borra de Supabase los del mes cuyo fecha_entrada NO está en el Excel (se compara por
 *     fecha_entrada, no por folio: el Excel trae los folios "viejos").
 *  3. Corrige pesos de los conservados cuyo neto no coincide con "Peso RSU" del Excel.
 *  4. Renumera consecutivo por fecha_entrada desde (último folio del mes anterior en la base + 1)
 *     y CONTINÚA en cascada con TODOS los registros posteriores al mes hasta hoy (incluidos los de hoy).
 *
 * ORGANISMO (organismo: true, sin Excel): no borra ni crea. Renumera igual que arriba y deja
 *  todos los registros del mes con la ruta/operador del config.
 *
 * Los faltantes del Excel NO se crean (solo se avisa).
 * Solo se tocan registros cuyo folio empieza con el prefijo de la empresa.
 *
 * Uso:
 *   npx tsx scripts/revision/reconciliar_mes.ts 2026-10               # dry run (respalda, no modifica la base)
 *   npx tsx scripts/revision/reconciliar_mes.ts 2026-10 --ejecutar    # en firme
 *   Opcional: --excluir-hoy  no arrastra/renumera los registros de hoy
 */

import fs from 'fs'
import path from 'path'
import {
  crearContexto, leerExcel, traerRegistros, ultimoFolioAntesDelMes, dbSeconds, porFecha, formatFolio, numFolio,
  DbRow, ExcelRow,
} from './lib/revision-comun.ts'

const ctx = crearContexto()
const DRY = !ctx.ejecutar

function esHoy(fechaISO: string): boolean {
  const tz = { timeZone: 'America/Mexico_City' }
  return new Date().toLocaleDateString('en-CA', tz) === new Date(fechaISO).toLocaleDateString('en-CA', tz)
}

// Corrección de pesos de un registro conservado, según el Excel (tolerancia 10 kg).
function planPeso(db: DbRow, ex: ExcelRow): { peso_entrada: number; peso_salida: number; nota: string } | null {
  const netoDb = Math.round(Number(db.peso_entrada) - Number(db.peso_salida))
  if (Math.abs(netoDb - ex.rsuKg) <= 10) return null
  const netoExcel = Math.round(ex.bruto - ex.camion)
  if (Math.abs(netoExcel - ex.rsuKg) <= 10) return { peso_entrada: ex.bruto, peso_salida: ex.camion, nota: 'bruto/camión del Excel' }
  if (Math.abs(-netoExcel - ex.rsuKg) <= 10) return { peso_entrada: ex.camion, peso_salida: ex.bruto, nota: 'bruto/camión invertidos para que el neto sea positivo' }
  return { peso_entrada: ex.bruto, peso_salida: ex.bruto - ex.rsuKg, nota: `⚠️ EXCEL INCONSISTENTE (bruto ${ex.bruto} - camión ${ex.camion} != RSU ${ex.rsuKg}); se respeta RSU y bruto` }
}

async function run() {
  console.log(DRY ? '🔎 MODO DRY RUN (no se modifica la base)\n' : '🔥 MODO EJECUCIÓN REAL\n')
  console.log(`Revisión ${ctx.nombreMes} ${ctx.anio} (hora México): ${ctx.start} -> ${ctx.end}`)
  console.log(ctx.excluirHoy ? '⚠️ --excluir-hoy: los registros de hoy no se renumeran\n' : 'Se renumera desde este mes hasta hoy (incluye hoy)\n')
  if (!fs.existsSync(ctx.backupDir)) fs.mkdirSync(ctx.backupDir, { recursive: true })

  for (const t of ctx.targets) {
    const { file, claveEmpresa, prefijo } = t
    const organismo = !!t.organismo
    console.log(`\n=== ${file ?? 'ORGANISMO'} (clave_empresa=${claveEmpresa}, prefijo=${prefijo}${organismo ? ', ORGANISMO' : ''}) ===`)

    let excelRows: ExcelRow[] = []
    let excelInicio: string | null = null
    if (!organismo) {
      if (!file) { console.error('   ❌ Falta "file" en config.json'); continue }
      const filePath = path.join(ctx.dir, file)
      if (!fs.existsSync(filePath)) { console.error(`   ❌ No se encontró: ${filePath}`); continue }
      const ex = leerExcel(filePath)
      if (ex.sinParsear.length > 0) {
        console.error(`   ❌ ${ex.sinParsear.length} fila(s) del Excel sin fecha/hora legible (${ex.sinParsear.slice(0, 5).join(', ')}). Se omite esta empresa por seguridad.`)
        continue
      }
      excelRows = ex.rows
      excelInicio = ex.inicio
    }
    const excelBySec = new Map(excelRows.map(r => [r.seconds, r]))

    // Solo registros con el prefijo de la empresa (no se tocan otros prefijos de la misma clave, p. ej. PALA-)
    const propios = (rows: DbRow[]) => rows.filter(r => r.folio.startsWith(`${prefijo}-`))
    const monthRows = propios(await traerRegistros(ctx, claveEmpresa, ctx.start, ctx.end))
    const afterAll = propios(await traerRegistros(ctx, claveEmpresa, ctx.end))

    // 1. Respaldo completo (mes + posteriores)
    const fullBackup = path.join(ctx.backupDir, `${prefijo}_${ctx.nombreMes}${ctx.anio}_completo.json`)
    fs.writeFileSync(fullBackup, JSON.stringify([...monthRows, ...afterAll], null, 2), 'utf8')
    console.log(`   💾 Respaldo completo: ${fullBackup}`)

    const monthHoy = ctx.excluirHoy ? monthRows.filter(r => esHoy(r.fecha_entrada)) : []
    const monthEvaluar = monthRows.filter(r => !monthHoy.includes(r))
    const afterRows = afterAll.filter(r => !ctx.excluirHoy || !esHoy(r.fecha_entrada)).sort(porFecha)
    const afterHoy = afterAll.filter(r => !afterRows.includes(r))
    ;[...monthHoy, ...afterHoy].forEach(r => console.log(`   ⏭️  Excluido por ser de HOY: ${r.folio} (${r.fecha_entrada})`))

    const toDelete = organismo ? [] : monthEvaluar.filter(r => !excelBySec.has(dbSeconds(r)))
    const toKeep = monthEvaluar.filter(r => organismo || excelBySec.has(dbSeconds(r)))
    const dbSecs = new Set(monthRows.map(dbSeconds))
    const faltantes = excelRows.filter(e => !dbSecs.has(e.seconds))

    console.log(`   Excel: ${organismo ? 'N/A' : excelRows.length} | Supabase (${ctx.nombreMes}): ${monthEvaluar.length}`)
    console.log(`   A borrar (no están en el Excel): ${toDelete.length}`)
    console.log(`   A conservar y renumerar: ${toKeep.length}`)
    if (faltantes.length > 0) {
      console.log(`   ⚠️ ${faltantes.length} fila(s) del Excel NO existen en Supabase (no se crean):`)
      faltantes.slice(0, 5).forEach(e => console.log(`      - ${e.folio}`))
    }

    // 2. Borrado
    if (toDelete.length > 0) {
      const delBackup = path.join(ctx.backupDir, `${prefijo}_borrados_${ctx.nombreMes}${ctx.anio}.json`)
      fs.writeFileSync(delBackup, JSON.stringify(toDelete, null, 2), 'utf8')
      console.log(`   💾 Respaldo de borrados: ${delBackup}`)
      if (!DRY) {
        const ids = toDelete.map(r => r.id)
        let borrados = 0
        for (let i = 0; i < ids.length; i += 50) {
          const lote = ids.slice(i, i + 50)
          const { data, error } = await ctx.supabase.from('registros').delete().in('id', lote).select('id')
          if (error) { console.error('   ❌ Error borrando lote:', error); process.exit(1) }
          if (!data || data.length !== lote.length) {
            console.error(`   ❌ Se esperaba borrar ${lote.length} y se borraron ${data?.length ?? 0}. Se detiene antes de renumerar (¿RLS?).`)
            process.exit(1)
          }
          borrados += data.length
        }
        console.log(`   🗑️  Borrados: ${borrados}`)
      } else {
        console.log(`   [DRY] Se borrarían ${toDelete.length} registros`)
        toDelete.slice(0, 5).forEach(r => console.log(`      - ${r.folio} (${r.fecha_entrada})`))
        if (toDelete.length > 5) console.log(`      ... y ${toDelete.length - 5} más`)
      }
    }

    if (toKeep.length === 0) { console.log('   (no hay registros que renumerar)'); continue }

    // 3. Corrección de pesos (solo conceptos con Excel)
    const sorted = [...toKeep].sort(porFecha)
    if (!organismo) {
      const fixes = sorted.map(r => ({ r, fix: planPeso(r, excelBySec.get(dbSeconds(r))!) })).filter(x => x.fix)
      if (fixes.length > 0) {
        console.log(`   ⚖️  Correcciones de peso: ${fixes.length}`)
        for (const { r, fix } of fixes) {
          console.log(`      ${r.folio}: entrada ${r.peso_entrada}->${fix!.peso_entrada}, salida ${r.peso_salida}->${fix!.peso_salida} (${fix!.nota})`)
          if (!DRY) {
            const { error } = await ctx.supabase.from('registros').update({ peso_entrada: fix!.peso_entrada, peso_salida: fix!.peso_salida }).eq('id', r.id)
            if (error) { console.error(`   ❌ Error corrigiendo peso de ${r.folio}:`, error); process.exit(1) }
          }
        }
      }
    }

    // 4. Renumeración consecutiva: mes + cascada de posteriores
    const lastBefore = await ultimoFolioAntesDelMes(ctx, claveEmpresa, prefijo)
    const startNum = lastBefore + 1
    if (afterRows.length > 0) console.log(`   ↳ Cascada: ${afterRows.length} registro(s) posteriores a ${ctx.nombreMes} hasta hoy.`)

    const plan = [...sorted, ...afterRows].map((r, i) => ({ id: r.id, oldFolio: r.folio, newFolio: formatFolio(prefijo, startNum + i), fecha_entrada: r.fecha_entrada }))
    const changed = plan.filter(p => p.oldFolio !== p.newFolio)
    const lastMesNum = startNum + sorted.length - 1
    const lastAllNum = startNum + plan.length - 1

    // Los excluidos (--excluir-hoy) conservan su folio: no pueden caer dentro del rango nuevo
    const excluidos = [...monthHoy, ...afterHoy]
    const choque = excluidos.find(r => { const n = numFolio(r.folio); return n >= startNum && n <= lastAllNum })
    if (choque) {
      console.error(`   ❌ El folio ${choque.folio} (excluido por ser de hoy) cae dentro del rango nuevo ${formatFolio(prefijo, startNum)}..${formatFolio(prefijo, lastAllNum)}. Se omite la renumeración de esta empresa; corre sin --excluir-hoy.`)
      continue
    }

    console.log(`   🔢 Último folio del mes anterior en la base: ${lastBefore === 0 ? 'N/A' : formatFolio(prefijo, lastBefore)}`)
    if (excelInicio) {
      const ok = excelInicio === formatFolio(prefijo, startNum)
      console.log(`   🔢 "FOLIO CON EL QUE INICIAR" del Excel: ${excelInicio} ${ok ? '✔ coincide' : `⚠️ NO coincide (se usa ${formatFolio(prefijo, startNum)})`}`)
    }
    console.log(`   🔢 ${ctx.nombreMes}: ${formatFolio(prefijo, startNum)} -> ${formatFolio(prefijo, lastMesNum)} (${sorted.length} folios)`)
    if (afterRows.length > 0) console.log(`   🔢 Posteriores continúan: ${formatFolio(prefijo, lastMesNum + 1)} -> ${formatFolio(prefijo, lastAllNum)}`)
    console.log(`   🔢 Folios que cambian: ${changed.length} de ${plan.length}`)

    if (!DRY && changed.length > 0) {
      // Fase temporal para no chocar con el unique constraint de folio
      for (const p of changed) {
        const { error } = await ctx.supabase.from('registros').update({ folio: `TMP-${p.id.slice(0, 8)}` }).eq('id', p.id)
        if (error) { console.error(`   ❌ Error asignando folio temporal a ${p.id}:`, error); process.exit(1) }
      }
      for (const p of changed) {
        const { error } = await ctx.supabase.from('registros').update({ folio: p.newFolio }).eq('id', p.id)
        if (error) { console.error(`   ❌ Error asignando folio final a ${p.id}:`, error); process.exit(1) }
      }
      console.log('   ✅ Renumeración aplicada.')
    } else if (DRY) {
      console.log('   [DRY] Ejemplos de cambio de folio:')
      changed.slice(0, 5).forEach(p => console.log(`      ${p.oldFolio} -> ${p.newFolio} (${p.fecha_entrada})`))
      if (changed.length > 5) console.log(`      ... y ${changed.length - 5} más`)
    }

    // 5. Organismo: ruta y operador fijos
    if (organismo) {
      const o = ctx.organismoCfg
      const pendientes = sorted.filter(r => r.ruta !== o.ruta || r.operador !== o.operador || r.clave_ruta !== o.clave_ruta || r.clave_operador !== o.clave_operador)
      console.log(`   🧭 Registros a dejar con Ruta "${o.ruta}" y Operador "${o.operador}": ${pendientes.length} de ${sorted.length}`)
      if (!DRY && pendientes.length > 0) {
        const ids = pendientes.map(r => r.id)
        for (let i = 0; i < ids.length; i += 50) {
          const { error } = await ctx.supabase.from('registros')
            .update({ ruta: o.ruta, clave_ruta: o.clave_ruta, operador: o.operador, clave_operador: o.clave_operador })
            .in('id', ids.slice(i, i + 50))
          if (error) { console.error('   ❌ Error actualizando ruta/operador:', error); process.exit(1) }
        }
        console.log('   ✅ Ruta/operador actualizados.')
      }
    }

    // 6. folio_sequences: el siguiente folio que genere la app continúa después del último
    const maxExcluido = excluidos.reduce((mx, r) => Math.max(mx, numFolio(r.folio) || 0), 0)
    const lastNum = Math.max(lastAllNum, maxExcluido)
    console.log(`   📌 folio_sequences.ultimo_numero -> ${lastNum}`)
    if (!DRY) {
      const { error } = await ctx.supabase.from('folio_sequences').update({ ultimo_numero: lastNum, updated_at: new Date().toISOString() }).eq('clave_empresa', claveEmpresa)
      if (error) console.error(`   ⚠️ No se pudo actualizar folio_sequences para clave_empresa=${claveEmpresa}:`, error)
    }
  }

  console.log('\n\n✨ Proceso finalizado.', DRY ? '(DRY RUN, nada se modificó)' : '(cambios aplicados en Supabase)')
}

run().catch(err => { console.error('Error fatal:', err); process.exit(1) })
