/**
 * Para las empresas pendientes (San Andrés Cholula, Parques y Jardines, Central de Abastos):
 * 1. Compara el TOTAL de toneladas de RSU de agosto 2026 (Excel vs Supabase).
 * 2. Verifica que los folios en Supabase sean consecutivos (sin huecos) dentro de agosto.
 * Solo lectura, no modifica nada.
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

const AUGUST_START = '2026-08-01T06:00:00Z'
const AUGUST_END = '2026-09-01T06:00:00Z'

const FILES: { file: string; claveEmpresa: number; prefijo: string }[] = [
  { file: 'San Andrés Cholula.xlsx', claveEmpresa: 7, prefijo: 'MSAC' },
  { file: 'Parques y Jardines.xlsx', claveEmpresa: 3, prefijo: 'PYJR' },
  { file: 'Central de Abastos.xlsx', claveEmpresa: 5, prefijo: 'CEAB' },
]

interface ExcelRow {
  folio: string
  pesoRSU: string
}

function readExcelRows(filePath: string): { rows: ExcelRow[]; objetivo: number | null } {
  const wb = XLSX.readFile(filePath)
  const ws = wb.Sheets[wb.SheetNames[0]]
  const rows: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false })

  // El valor de "OBJETIVO" (columna N / índice 12) está en la fila inmediatamente
  // debajo de la fila que contiene la etiqueta "OBJETIVO" (no confundir con el total
  // de columna que aparece después, en la fila del header "Folio, Camión, ...").
  let objetivo: number | null = null
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    if (r && (r[12] ?? '').toString().trim().toUpperCase() === 'OBJETIVO') {
      const next = rows[i + 1]
      const v = next ? parseFloat((next[12] ?? '').toString().trim()) : NaN
      if (!Number.isNaN(v)) objetivo = v
      break
    }
  }

  const dataRows = rows.slice(8)
  const result: ExcelRow[] = []
  for (const r of dataRows) {
    if (!r || r.length === 0) continue
    const folio = (r[0] ?? '').toString().trim()
    if (!folio || folio.toUpperCase() === 'TOTAL' || folio.toUpperCase() === 'FOLIO') continue
    result.push({
      folio,
      pesoRSU: (r[9] ?? '').toString().trim(),
    })
  }
  return { rows: result, objetivo }
}

interface DbRow {
  id: string
  folio: string
  fecha_entrada: string
  peso_entrada: number | null
  peso_salida: number | null
}

async function fetchDbRows(claveEmpresa: number): Promise<DbRow[]> {
  const { data, error } = await supabase
    .from('registros')
    .select('id, folio, fecha_entrada, peso_entrada, peso_salida')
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

function extractFolioNumber(folio: string, prefijo: string): number | null {
  const m = folio.match(new RegExp(`^${prefijo}-0*(\\d+)$`))
  if (!m) return null
  return parseInt(m[1], 10)
}

function findGaps(numbers: number[]): { min: number; max: number; missing: number[] } {
  if (numbers.length === 0) return { min: 0, max: 0, missing: [] }
  const sorted = [...numbers].sort((a, b) => a - b)
  const min = sorted[0]
  const max = sorted[sorted.length - 1]
  const present = new Set(sorted)
  const missing: number[] = []
  for (let n = min; n <= max; n++) {
    if (!present.has(n)) missing.push(n)
  }
  return { min, max, missing }
}

async function run() {
  const report: string[] = []

  for (const { file, claveEmpresa, prefijo } of FILES) {
    const filePath = path.join(REVISION_DIR, file)
    console.log(`\n=== ${file} (clave_empresa=${claveEmpresa}, prefijo=${prefijo}) ===`)

    if (!fs.existsSync(filePath)) {
      console.error(`  No se encontró el archivo: ${filePath}`)
      report.push(`\n### ${file}\nNo se encontró el archivo.`)
      continue
    }

    const { rows: excelRows, objetivo } = readExcelRows(filePath)
    const dbRows = await fetchDbRows(claveEmpresa)

    // --- 1. Comparación de totales (toneladas RSU) ---
    let excelTotalTon = 0
    for (const r of excelRows) {
      const v = parseFloat(r.pesoRSU.replace(/,/g, '').trim())
      if (!Number.isNaN(v)) excelTotalTon += v
    }

    let dbTotalKg = 0
    for (const r of dbRows) {
      if (r.peso_entrada !== null && r.peso_salida !== null) {
        dbTotalKg += Number(r.peso_entrada) - Number(r.peso_salida)
      }
    }
    const dbTotalTon = dbTotalKg / 1000

    const diffTon = excelTotalTon - dbTotalTon

    const lines: string[] = []
    lines.push(`  Filas Excel: ${excelRows.length} | Filas Supabase (agosto): ${dbRows.length}`)
    lines.push(`  Total Excel (suma peso RSU columna): ${excelTotalTon.toFixed(2)} t`)
    if (objetivo !== null) lines.push(`  Total "OBJETIVO" en Excel: ${objetivo.toFixed(2)} t`)
    lines.push(`  Total Supabase (peso_entrada - peso_salida, agosto): ${dbTotalTon.toFixed(2)} t`)
    lines.push(`  Diferencia (Excel - Supabase): ${diffTon.toFixed(2)} t`)
    if (Math.abs(diffTon) > 0.05) {
      lines.push(`  ⚠ LAS CANTIDADES TOTALES NO COINCIDEN`)
    } else {
      lines.push(`  ✔ Las cantidades totales coinciden`)
    }

    // --- 2. Folios consecutivos en Supabase (agosto) ---
    const dbNumbers = dbRows
      .map(r => extractFolioNumber(r.folio, prefijo))
      .filter((n): n is number => n !== null)

    const { min, max, missing } = findGaps(dbNumbers)
    lines.push('')
    lines.push(`  Folios Supabase: rango ${prefijo}-${String(min).padStart(7, '0')} a ${prefijo}-${String(max).padStart(7, '0')} (${dbNumbers.length} folios, esperados ${max - min + 1})`)
    if (missing.length === 0) {
      lines.push(`  ✔ Folios consecutivos, sin huecos`)
    } else {
      lines.push(`  ⚠ Faltan ${missing.length} folio(s) en la secuencia: ${missing.map(n => `${prefijo}-${String(n).padStart(7, '0')}`).join(', ')}`)
    }

    // Duplicados
    const dup = dbNumbers.filter((n, i) => dbNumbers.indexOf(n) !== i)
    if (dup.length > 0) {
      lines.push(`  ⚠ Folios duplicados detectados: ${[...new Set(dup)].map(n => `${prefijo}-${String(n).padStart(7, '0')}`).join(', ')}`)
    }

    console.log(lines.join('\n'))
    report.push(`\n### ${file}\n` + lines.join('\n'))
  }

  const reportPath = path.join(REVISION_DIR, 'reporte_totales_y_consecutivos.md')
  fs.writeFileSync(
    reportPath,
    `# Reporte de totales y consecutividad de folios (agosto 2026)\n` + report.join('\n') + '\n',
    'utf8'
  )
  console.log(`\nReporte guardado en: ${reportPath}`)
}

run().catch(err => {
  console.error('Error fatal:', err)
  process.exit(1)
})
