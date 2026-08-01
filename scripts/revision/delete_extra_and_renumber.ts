/**
 * Para las 8 empresas revisadas (junio 2026, hora México):
 * 1. Respalda a JSON todos los registros de Supabase cuyo folio NO aparece en el Excel oficial.
 * 2. Borra esos registros de Supabase (solo junio 2026, solo esas empresas).
 * 3. Renumera los folios restantes de junio de cada empresa, consecutivos según fecha_entrada,
 *    continuando desde el último folio de mayo (no reinicia desde 1).
 *
 * DRY_RUN=true (default) solo imprime lo que haría, sin tocar la base de datos.
 * DRY_RUN=false ejecuta el borrado y el renumerado en firme.
 */

import XLSX from 'xlsx'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createClient } from '@supabase/supabase-js'
import dotenv from 'dotenv'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

dotenv.config({ path: path.join(__dirname, '../../.env.backfill') })
dotenv.config({ path: path.join(__dirname, '../../.env') })

const SUPABASE_URL = process.env.SUPABASE_URL || ''
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
const DRY_RUN = process.env.DRY_RUN !== 'false'

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('Faltan SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY')
  process.exit(1)
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } })

const REVISION_DIR = __dirname
const BACKUP_DIR = path.join(REVISION_DIR, 'backup')

const JUNE_START = '2026-06-01T06:00:00Z' // 1/jun 00:00 México
const JUNE_END = '2026-07-01T06:00:00Z'   // 1/jul 00:00 México

const FILES: { file: string; claveEmpresa: number; prefijo: string }[] = [
  { file: '1.- Municipio de Amozoc.xlsx', claveEmpresa: 6, prefijo: 'AMOZ' },
  { file: '2.- Municipio de San Andrés Cholula.xlsx', claveEmpresa: 7, prefijo: 'MSAC' },
  { file: '3.- Municipio de Cuautlancingo.xlsx', claveEmpresa: 8, prefijo: 'MCUA' },
  { file: '4.- Municipio de San Pedro Cholula.xlsx', claveEmpresa: 10, prefijo: 'MSPC' },
  { file: '5.- Municipio de Coronango.xlsx', claveEmpresa: 12, prefijo: 'MCOR' },
  { file: '6.- Municipio de Ocoyucan.xlsx', claveEmpresa: 11, prefijo: 'MSCO' },
  { file: '7.- Central de Abastos.xlsx', claveEmpresa: 5, prefijo: 'CEAB' },
  { file: '8.- Parques y Jardines.xlsx', claveEmpresa: 3, prefijo: 'PYJR' },
]

// dd/m/yyyy + H:mm:ss (hora México, UTC-6) -> epoch millis en UTC
function excelDateTimeToUTCMillis(fecha: string, hora: string): number | null {
  const m = fecha.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (!m) return null
  const [, d, mo, y] = m
  const hm = hora.match(/^(\d{1,2}):(\d{2}):(\d{2})$/)
  if (!hm) return null
  const [, hh, mm, ss] = hm
  return Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(hh) + 6, Number(mm), Number(ss))
}

// Identifica filas del Excel por su fecha_entrada exacta (timestamp estable, en segundos), no por folio.
// Esto es necesario porque el folio en la DB puede estar temporalmente en estado "TMP-*"
// si una ejecución previa fue interrumpida a medio camino.
function readExcelTimestamps(filePath: string): Set<number> {
  const wb = XLSX.readFile(filePath)
  const ws = wb.Sheets[wb.SheetNames[0]]
  const rows: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false })
  const dataRows = rows.slice(7) // fila 8 en Excel = índice 7
  const timestamps = new Set<number>()
  for (const r of dataRows) {
    if (!r || r.length === 0) continue
    const folio = (r[0] ?? '').toString().trim()
    if (!folio || folio.toUpperCase() === 'TOTAL') continue
    const fecha = (r[5] ?? '').toString().trim()
    const hora = (r[6] ?? '').toString().trim()
    const millis = excelDateTimeToUTCMillis(fecha, hora)
    if (millis === null) {
      console.error(`   ⚠️ No se pudo parsear fecha/hora "${fecha} ${hora}" para folio ${folio}`)
      continue
    }
    timestamps.add(Math.floor(millis / 1000))
  }
  return timestamps
}

