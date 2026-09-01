/**
 * 1. Convierte los Excel de revisión de agosto a CSV (elimina las primeras 7 filas, deja la tabla desde la fila 8).
 * 2. Compara cada CSV contra los registros de Supabase (misma empresa, agosto 2026 hora México)
 *    para detectar diferencias en folio, fecha/hora de entrada, camión, operador, ruta o peso RSU.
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
const CSV_DIR = path.join(REVISION_DIR, 'csv')

const FILES: { file: string; claveEmpresa: number; prefijo: string }[] = [
  { file: 'Amozoc.xlsx', claveEmpresa: 6, prefijo: 'AMOZ' },
  { file: 'San Andrés Cholula.xlsx', claveEmpresa: 7, prefijo: 'MSAC' },
  { file: 'San Pedro Cholula.xlsx', claveEmpresa: 10, prefijo: 'MSPC' },
  { file: 'Coronango.xlsx', claveEmpresa: 12, prefijo: 'MCOR' },
  { file: 'Santa Clara Ocoyucan.xlsx', claveEmpresa: 11, prefijo: 'MSCO' },
  { file: 'Central de Abastos.xlsx', claveEmpresa: 5, prefijo: 'CEAB' },
]

interface ExcelRow {
  folio: string
  camion: string
  operador: string
  ruta: string
  estanciaMin: string
  fechaEntrada: string // dd/m/yyyy
  horaEntrada: string // H:mm:ss
  pesoBruto: string
  pesoCamion: string
  pesoRSU: string
}

function csvEscape(v: string): string {
  if (v.includes(',') || v.includes('"') || v.includes('\n')) {
    return `"${v.replace(/"/g, '""')}"`
  }
  return v
}

function readExcelRows(filePath: string): ExcelRow[] {
  const wb = XLSX.readFile(filePath)
  const ws = wb.Sheets[wb.SheetNames[0]]
  const rows: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false })

  // Fila 8 en Excel = índice 7 (0-based) = encabezado de columnas ("Folio", "Camión...").
  // Los datos empiezan en la fila 9 = índice 8.
  const dataRows = rows.slice(8)

  const result: ExcelRow[] = []
  for (const r of dataRows) {
    if (!r || r.length === 0) continue
    const folio = (r[0] ?? '').toString().trim()
    if (!folio || folio.toUpperCase() === 'TOTAL' || folio.toUpperCase() === 'FOLIO') continue // fila de totales, encabezado u otras filas vacías
    result.push({
      folio,
      camion: (r[1] ?? '').toString().trim(),
      operador: (r[2] ?? '').toString().trim(),
      ruta: (r[3] ?? '').toString().trim(),
      estanciaMin: (r[4] ?? '').toString().trim(),
      fechaEntrada: (r[5] ?? '').toString().trim(),
      horaEntrada: (r[6] ?? '').toString().trim(),
      pesoBruto: (r[7] ?? '').toString().trim(),
      pesoCamion: (r[8] ?? '').toString().trim(),
      pesoRSU: (r[9] ?? '').toString().trim(),
    })
  }
  return result
}

function writeCsv(rows: ExcelRow[], outPath: string) {
  const header = ['Folio', 'Camión (No. económ.)', 'Operador', 'Ruta', 'Estancia (min)', 'Fecha entrada', 'Hora entrada', 'Peso bruto', 'Peso camion', 'Peso RSU (t)']
  const lines = [header.join(',')]
  for (const r of rows) {
    lines.push([
      r.folio, r.camion, r.operador, r.ruta, r.estanciaMin,
      r.fechaEntrada, r.horaEntrada, r.pesoBruto, r.pesoCamion, r.pesoRSU
    ].map(csvEscape).join(','))
  }
  fs.writeFileSync(outPath, lines.join('\n') + '\n', 'utf8')
}

// Acepta dd/m/yyyy (formato normal del Excel) o m/d/yy (cuando Excel detectó la celda
// como fecha real y XLSX la reformateó en inglés, p.ej. las filas del 31/8/2026).
// + H:mm:ss (hora México, UTC-6) -> Date en UTC
function excelDateTimeToUTC(fecha: string, hora: string): Date | null {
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
  // Construir como si fuera hora México (UTC-6) y convertir a UTC sumando 6 horas
  const utcMillis = Date.UTC(
    Number(y), Number(mo) - 1, Number(d),
    Number(hh) + 6, Number(mm), Number(ss)
  )
  return new Date(utcMillis)
}

interface DbRow {
  id: string
  folio: string
  fecha_entrada: string
  numero_economico: string | null
  operador: string | null
  ruta: string | null
  peso_entrada: number | null
  peso_salida: number | null
}

async function fetchDbRows(claveEmpresa: number): Promise<DbRow[]> {
  const { data, error } = await supabase
    .from('registros')
    .select('id, folio, fecha_entrada, numero_economico, operador, ruta, peso_entrada, peso_salida')
    .eq('clave_empresa', claveEmpresa)
    .gte('fecha_entrada', '2026-08-01T06:00:00Z')
    .lt('fecha_entrada', '2026-09-01T06:00:00Z')
    .order('fecha_entrada', { ascending: true })

  if (error) {
    console.error(`Error consultando Supabase para clave_empresa=${claveEmpresa}:`, error)
    process.exit(1)
  }
  return data as DbRow[]
}

function normNum(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return ''
  const n = parseFloat(v.toString().replace(/,/g, '').trim())
  if (Number.isNaN(n)) return v.toString().trim()
  return n.toFixed(2)
}

function normName(v: string | null | undefined): string {
  return (v ?? '').toString().trim().toLowerCase().replace(/\s+/g, ' ')
}

async function run() {
  if (!fs.existsSync(CSV_DIR)) fs.mkdirSync(CSV_DIR, { recursive: true })

  const allDiffs: string[] = []

  for (const { file, claveEmpresa, prefijo } of FILES) {
    const filePath = path.join(REVISION_DIR, file)
    if (!fs.existsSync(filePath)) {
      console.error(`No se encontró: ${filePath}`)
      continue
    }

    console.log(`\n=== ${file} (clave_empresa=${claveEmpresa}, prefijo=${prefijo}) ===`)

    const excelRows = readExcelRows(filePath)
    const csvName = file.replace(/\.xlsx$/i, '.csv')
    const csvPath = path.join(CSV_DIR, csvName)
    writeCsv(excelRows, csvPath)
    console.log(`CSV generado: ${csvPath} (${excelRows.length} filas)`)

    const dbRows = await fetchDbRows(claveEmpresa)
    console.log(`Registros en Supabase (agosto 2026, hora México): ${dbRows.length}`)

    const dbByFolio = new Map<string, DbRow>()
    for (const r of dbRows) dbByFolio.set(r.folio.trim(), r)

    const excelFolios = new Set(excelRows.map(r => r.folio))
    const dbFolios = new Set(dbRows.map(r => r.folio.trim()))

    const diffs: string[] = []

    // Folios en Excel que no están en Supabase
    for (const r of excelRows) {
      if (!dbByFolio.has(r.folio)) {
        diffs.push(`  [FALTA EN DB] Folio ${r.folio} está en el Excel pero no en Supabase (fecha ${r.fechaEntrada} ${r.horaEntrada})`)
      }
    }

    // Folios en Supabase que no están en el Excel
    for (const folio of dbFolios) {
      if (!excelFolios.has(folio)) {
        const r = dbByFolio.get(folio)!
        diffs.push(`  [SOBRA EN DB] Folio ${folio} está en Supabase pero no en el Excel (fecha_entrada DB: ${r.fecha_entrada})`)
      }
    }

    // Comparar campo por campo para folios presentes en ambos
    for (const r of excelRows) {
      const dbRow = dbByFolio.get(r.folio)
      if (!dbRow) continue

      const fieldDiffs: string[] = []

      const expectedUTC = excelDateTimeToUTC(r.fechaEntrada, r.horaEntrada)
      if (expectedUTC) {
        const dbDate = new Date(dbRow.fecha_entrada)
        const diffMs = Math.abs(dbDate.getTime() - expectedUTC.getTime())
        if (diffMs > 60_000) { // tolerancia de 1 minuto
          fieldDiffs.push(`fecha_entrada: excel=${r.fechaEntrada} ${r.horaEntrada} (MX) -> esperado ${expectedUTC.toISOString()}, db=${dbRow.fecha_entrada}`)
        }
      } else {
        fieldDiffs.push(`fecha_entrada: no se pudo parsear "${r.fechaEntrada} ${r.horaEntrada}"`)
      }

      if ((dbRow.numero_economico ?? '').toString().trim() !== r.camion) {
        fieldDiffs.push(`camión: excel="${r.camion}" db="${dbRow.numero_economico}"`)
      }

      if (normName(dbRow.operador) !== normName(r.operador)) {
        fieldDiffs.push(`operador: excel="${r.operador}" db="${dbRow.operador}"`)
      }

      if (normName(dbRow.ruta) !== normName(r.ruta)) {
        fieldDiffs.push(`ruta: excel="${r.ruta}" db="${dbRow.ruta}"`)
      }

      if (normNum(dbRow.peso_entrada) !== normNum(r.pesoBruto)) {
        fieldDiffs.push(`peso_entrada (bruto): excel="${r.pesoBruto}" db="${dbRow.peso_entrada}"`)
      }

      if (normNum(dbRow.peso_salida) !== normNum(r.pesoCamion)) {
        fieldDiffs.push(`peso_salida (camión): excel="${r.pesoCamion}" db="${dbRow.peso_salida}"`)
      }

      // Peso RSU (t) del excel = (peso_entrada - peso_salida) en DB, convertido a toneladas
      const excelRsuKg = parseFloat(r.pesoRSU.replace(/,/g, '').trim()) * 1000
      if (!Number.isNaN(excelRsuKg) && dbRow.peso_entrada !== null && dbRow.peso_salida !== null) {
        const dbNetoKg = Number(dbRow.peso_entrada) - Number(dbRow.peso_salida)
        if (Math.abs(excelRsuKg - dbNetoKg) > 5) { // tolerancia 5kg por redondeo
          fieldDiffs.push(`peso RSU neto: excel="${r.pesoRSU} t" (=${excelRsuKg} kg) db=(${dbRow.peso_entrada}-${dbRow.peso_salida})=${dbNetoKg} kg`)
        }
      }

      if (fieldDiffs.length > 0) {
        diffs.push(`  [DIFERENCIA] Folio ${r.folio}:`)
        for (const fd of fieldDiffs) diffs.push(`      - ${fd}`)
      }
    }

    if (diffs.length === 0) {
      console.log('  ✔ Sin diferencias, coincide 100% con Supabase.')
    } else {
      console.log(`  ⚠ ${diffs.length} línea(s) de diferencia:`)
      diffs.forEach(d => console.log(d))
    }

    allDiffs.push(`\n### ${file}\n` + (diffs.length === 0 ? 'Sin diferencias.' : diffs.join('\n')))
  }

  const reportPath = path.join(REVISION_DIR, 'reporte_comparacion.md')
  fs.writeFileSync(reportPath, `# Reporte de comparación Excel vs Supabase (agosto 2026)\n${allDiffs.join('\n')}\n`, 'utf8')
  console.log(`\n\nReporte completo guardado en: ${reportPath}`)
}

run().catch(err => {
  console.error('Error fatal:', err)
  process.exit(1)
})
