/**
 * Cierre de septiembre 2026 (hora México). Para los 8 conceptos con Excel oficial + OOSLMP:
 *
 * CONCEPTOS (Amozoc, San Andrés Cholula, Cuautlancingo, San Pedro Cholula, Coronango,
 *            Santa Clara Ocoyucan, Central de Abastos, Parques y Jardines):
 *  1. Respalda a JSON todos los registros de septiembre de la empresa.
 *  2. Borra de Supabase los registros de septiembre cuyo fecha_entrada NO aparece en el Excel
 *     (se compara por fecha_entrada, no por folio: el Excel trae los folios "viejos").
 *  3. Corrige pesos de los registros conservados cuyo neto no coincide con "Peso RSU" del Excel.
 *  4. Renumera los folios conservados, consecutivos por fecha_entrada, continuando desde el último
 *     folio de agosto en la base (no desde el "FOLIO CON EL QUE INICIAR" del Excel, que en
 *     Cuautlancingo quedó con el valor viejo de julio).
 *
 * OOSLMP (organismo, clave_empresa 4):
 *  - NO borra ni crea nada. Renumera consecutivo desde el último folio de agosto y deja TODOS los
 *    registros de septiembre con Ruta "Recolección diferenciada" y Operador "Operador OOSLMP".
 *
 * NO se tocan: PALA-CUAUTLANCINGO, Municipio de Huejotzingo, Municipio de Tecali de Herrera
 * (ni ningún concepto que no esté en FILES).
 *
 * DRY_RUN=true (default) solo imprime y respalda, sin tocar la base de datos.
 * DRY_RUN=false ejecuta en firme.
 * INCLUDE_TODAY=true también arrastra/renumera registros de HOY (por default se excluyen).
 */

import XLSX from 'xlsx'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createClient } from '@supabase/supabase-js'
import dotenv from 'dotenv'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

dotenv.config({ path: path.join(__dirname, '../../../.env.backfill') })
dotenv.config({ path: path.join(__dirname, '../../../.env') })

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || ''
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
const DRY_RUN = process.env.DRY_RUN !== 'false'
const INCLUDE_TODAY = process.env.INCLUDE_TODAY === 'true'

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('Faltan SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY')
  process.exit(1)
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } })

const REVISION_DIR = __dirname
const BACKUP_DIR = path.join(REVISION_DIR, 'backup')

const MONTH_START = '2026-09-01T06:00:00Z' // 1/sep 00:00 México
const MONTH_END = '2026-10-01T06:00:00Z'   // 1/oct 00:00 México

// Ruta y operador que deben tener TODOS los registros del organismo (mismos que julio/agosto)
const OOSL_RUTA = { ruta: 'Recolección diferenciada', clave_ruta: 130 }
const OOSL_OPERADOR = { operador: 'Operador OOSLMP', clave_operador: 301 }

interface Target { file: string; claveEmpresa: number; prefijo: string; organismo?: boolean }

const FILES: Target[] = [
  { file: 'Municipio de Amozoc.xlsx', claveEmpresa: 6, prefijo: 'AMOZ' },
  { file: 'Municipio San Andrés Cholula.xlsx', claveEmpresa: 7, prefijo: 'MSAC' },
  { file: 'Municipio de Cuautlancingo.xlsx', claveEmpresa: 8, prefijo: 'MCUA' },
  { file: 'Municipio de San Pedro Cholula.xlsx', claveEmpresa: 10, prefijo: 'MSPC' },
  { file: 'Municipio de Coronango.xlsx', claveEmpresa: 12, prefijo: 'MCOR' },
  { file: 'Municipio de Santa Clara Ocoyucan.xlsx', claveEmpresa: 11, prefijo: 'MSCO' },
  { file: 'Central de Abastos (1).xlsx', claveEmpresa: 5, prefijo: 'CEAB' },
  { file: 'Parques y Jardines (1).xlsx', claveEmpresa: 3, prefijo: 'PYJR' },
  { file: 'OOSLMP.xlsx', claveEmpresa: 4, prefijo: 'OOSL', organismo: true },
]

// Acepta dd/m/yyyy o m/d/yy (cuando Excel reformateó la celda como fecha) + H:mm:ss (hora México, UTC-6)
function excelDateTimeToUTCMillis(fecha: string, hora: string): number | null {
  let d: string, mo: string, y: string
  const dmy = fecha.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  const mdy = fecha.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/)
  if (dmy) {
    ;[, d, mo, y] = dmy
  } else if (mdy) {
    ;[, mo, d, y] = mdy
    y = `20${y}`
  } else {
    return null
  }
  const hm = hora.match(/^(\d{1,2}):(\d{2}):(\d{2})$/)
  if (!hm) return null
  const [, hh, mm, ss] = hm
  return Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(hh) + 6, Number(mm), Number(ss))
}

