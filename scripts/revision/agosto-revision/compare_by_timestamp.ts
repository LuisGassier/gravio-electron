/**
 * Compara cada Excel de agosto 2026 contra Supabase usando fecha_entrada (timestamp) como llave,
 * NO el folio (el folio cambió por la renumeración). Revisa: camión, operador, ruta, peso entrada,
 * peso salida y peso RSU neto. Solo lectura, no modifica nada.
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
  fechaEntrada: string
  horaEntrada: string
  pesoBruto: string
  pesoCamion: string
  pesoRSU: string
}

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

function readExcelRows(filePath: string): ExcelRow[] {
  const wb = XLSX.readFile(filePath)
  const ws = wb.Sheets[wb.SheetNames[0]]
  const rows: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false })
  const dataRows = rows.slice(8)

  const result: ExcelRow[] = []
  for (const r of dataRows) {
    if (!r || r.length === 0) continue
    const folio = (r[0] ?? '').toString().trim()
    if (!folio || folio.toUpperCase() === 'TOTAL' || folio.toUpperCase() === 'FOLIO') continue
    result.push({
      folio,
      camion: (r[1] ?? '').toString().trim(),
      operador: (r[2] ?? '').toString().trim(),
      ruta: (r[3] ?? '').toString().trim(),
      fechaEntrada: (r[5] ?? '').toString().trim(),
      horaEntrada: (r[6] ?? '').toString().trim(),
      pesoBruto: (r[7] ?? '').toString().trim(),
      pesoCamion: (r[8] ?? '').toString().trim(),
      pesoRSU: (r[9] ?? '').toString().trim(),
    })
  }
  return result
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
    .gte('fecha_entrada', AUGUST_START)
    .lt('fecha_entrada', AUGUST_END)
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
  const allDiffs: string[] = []
  let totalOk = 0
  let totalDiff = 0
  let totalMissingExcel = 0
  let totalMissingDb = 0

  for (const { file, claveEmpresa, prefijo } of FILES) {
    const filePath = path.join(REVISION_DIR, file)
    if (!fs.existsSync(filePath)) {
      console.error(`No se encontró: ${filePath}`)
      continue
    }

    console.log(`\n=== ${file} (clave_empresa=${claveEmpresa}, prefijo=${prefijo}) ===`)

    const excelRows = readExcelRows(filePath)
    const dbRows = await fetchDbRows(claveEmpresa)

    // Llave: fecha_entrada en segundos (UTC), no el folio.
    const dbBySeconds = new Map<number, DbRow>()
    for (const r of dbRows) {
      const sec = Math.floor(new Date(r.fecha_entrada).getTime() / 1000)
      dbBySeconds.set(sec, r)
    }

    const excelSecondsUsed = new Set<number>()
    const diffs: string[] = []

    for (const r of excelRows) {
      const millis = excelDateTimeToUTCMillis(r.fechaEntrada, r.horaEntrada)
      if (millis === null) {
        diffs.push(`  [ERROR] Folio excel ${r.folio}: no se pudo parsear fecha/hora "${r.fechaEntrada} ${r.horaEntrada}"`)
        continue
      }
      const sec = Math.floor(millis / 1000)
      excelSecondsUsed.add(sec)

      const dbRow = dbBySeconds.get(sec)
      if (!dbRow) {
        diffs.push(`  [FALTA EN DB] Excel folio ${r.folio} (${r.fechaEntrada} ${r.horaEntrada}) no tiene match en Supabase por timestamp`)
        totalMissingDb++
        continue
      }

      const fieldDiffs: string[] = []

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

      const excelRsuKg = parseFloat(r.pesoRSU.replace(/,/g, '').trim()) * 1000
      if (!Number.isNaN(excelRsuKg) && dbRow.peso_entrada !== null && dbRow.peso_salida !== null) {
        const dbNetoKg = Number(dbRow.peso_entrada) - Number(dbRow.peso_salida)
        if (Math.abs(excelRsuKg - dbNetoKg) > 5) {
          fieldDiffs.push(`peso RSU neto: excel="${r.pesoRSU} t" (=${excelRsuKg} kg) db=(${dbRow.peso_entrada}-${dbRow.peso_salida})=${dbNetoKg} kg`)
        }
      }

      if (fieldDiffs.length > 0) {
        diffs.push(`  [DIFERENCIA] Excel folio ${r.folio} <-> DB folio ${dbRow.folio} (${r.fechaEntrada} ${r.horaEntrada}):`)
        for (const fd of fieldDiffs) diffs.push(`      - ${fd}`)
        totalDiff++
      } else {
        totalOk++
      }
    }

    // Registros en DB cuyo timestamp no aparece en el Excel
    for (const [sec, r] of dbBySeconds) {
      if (!excelSecondsUsed.has(sec)) {
        diffs.push(`  [SOBRA EN DB] Folio ${r.folio} (${r.fecha_entrada}) está en Supabase pero no tiene match por timestamp en el Excel`)
        totalMissingExcel++
      }
    }

    if (diffs.length === 0) {
      console.log('  ✔ Sin diferencias, coincide 100% con Supabase (comparado por timestamp).')
    } else {
      console.log(`  ⚠ ${diffs.length} línea(s) de diferencia:`)
      diffs.forEach(d => console.log(d))
    }

    allDiffs.push(`\n### ${file}\n` + (diffs.length === 0 ? 'Sin diferencias.' : diffs.join('\n')))
  }

  console.log(`\n\n=== RESUMEN TOTAL ===`)
  console.log(`  Filas OK (sin diferencias de campos): ${totalOk}`)
  console.log(`  Filas con diferencias de campos: ${totalDiff}`)
  console.log(`  Filas del Excel sin match en DB (por timestamp): ${totalMissingDb}`)
  console.log(`  Filas de DB sin match en Excel (por timestamp): ${totalMissingExcel}`)

  const reportPath = path.join(REVISION_DIR, 'reporte_comparacion_por_timestamp.md')
  fs.writeFileSync(reportPath, `# Reporte de comparación Excel vs Supabase por TIMESTAMP (agosto 2026)\n${allDiffs.join('\n')}\n`, 'utf8')
  console.log(`\nReporte completo guardado en: ${reportPath}`)
}

run().catch(err => {
  console.error('Error fatal:', err)
  process.exit(1)
})