interface DbRow {
  id: string
  folio: string
  fecha_entrada: string
  [key: string]: any
}

async function fetchJuneRows(claveEmpresa: number): Promise<DbRow[]> {
  const { data, error } = await supabase
    .from('registros')
    .select('*')
    .eq('clave_empresa', claveEmpresa)
    .gte('fecha_entrada', JUNE_START)
    .lt('fecha_entrada', JUNE_END)
    .order('fecha_entrada', { ascending: true })

  if (error) {
    console.error(`Error consultando Supabase para clave_empresa=${claveEmpresa}:`, error)
    process.exit(1)
  }
  return data as DbRow[]
}

// Registros posteriores a junio (ej. julio en adelante) que ya existan para la empresa,
// para poder arrastrarlos en cascada si la renumeración de junio cambia el conteo final.
async function fetchRowsAfterJune(claveEmpresa: number): Promise<DbRow[]> {
  const { data, error } = await supabase
    .from('registros')
    .select('*')
    .eq('clave_empresa', claveEmpresa)
    .gte('fecha_entrada', JUNE_END)
    .order('fecha_entrada', { ascending: true })

  if (error) {
    console.error(`Error consultando registros posteriores a junio para clave_empresa=${claveEmpresa}:`, error)
    process.exit(1)
  }
  return data as DbRow[]
}

function formatFolio(prefijo: string, numero: number): string {
  return `${prefijo}-${numero.toString().padStart(7, '0')}`
}

async function getLastFolioBeforeJune(claveEmpresa: number, prefijo: string): Promise<number> {
  const { data, error } = await supabase
    .from('registros')
    .select('folio, fecha_entrada')
    .eq('clave_empresa', claveEmpresa)
    .lt('fecha_entrada', JUNE_START)
    .order('fecha_entrada', { ascending: false })
    .limit(1)

  if (error) {
    console.error(`Error buscando último folio antes de junio para clave_empresa=${claveEmpresa}:`, error)
    process.exit(1)
  }

  if (!data || data.length === 0) {
    console.log(`   (sin registros antes de junio para clave_empresa=${claveEmpresa}; se usará 0 como base)`)
    return 0
  }

  const folioStr = data[0].folio as string
  const match = folioStr.match(/-(\d+)$/)
  if (!match) {
    console.error(`No se pudo parsear folio previo "${folioStr}"`)
    process.exit(1)
  }
  return parseInt(match[1], 10)
}

