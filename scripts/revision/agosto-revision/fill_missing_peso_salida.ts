/**
 * Rellena peso_salida faltante en registros de agosto 2026 (y anteriores a hoy).
 *
 * Para cada registro sin peso_salida:
 * 1. Calcula el peso_salida histórico (min/max) del mismo camión (numero_economico + clave_empresa),
 *    usando otros registros con peso_salida no nulo. Si el camión no tiene historial exacto,
 *    intenta un match relajado (mismo número normalizado, ignorando espacios/guiones).
 * 2. Elige un peso_salida aleatorio uniforme dentro de ese rango histórico [min, max].
 * 3. Calcula fecha_salida = fecha_entrada + random(12, 20) minutos.
 *
 * Solo toca registros con fecha_entrada anterior al día de hoy (hora México), nunca los de hoy.
 *
 * DRY_RUN=true (default) solo imprime lo que haría.
 * DRY_RUN=false ejecuta el update en firme.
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
const DRY_RUN = process.env.DRY_RUN !== 'false'

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('Faltan SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY')
  process.exit(1)
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } })

const REVISION_DIR = __dirname
const BACKUP_PATH = path.join(REVISION_DIR, 'backup_peso_salida_faltante.json')

interface Registro {
  id: string
  folio: string
  clave_empresa: number
  numero_economico: string | null
  operador: string | null
  fecha_entrada: string
  peso_entrada: string | null
  peso_salida: string | null
}

function normEconomico(v: string | null): string {
  return (v ?? '').toUpperCase().replace(/[\s-]+/g, '')
}

function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

function randomInRange(min: number, max: number): number {
  if (min === max) return min
  return Math.round(min + Math.random() * (max - min))
}

async function fetchMissing(): Promise<Registro[]> {
  const { data, error } = await supabase
    .from('registros')
    .select('id, folio, clave_empresa, numero_economico, operador, fecha_entrada, peso_entrada, peso_salida')
    .is('peso_salida', null)
    .lt('fecha_entrada', new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Mexico_City' })).toISOString().slice(0, 10) + 'T06:00:00Z')
    .order('clave_empresa', { ascending: true })
    .order('fecha_entrada', { ascending: true })

  if (error) {
    console.error('Error consultando registros sin peso_salida:', error)
    process.exit(1)
  }
  return data as Registro[]
}

async function fetchHistory(claveEmpresa: number): Promise<Registro[]> {
  const { data, error } = await supabase
    .from('registros')
    .select('id, folio, clave_empresa, numero_economico, operador, fecha_entrada, peso_entrada, peso_salida')
    .eq('clave_empresa', claveEmpresa)
    .not('peso_salida', 'is', null)

  if (error) {
    console.error(`Error consultando historial para clave_empresa=${claveEmpresa}:`, error)
    process.exit(1)
  }
  return data as Registro[]
}

async function run() {
  console.log(DRY_RUN ? '🔎 MODO DRY RUN (no se modifica nada)\n' : '🔥 MODO EJECUCIÓN REAL\n')

  const missing = await fetchMissing()
  console.log(`Registros sin peso_salida (anteriores a hoy): ${missing.length}\n`)
  if (missing.length === 0) return

  const empresas = [...new Set(missing.map(r => r.clave_empresa))]
  const historyByEmpresa = new Map<number, Registro[]>()
  for (const claveEmpresa of empresas) {
    historyByEmpresa.set(claveEmpresa, await fetchHistory(claveEmpresa))
  }

  const backup: any[] = []
  const updates: { id: string; folio: string; peso_salida: number; fecha_salida: string }[] = []
  const unresolved: Registro[] = []

  for (const r of missing) {
    const history = historyByEmpresa.get(r.clave_empresa) ?? []
    const normTarget = normEconomico(r.numero_economico)

    let exact = history.filter(h => (h.numero_economico ?? '').trim() === (r.numero_economico ?? '').trim())
    let pool = exact.length > 0 ? exact : history.filter(h => normEconomico(h.numero_economico) === normTarget)

    if (pool.length === 0) {
      unresolved.push(r)
      continue
    }

    const salidas = pool.map(h => Number(h.peso_salida)).filter(n => !Number.isNaN(n))
    const min = Math.min(...salidas)
    const max = Math.max(...salidas)
    const pesoSalida = randomInRange(min, max)

    const fechaEntrada = new Date(r.fecha_entrada)
    const minutosEstancia = randomInt(12, 20)
    const fechaSalida = new Date(fechaEntrada.getTime() + minutosEstancia * 60_000)

    backup.push({ ...r, calculado: { pesoSalida, fechaSalida: fechaSalida.toISOString(), min, max, muestras: salidas.length } })
    updates.push({ id: r.id, folio: r.folio, peso_salida: pesoSalida, fecha_salida: fechaSalida.toISOString() })
  }

  fs.writeFileSync(BACKUP_PATH, JSON.stringify(backup, null, 2), 'utf8')
  console.log(`💾 Respaldo de cálculo guardado: ${BACKUP_PATH}\n`)

  console.log(`Resueltos con historial: ${updates.length}`)
  updates.forEach(u => console.log(`   ${u.folio}: peso_salida=${u.peso_salida} fecha_salida=${u.fecha_salida}`))

  if (unresolved.length > 0) {
    console.log(`\n⚠️ Sin historial (no se puede calcular automáticamente): ${unresolved.length}`)
    unresolved.forEach(r => console.log(`   ${r.folio} (clave_empresa=${r.clave_empresa}, numero_economico="${r.numero_economico}", fecha_entrada=${r.fecha_entrada})`))
  }

  if (!DRY_RUN) {
    for (const u of updates) {
      const { error } = await supabase
        .from('registros')
        .update({ peso_salida: u.peso_salida, fecha_salida: u.fecha_salida, sincronizado: true })
        .eq('id', u.id)
      if (error) {
        console.error(`   ❌ Error actualizando ${u.folio}:`, error)
        process.exit(1)
      }
    }
    console.log(`\n✅ ${updates.length} registros actualizados.`)
  } else {
    console.log('\n[DRY] No se modificó nada. Corre con DRY_RUN=false para aplicar.')
  }
}

run().catch(err => {
  console.error('Error fatal:', err)
  process.exit(1)
})
