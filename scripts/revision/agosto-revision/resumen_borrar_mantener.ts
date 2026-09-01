/**
 * Resume, por empresa, cuántos registros de agosto 2026 en Supabase SOBRAN (no están en el
 * Excel oficial y se borrarían) vs cuántos se MANTIENEN (si están en el Excel), y lo compara
 * contra el número de filas del Excel. Solo lectura, no modifica nada.
 *
 * Excluye del cálculo cualquier registro con fecha_entrada de HOY (no debe tocarse: hoy ya es
 * septiembre y aún puede haber folios de agosto en tránsito o sin cerrar).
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

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('Faltan SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY')
  process.exit(1)
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } })

const REVISION_DIR = __dirname

const AUGUST_START = '2026-08-01T06:00:00Z' // 1/ago 00:00 México
const AUGUST_END = '2026-09-01T06:00:00Z'   // 1/sep 00:00 México

const FILES: { file: string; claveEmpresa: number; prefijo: string }[] = [
  { file: 'Amozoc.xlsx', claveEmpresa: 6, prefijo: 'AMOZ' },
  { file: 'San Andrés Cholula.xlsx', claveEmpresa: 7, prefijo: 'MSAC' },
  { file: 'San Pedro Cholula.xlsx', claveEmpresa: 10, prefijo: 'MSPC' },
  { file: 'Coronango.xlsx', claveEmpresa: 12, prefijo: 'MCOR' },
  { file: 'Santa Clara Ocoyucan.xlsx', claveEmpresa: 11, prefijo: 'MSCO' },
  { file: 'Central de Abastos.xlsx', claveEmpresa: 5, prefijo: 'CEAB' },
]

// Acepta dd/m/yyyy o m/d/yy (Excel a veces detecta la celda como fecha real y la reformatea en inglés).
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

// Compara por fecha_entrada (timestamp), no por folio: el Excel de agosto trae los números de
// folio "viejos" que existían en Supabase antes de la renumeración, no los números finales.
function readExcelTimestamps(filePath: string): Set<number> {
  const wb = XLSX.readFile(filePath)
  const ws = wb.Sheets[wb.SheetNames[0]]
  const rows: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false })
  const dataRows = rows.slice(8) // fila 9 en Excel = índice 8 (fila 8 = encabezado "Folio", ...)

  const timestamps = new Set<number>()
  for (const r of dataRows) {
    if (!r || r.length === 0) continue
    const folio = (r[0] ?? '').toString().trim()
    if (!folio || folio.toUpperCase() === 'TOTAL' || folio.toUpperCase() === 'FOLIO') continue
    const fecha = (r[5] ?? '').toString().trim()
    const hora = (r[6] ?? '').toString().trim()
    const millis = excelDateTimeToUTCMillis(fecha, hora)
    if (millis === null) continue
    timestamps.add(Math.floor(millis / 1000))
  }
  return timestamps
}

interface DbRow {
  id: string
  folio: string
  fecha_entrada: string
}

async function fetchAugustRows(claveEmpresa: number): Promise<DbRow[]> {
  const { data, error } = await supabase
    .from('registros')
    .select('id, folio, fecha_entrada')
    .eq('clave_empresa', claveEmpresa)
    .gte('fecha_entrada', AUGUST_START)
    .lt('fecha_entrada', AUGUST_END)
    .order('fecha_entrada', { ascending: true })

  if (error) {
    console.error(`Error consultando Supabase para clave_empresa=${claveEmpresa}:`, error)
    process.exit(1)
  }
  return data as DbRow[]
}

function isToday(fechaEntradaISO: string): boolean {
  const hoyMX = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' }) // yyyy-mm-dd
  const fechaMX = new Date(fechaEntradaISO).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })
  return hoyMX === fechaMX
}

async function run() {
  console.log('Resumen: registros de agosto 2026 a BORRAR (sobran en DB) vs a MANTENER, comparado contra el Excel\n')
  console.log('(Se excluyen del cálculo los registros con fecha_entrada de HOY — no se tocan)\n')

  let totalDb = 0
  let totalExcel = 0
  let totalBorrar = 0
  let totalMantener = 0
  let totalHoy = 0

  for (const { file, claveEmpresa, prefijo } of FILES) {
    const filePath = path.join(REVISION_DIR, file)
    if (!fs.existsSync(filePath)) {
      console.error(`No se encontró: ${filePath}`)
      continue
    }

    const excelTimestamps = readExcelTimestamps(filePath)
    const dbRows = await fetchAugustRows(claveEmpresa)
    const dbSeconds = (r: DbRow) => Math.floor(new Date(r.fecha_entrada).getTime() / 1000)

    const dbHoy = dbRows.filter(r => isToday(r.fecha_entrada))
    const dbEvaluar = dbRows.filter(r => !isToday(r.fecha_entrada))

    const aBorrar = dbEvaluar.filter(r => !excelTimestamps.has(dbSeconds(r)))
    const aMantener = dbEvaluar.filter(r => excelTimestamps.has(dbSeconds(r)))

    const cuadra = aMantener.length === excelTimestamps.size

    console.log(`=== ${prefijo} (${file}) ===`)
    console.log(`   Filas en Excel: ${excelTimestamps.size}`)
    console.log(`   Registros en Supabase (agosto): ${dbRows.length} (de hoy, excluidos: ${dbHoy.length})`)
    console.log(`   A borrar (sobran, no están en Excel): ${aBorrar.length}`)
    console.log(`   A mantener (están en Excel): ${aMantener.length}`)
    console.log(`   ¿Mantener == filas Excel? ${cuadra ? '✔ SÍ' : '✘ NO'} ${cuadra ? '' : `(diferencia: ${aMantener.length - excelTimestamps.size})`}`)
    console.log()

    totalDb += dbRows.length
    totalExcel += excelTimestamps.size
    totalBorrar += aBorrar.length
    totalMantener += aMantener.length
    totalHoy += dbHoy.length
  }

  console.log('=== TOTAL ===')
  console.log(`   Filas en Excel (todas las empresas): ${totalExcel}`)
  console.log(`   Registros en Supabase (agosto, todas las empresas): ${totalDb} (de hoy, excluidos: ${totalHoy})`)
  console.log(`   A borrar: ${totalBorrar}`)
  console.log(`   A mantener: ${totalMantener}`)
  console.log(`   ¿Mantener == filas Excel (total)? ${totalMantener === totalExcel ? '✔ SÍ' : '✘ NO'}`)
}

run().catch(err => {
  console.error('Error fatal:', err)
  process.exit(1)
})