async function run() {
  console.log(DRY_RUN ? '🔎 MODO DRY RUN (no se modifica nada)\n' : '🔥 MODO EJECUCIÓN REAL\n')

  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true })

  for (const { file, claveEmpresa, prefijo } of FILES) {
    const filePath = path.join(REVISION_DIR, file)
    if (!fs.existsSync(filePath)) {
      console.error(`No se encontró: ${filePath}`)
      continue
    }

    console.log(`\n=== ${file} (clave_empresa=${claveEmpresa}, prefijo=${prefijo}) ===`)

    const excelTimestamps = readExcelTimestamps(filePath)
    const dbRows = await fetchJuneRows(claveEmpresa)
    // Truncar a segundos: el Excel no guarda milisegundos, la DB sí.
    const dbSeconds = (r: DbRow) => Math.floor(new Date(r.fecha_entrada).getTime() / 1000)

    const toDelete = dbRows.filter(r => !excelTimestamps.has(dbSeconds(r)))
    const toKeep = dbRows.filter(r => excelTimestamps.has(dbSeconds(r)))

    console.log(`   Registros en Supabase (junio): ${dbRows.length}`)
    console.log(`   En el Excel: ${excelTimestamps.size}`)
    console.log(`   A borrar (no están en el Excel): ${toDelete.length}`)
    console.log(`   A conservar y renumerar: ${toKeep.length}`)

    if (toDelete.length === 0) {
      console.log('   ✔ Nada que borrar para esta empresa.')
    } else {
      // 1. Respaldo
      const backupPath = path.join(BACKUP_DIR, `${prefijo}_borrados_junio2026.json`)
      fs.writeFileSync(backupPath, JSON.stringify(toDelete, null, 2), 'utf8')
      console.log(`   💾 Respaldo guardado: ${backupPath}`)

      // 2. Borrado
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

    // 3. Renumerar los que quedan (toKeep), consecutivos por fecha_entrada, continuando desde mayo
    if (toKeep.length === 0) {
      console.log('   (no hay registros que renumerar)')
      continue
    }

    const lastBeforeJune = await getLastFolioBeforeJune(claveEmpresa, prefijo)
    const startNum = lastBeforeJune + 1

    const sorted = [...toKeep].sort((a, b) => new Date(a.fecha_entrada).getTime() - new Date(b.fecha_entrada).getTime())

    // Registros posteriores a junio (julio en adelante) que deben arrastrarse en cascada
    // para no dejar huecos si cambia el total de folios de junio.
    const afterJune = await fetchRowsAfterJune(claveEmpresa)
    const sortedAfterJune = [...afterJune].sort((a, b) => new Date(a.fecha_entrada).getTime() - new Date(b.fecha_entrada).getTime())

    const fullSequence = [...sorted, ...sortedAfterJune]

    const renumberPlan = fullSequence.map((r, i) => ({
      id: r.id,
      oldFolio: r.folio,
      newFolio: formatFolio(prefijo, startNum + i),
      fecha_entrada: r.fecha_entrada,
    }))

    if (sortedAfterJune.length > 0) {
      console.log(`   ↳ Se arrastrarán en cascada ${sortedAfterJune.length} registro(s) posteriores a junio (julio+) para no dejar huecos.`)
    }

    const changed = renumberPlan.filter(p => p.oldFolio !== p.newFolio)
    console.log(`   🔢 Folio inicial junio: ${formatFolio(prefijo, startNum)} (último antes de junio: ${lastBeforeJune === 0 ? 'N/A' : formatFolio(prefijo, lastBeforeJune)})`)
    console.log(`   🔢 Folio final junio: ${renumberPlan[renumberPlan.length - 1].newFolio}`)
    console.log(`   🔢 Folios que cambian: ${changed.length} de ${renumberPlan.length}`)

    if (!DRY_RUN && changed.length > 0) {
      // Fase temporal para evitar colisión de unique constraint
      for (const p of renumberPlan) {
        const { error } = await supabase
          .from('registros')
          .update({ folio: `TMP-${p.id.slice(0, 8)}` })
          .eq('id', p.id)
        if (error) {
          console.error(`   ❌ Error asignando folio temporal a ${p.id}:`, error)
          process.exit(1)
        }
      }
      // Folio definitivo
      for (const p of renumberPlan) {
        const { error } = await supabase
          .from('registros')
          .update({ folio: p.newFolio })
          .eq('id', p.id)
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

    // Actualizar folio_sequences con el último número usado
    if (!DRY_RUN) {
      const lastNum = startNum + renumberPlan.length - 1
      const { error } = await supabase
        .from('folio_sequences')
        .update({ ultimo_numero: lastNum, updated_at: new Date().toISOString() })
        .eq('clave_empresa', claveEmpresa)
      if (error) {
        console.error(`   ⚠️ No se pudo actualizar folio_sequences para clave_empresa=${claveEmpresa}:`, error)
      } else {
        console.log(`   📌 folio_sequences actualizado: ultimo_numero=${lastNum}`)
      }
    }
  }

  console.log('\n\n✨ Proceso finalizado.', DRY_RUN ? '(DRY RUN, nada se modificó)' : '(cambios aplicados en Supabase)')
}

run().catch(err => {
  console.error('Error fatal:', err)
  process.exit(1)
})