const toNum = (v: any): number => parseFloat((v ?? '').toString().replace(/,/g, '').trim())

interface ExcelRow {
  folio: string
  seconds: number
  bruto: number
  camion: number
  rsuKg: number
}

// Los Excel de septiembre traen encabezados arriba (FOLIO ANTERIOR, OBJETIVO...) salvo OOSLMP,
// así que se ubica la fila de encabezado "Folio" en vez de asumir un índice fijo.
// "FOLIO CON EL QUE INICIAR" del Excel (la celda debajo de la etiqueta). El OOSLMP no lo trae.
function readExcelStartFolio(filePath: string): string | null {
  const wb = XLSX.readFile(filePath)
  const rows: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false })
  const i = rows.findIndex(r => (r?.[0] ?? '').toString().includes('FOLIO CON EL QUE INICIAR'))
  return i >= 0 ? (rows[i + 1]?.[0] ?? '').toString().trim() || null : null
}

function readExcelRows(filePath: string): ExcelRow[] {
  const wb = XLSX.readFile(filePath)
  const ws = wb.Sheets[wb.SheetNames[0]]
  const rows: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false })
  const headerIdx = rows.findIndex(r => (r?.[0] ?? '').toString().trim().toLowerCase() === 'folio')
  if (headerIdx < 0) throw new Error(`No se encontró la fila de encabezado "Folio" en ${filePath}`)

  const result: ExcelRow[] = []
  for (const r of rows.slice(headerIdx + 1)) {
    if (!r || r.length === 0) continue
    const folio = (r[0] ?? '').toString().trim()
    if (!folio || /^(total|folio)$/i.test(folio)) continue
    const millis = excelDateTimeToUTCMillis((r[5] ?? '').toString().trim(), (r[6] ?? '').toString().trim())
    if (millis === null) {
      console.error(`   ⚠️ No se pudo parsear fecha/hora para folio ${folio}`)
      continue
    }
    result.push({
      folio,
      seconds: Math.floor(millis / 1000),
      bruto: toNum(r[7]),
      camion: toNum(r[8]),
      rsuKg: Math.round(toNum(r[9]) * 1000),
    })
  }
  return result
}

interface DbRow {
  id: string
  folio: string
  fecha_entrada: string
  peso_entrada: number | null
  peso_salida: number | null
  [key: string]: any
}

const dbSeconds = (r: DbRow) => Math.floor(new Date(r.fecha_entrada).getTime() / 1000)
const byFecha = (a: DbRow, b: DbRow) => new Date(a.fecha_entrada).getTime() - new Date(b.fecha_entrada).getTime()

function isToday(fechaEntradaISO: string): boolean {
  const tz = { timeZone: 'America/Mexico_City' }
  return new Date().toLocaleDateString('en-CA', tz) === new Date(fechaEntradaISO).toLocaleDateString('en-CA', tz)
}

function formatFolio(prefijo: string, numero: number): string {
  return `${prefijo}-${numero.toString().padStart(7, '0')}`
}

async function fetchRows(claveEmpresa: number, from: string, to?: string): Promise<DbRow[]> {
  let q = supabase.from('registros').select('*').eq('clave_empresa', claveEmpresa).gte('fecha_entrada', from)
  if (to) q = q.lt('fecha_entrada', to)
  const { data, error } = await q.order('fecha_entrada', { ascending: true })
  if (error) {
    console.error(`Error consultando Supabase para clave_empresa=${claveEmpresa}:`, error)
    process.exit(1)
  }
  return data as DbRow[]
}

// Último folio (numérico) de la empresa antes del mes, filtrando por prefijo exacto para no mezclar
// con otros prefijos de la misma clave_empresa (p. ej. PALA-MCUA-xxxx de agosto en clave 8).
async function getLastFolioBeforeMonth(claveEmpresa: number, prefijo: string): Promise<number> {
  const { data, error } = await supabase
    .from('registros')
    .select('folio')
    .eq('clave_empresa', claveEmpresa)
    .like('folio', `${prefijo}-%`)
    .lt('fecha_entrada', MONTH_START)
    .order('folio', { ascending: false })
    .limit(1)
  if (error) {
    console.error(`Error buscando último folio previo para clave_empresa=${claveEmpresa}:`, error)
    process.exit(1)
  }
  if (!data || data.length === 0) return 0
  const m = (data[0].folio as string).match(/-(\d+)$/)
  if (!m) {
    console.error(`No se pudo parsear folio previo "${data[0].folio}"`)
    process.exit(1)
  }
  return parseInt(m[1], 10)
}

