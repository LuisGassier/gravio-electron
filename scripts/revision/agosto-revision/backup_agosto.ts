/**
 * Respalda a JSON TODOS los registros de agosto 2026 (hora México) de las 6 empresas
 * revisadas, antes de cualquier borrado/renumeración. Solo lectura, no modifica nada.
 */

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
const BACKUP_DIR = path.join(REVISION_DIR, 'backup')

const AUGUST_START = '2026-08-01T06:00:00Z' // 1/ago 00:00 México
const AUGUST_END = '2026-09-01T06:00:00Z'   // 1/sep 00:00 México

const EMPRESAS: { claveEmpresa: number; prefijo: string }[] = [
  { claveEmpresa: 6, prefijo: 'AMOZ' },
  { claveEmpresa: 7, prefijo: 'MSAC' },
  { claveEmpresa: 10, prefijo: 'MSPC' },
  { claveEmpresa: 12, prefijo: 'MCOR' },
  { claveEmpresa: 11, prefijo: 'MSCO' },
  { claveEmpresa: 5, prefijo: 'CEAB' },
]

async function run() {
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true })

  const allRows: any[] = []

  for (const { claveEmpresa, prefijo } of EMPRESAS) {
    const { data, error } = await supabase
      .from('registros')
      .select('*')
      .eq('clave_empresa', claveEmpresa)
      .gte('fecha_entrada', AUGUST_START)
      .lt('fecha_entrada', AUGUST_END)
      .order('fecha_entrada', { ascending: true })

    if (error) {
      console.error(`Error consultando clave_empresa=${claveEmpresa}:`, error)
      process.exit(1)
    }

    const rows = data ?? []
    const outPath = path.join(BACKUP_DIR, `${prefijo}_agosto2026_completo.json`)
    fs.writeFileSync(outPath, JSON.stringify(rows, null, 2), 'utf8')
    console.log(`${prefijo}: ${rows.length} registros respaldados en ${outPath}`)

    allRows.push(...rows)
  }

  const combinedPath = path.join(BACKUP_DIR, 'TODAS_agosto2026_completo.json')
  fs.writeFileSync(combinedPath, JSON.stringify(allRows, null, 2), 'utf8')
  console.log(`\nTotal: ${allRows.length} registros respaldados en ${combinedPath}`)
}

run().catch(err => {
  console.error('Error fatal:', err)
  process.exit(1)
})