// Plan de corrección de pesos para un registro conservado, según el Excel.
function planWeightFix(db: DbRow, ex: ExcelRow): { peso_entrada: number; peso_salida: number; nota: string } | null {
  const netoDb = Math.round(Number(db.peso_entrada) - Number(db.peso_salida))
  if (Math.abs(netoDb - ex.rsuKg) <= 10) return null // tolerancia 10 kg

  const netoExcel = Math.round(ex.bruto - ex.camion)
  if (Math.abs(netoExcel - ex.rsuKg) <= 10) {
    return { peso_entrada: ex.bruto, peso_salida: ex.camion, nota: 'bruto/camión del Excel' }
  }
  if (Math.abs(-netoExcel - ex.rsuKg) <= 10) {
    // El Excel muestra el RSU en positivo aunque bruto < camión: se invierten entrada/salida.
    return { peso_entrada: ex.camion, peso_salida: ex.bruto, nota: 'bruto/camión invertidos para que el neto sea positivo' }
  }
  // El Excel es inconsistente consigo mismo (bruto - camión != RSU): se respeta el RSU (cuenta para el OBJETIVO).
  return { peso_entrada: ex.bruto, peso_salida: ex.bruto - ex.rsuKg, nota: `⚠️ EXCEL INCONSISTENTE (bruto ${ex.bruto} - camión ${ex.camion} != RSU ${ex.rsuKg}); se respeta RSU y bruto` }
}

async function run() {
  console.log(DRY_RUN ? '🔎 MODO DRY RUN (no se modifica nada)\n' : '🔥 MODO EJECUCIÓN REAL\n')
  if (INCLUDE_TODAY) console.log('⚠️ INCLUDE_TODAY=true: se incluyen registros de hoy en la cascada\n')
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true })

  for (const { file, claveEmpresa, prefijo, organismo } of FILES) {
    const filePath = path.join(REVISION_DIR, file)
    if (!fs.existsSync(filePath)) {
      console.error(`No se encontró: ${filePath}`)
      continue
    }

    console.log(`\n=== ${file} (clave_empresa=${claveEmpresa}, prefijo=${prefijo}${organismo ? ', ORGANISMO' : ''}) ===`)

    const excelRows = readExcelRows(filePath)
    const excelBySeconds = new Map(excelRows.map(r => [r.seconds, r]))

    const monthRows = await fetchRows(claveEmpresa, MONTH_START, MONTH_END)
    const afterAll = await fetchRows(claveEmpresa, MONTH_END)

    // Respaldo completo (septiembre + posteriores) antes de cualquier cambio
    const fullBackupPath = path.join(BACKUP_DIR, `${prefijo}_septiembre2026_completo.json`)
    fs.writeFileSync(fullBackupPath, JSON.stringify([...monthRows, ...afterAll], null, 2), 'utf8')
    console.log(`   💾 Respaldo completo: ${fullBackupPath}`)

    const monthHoy = INCLUDE_TODAY ? [] : monthRows.filter(r => isToday(r.fecha_entrada))
    const monthEvaluar = monthRows.filter(r => !monthHoy.includes(r))
    if (monthHoy.length > 0) {
      console.log(`   ⏭️  Excluidos por ser de HOY (no se tocan): ${monthHoy.length}`)
      monthHoy.forEach(r => console.log(`      - ${r.folio} (${r.fecha_entrada})`))
    }

    const toDelete = organismo ? [] : monthEvaluar.filter(r => !excelBySeconds.has(dbSeconds(r)))
    const toKeep = monthEvaluar.filter(r => organismo || excelBySeconds.has(dbSeconds(r)))
    const faltantes = excelRows.filter(e => !monthRows.some(r => dbSeconds(r) === e.seconds))

    console.log(`   Excel: ${excelRows.length} | Supabase (sept., sin hoy): ${monthEvaluar.length}`)
    console.log(`   A borrar (no están en el Excel): ${toDelete.length}`)
    console.log(`   A conservar y renumerar: ${toKeep.length}`)
    if (faltantes.length > 0) {
      console.log(`   ⚠️ ${faltantes.length} fila(s) del Excel NO existen en Supabase (no se crean):`)
      faltantes.slice(0, 5).forEach(e => console.log(`      - ${e.folio}`))
    }

    // 1. Borrado (con respaldo propio)
    if (toDelete.length > 0) {
      const backupPath = path.join(BACKUP_DIR, `${prefijo}_borrados_septiembre2026.json`)
      fs.writeFileSync(backupPath, JSON.stringify(toDelete, null, 2), 'utf8')
      console.log(`   💾 Respaldo de borrados: ${backupPath}`)

      if (!DRY_RUN) {
        const ids = toDelete.map(r => r.id)
        const batchSize = 50
        let deleted = 0
        for (let i = 0; i < ids.length; i += batchSize) {
          const batch = ids.slice(i, i + batchSize)
          const { data: deletedRows, error } = await supabase.from('registros').delete().in('id', batch).select('id')
          if (error) {
            console.error(`   ❌ Error borrando lote:`, error)
            process.exit(1)
          }
          if (!deletedRows || deletedRows.length !== batch.length) {
            console.error(`   ❌ Se esperaba borrar ${batch.length} filas pero solo se borraron ${deletedRows?.length ?? 0}. Deteniendo antes de renumerar (probable bloqueo de RLS).`)
            process.exit(1)
          }
          deleted += deletedRows.length
        }
        console.log(`   🗑️  Borrados: ${deleted}`)
      } else {
        console.log(`   [DRY] Se borrarían ${toDelete.length} registros`)
        toDelete.slice(0, 5).forEach(r => console.log(`      - ${r.folio} (${r.fecha_entrada})`))
        if (toDelete.length > 5) console.log(`      ... y ${toDelete.length - 5} más`)
      }
    }

    if (toKeep.length === 0) {
      console.log('   (no hay registros que renumerar)')
      continue
    }

    // 2. Correcciones de peso (solo conceptos con Excel de conceptos, no el organismo)
    const sorted = [...toKeep].sort(byFecha)
    if (!organismo) {
      const weightFixes = sorted
        .map(r => ({ r, fix: planWeightFix(r, excelBySeconds.get(dbSeconds(r))!) }))
        .filter(x => x.fix)
      if (weightFixes.length > 0) {
        console.log(`   ⚖️  Correcciones de peso: ${weightFixes.length}`)
        for (const { r, fix } of weightFixes) {
          console.log(`      ${r.folio}: entrada ${r.peso_entrada}->${fix!.peso_entrada}, salida ${r.peso_salida}->${fix!.peso_salida} (${fix!.nota})`)
          if (!DRY_RUN) {
            const { error } = await supabase
              .from('registros')
              .update({ peso_entrada: fix!.peso_entrada, peso_salida: fix!.peso_salida })
              .eq('id', r.id)
            if (error) {
              console.error(`   ❌ Error corrigiendo peso de ${r.folio}:`, error)
              process.exit(1)
            }
          }
        }
      }
    }

    // 3. Renumeración consecutiva desde el último folio de agosto en la base
    const lastBefore = await getLastFolioBeforeMonth(claveEmpresa, prefijo)
    const startNum = lastBefore + 1

    const afterRows = afterAll.filter(r => INCLUDE_TODAY || !isToday(r.fecha_entrada)).sort(byFecha)
    const afterHoy = afterAll.filter(r => !afterRows.includes(r))
    if (afterHoy.length > 0) {
      console.log(`   ⏭️  Registros de octubre que son de HOY, excluidos de la cascada (no se tocan): ${afterHoy.length}`)
      afterHoy.forEach(r => console.log(`      - ${r.folio} (${r.fecha_entrada})`))
    }
    if (afterRows.length > 0) {
      console.log(`   ↳ Se arrastrarán en cascada ${afterRows.length} registro(s) posteriores a septiembre (sin contar hoy).`)
    }

    const renumberPlan = [...sorted, ...afterRows].map((r, i) => ({
      id: r.id,
      oldFolio: r.folio,
      newFolio: formatFolio(prefijo, startNum + i),
      fecha_entrada: r.fecha_entrada,
    }))

    const changed = renumberPlan.filter(p => p.oldFolio !== p.newFolio)
    const lastSeptNum = startNum + sorted.length - 1
    const lastAllNum = startNum + renumberPlan.length - 1
    console.log(`   🔢 Último folio de agosto en la base: ${lastBefore === 0 ? 'N/A' : formatFolio(prefijo, lastBefore)}`)
    const excelStart = readExcelStartFolio(filePath)
    if (excelStart) {
      const ok = excelStart === formatFolio(prefijo, startNum)
      console.log(`   🔢 "FOLIO CON EL QUE INICIAR" del Excel: ${excelStart} ${ok ? '✔ coincide' : `⚠️ NO coincide (se usa ${formatFolio(prefijo, startNum)}, el siguiente al último de agosto en la base)`}`)
    }
    console.log(`   🔢 Septiembre: ${formatFolio(prefijo, startNum)} -> ${formatFolio(prefijo, lastSeptNum)} (${sorted.length} folios)`)
    if (afterRows.length > 0) console.log(`   🔢 Octubre (de hoy) continúa: ${formatFolio(prefijo, lastSeptNum + 1)} -> ${formatFolio(prefijo, lastAllNum)}`)
    console.log(`   🔢 Folios que cambian: ${changed.length} de ${renumberPlan.length}`)

    if (!DRY_RUN && changed.length > 0) {
      // Fase temporal para evitar colisión del unique constraint
      for (const p of renumberPlan) {
        const { error } = await supabase.from('registros').update({ folio: `TMP-${p.id.slice(0, 8)}` }).eq('id', p.id)
        if (error) {
          console.error(`   ❌ Error asignando folio temporal a ${p.id}:`, error)
          process.exit(1)
        }
      }
      for (const p of renumberPlan) {
        const { error } = await supabase.from('registros').update({ folio: p.newFolio }).eq('id', p.id)
        if (error) {
          console.error(`   ❌ Error asignando folio final a ${p.id}:`, error)
          process.exit(1)
        }
      }
      console.log(`   ✅ Renumeración aplicada.`)
    } else if (DRY_RUN) {
      console.log(`   [DRY] Ejemplos de cambio de folio:`)
      changed.slice(0, 5).forEach(p => console.log(`      ${p.oldFolio} -> ${p.newFolio} (${p.fecha_entrada})`))
      if (changed.length > 5) console.log(`      ... y ${changed.length - 5} más`)
    }

    // 4. Organismo: ruta y operador fijos para todos los registros de septiembre
    if (organismo) {
      const needUpdate = sorted.filter(r => r.ruta !== OOSL_RUTA.ruta || r.operador !== OOSL_OPERADOR.operador
        || r.clave_ruta !== OOSL_RUTA.clave_ruta || r.clave_operador !== OOSL_OPERADOR.clave_operador)
      console.log(`   🧭 Registros a dejar con Ruta "${OOSL_RUTA.ruta}" y Operador "${OOSL_OPERADOR.operador}": ${needUpdate.length} de ${sorted.length}`)
      if (!DRY_RUN && needUpdate.length > 0) {
        const ids = needUpdate.map(r => r.id)
        const batchSize = 50
        for (let i = 0; i < ids.length; i += batchSize) {
          const { error } = await supabase
            .from('registros')
            .update({ ...OOSL_RUTA, ...OOSL_OPERADOR })
            .in('id', ids.slice(i, i + batchSize))
          if (error) {
            console.error(`   ❌ Error actualizando ruta/operador:`, error)
            process.exit(1)
          }
        }
        console.log(`   ✅ Ruta/operador actualizados.`)
      }
    }

    // 5. folio_sequences: el siguiente folio no debe chocar con registros de hoy que conservan folio viejo
    const maxExcluded = [...monthHoy, ...afterHoy].reduce((mx, r) => {
      const m = r.folio.match(/-(\d+)$/)
      return m ? Math.max(mx, parseInt(m[1], 10)) : mx
    }, 0)
    const lastNum = Math.max(startNum + renumberPlan.length - 1, maxExcluded)
    console.log(`   📌 folio_sequences.ultimo_numero -> ${lastNum}`)
    if (!DRY_RUN) {
      const { error } = await supabase
        .from('folio_sequences')
        .update({ ultimo_numero: lastNum, updated_at: new Date().toISOString() })
        .eq('clave_empresa', claveEmpresa)
      if (error) console.error(`   ⚠️ No se pudo actualizar folio_sequences para clave_empresa=${claveEmpresa}:`, error)
    }
  }

  console.log('\n\n✨ Proceso finalizado.', DRY_RUN ? '(DRY RUN, nada se modificó)' : '(cambios aplicados en Supabase)')
}

run().catch(err => {
  console.error('Error fatal:', err)
  process.exit(1)
})
