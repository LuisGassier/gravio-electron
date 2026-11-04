/**
 * Utilidades compartidas por analizar_mes.ts y reconciliar_mes.ts.
 * Revisión mensual: Excel oficial vs Supabase (hora México, UTC-6, sin horario de verano).
 */

import XLSX from 'xlsx'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createClient, SupabaseClient } from '@supabase/supabase-js'
import dotenv from 'dotenv'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const REVISION_ROOT = path.join(__dirname, '..')

dotenv.config({ path: path.join(REVISION_ROOT, '../../.env.backfill') })
dotenv.config({ path: path.join(REVISION_ROOT, '../../.env') })

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']

/** Una entrada de <mes>-revision/config.json */
export interface Target {
  /** Nombre del .xlsx dentro de la carpeta del mes. Omitir para el organismo (no tiene Excel). */
  file?: string
  claveEmpresa: number
  prefijo: string
  /** Organismo (OOSLMP): no se borra ni se crea nada; se renumera y se fija ruta/operador. */
  organismo?: boolean
}

interface Config {
  organismo?: { ruta: string; clave_ruta: number; operador: string; clave_operador: number }
  targets: Target[]
}

export interface Contexto {
  supabase: SupabaseClient
  anio: number
  mes: number
  nombreMes: string
  dir: string
  backupDir: string
  /** Inicio y fin del mes en UTC (00:00 hora México = 06:00Z) */
  start: string
  end: string
  targets: Target[]
  organismoCfg: NonNullable<Config['organismo']>
  ejecutar: boolean
  excluirHoy: boolean
}

export function crearContexto(): Contexto {
  const args = process.argv.slice(2)
  const mesArg = args.find(a => /^\d{4}-\d{1,2}$/.test(a))
  if (!mesArg) {
    console.error('Uso: npx tsx scripts/revision/<script>.ts <AAAA-MM> [--ejecutar] [--excluir-hoy]\nEj.: npx tsx scripts/revision/analizar_mes.ts 2026-10')
    process.exit(1)
  }
  const [anio, mes] = mesArg.split('-').map(Number)
  if (mes < 1 || mes > 12) {
    console.error(`Mes inválido: ${mesArg}`)
    process.exit(1)
  }
  const nombreMes = MESES[mes - 1]
  const dir = path.join(REVISION_ROOT, `${nombreMes}-revision`)
  const configPath = path.join(dir, 'config.json')
  if (!fs.existsSync(configPath)) {
    console.error(`No existe ${configPath}. Crea la carpeta del mes con su config.json (ver README_REVISION_MENSUAL.md).`)
    process.exit(1)
  }
  const config: Config = JSON.parse(fs.readFileSync(configPath, 'utf8'))

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || ''
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
  if (!url || !key) {
    console.error('Faltan SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY')
    process.exit(1)
  }

  return {
    supabase: createClient(url, key, { auth: { persistSession: false } }),
    anio,
    mes,
    nombreMes,
    dir,
    backupDir: path.join(dir, 'backup'),
    start: new Date(Date.UTC(anio, mes - 1, 1, 6)).toISOString(),
    end: new Date(Date.UTC(anio, mes, 1, 6)).toISOString(),
    targets: config.targets,
    organismoCfg: config.organismo ?? {
      ruta: 'Recolección diferenciada',
      clave_ruta: 130,
      operador: 'Operador OOSLMP',
      clave_operador: 301,
    },
    ejecutar: args.includes('--ejecutar'),
    excluirHoy: args.includes('--excluir-hoy'),
  }
}

// ---------- Excel ----------

export interface ExcelRow {
  folio: string
  /** fecha_entrada en segundos UTC (llave de comparación) */
  seconds: number
  operador: string
  ruta: string
  bruto: number
  camion: number
  /** Peso RSU en kg */
  rsuKg: number
}

export interface ExcelData {
  rows: ExcelRow[]
  inicio: string | null
  objetivo: number | null
  sinParsear: string[]
}

export const toNum = (v: any): number => (typeof v === 'number' ? v : parseFloat((v ?? '').toString().replace(/,/g, '').trim()))

const SEIS_HORAS = 6 * 3600

/**
 * Convierte fecha+hora del Excel a segundos UTC. Las celdas vienen mezcladas:
 *  - número de serie de Excel (fecha entera / hora fracción del día): lo más común; trae los segundos exactos.
 *  - texto dd/m/yyyy + H:mm:ss.
 * Se leen los valores CRUDOS (raw: true) porque el texto formateado puede traer H:mm sin segundos.
 * Las horas son de México (UTC-6), por eso se suman 6 h.
 */
export function excelFechaHoraASegundos(fecha: any, hora: any): number | null {
  if (typeof fecha === 'number' && typeof hora === 'number') {
    const diasUnix = fecha - 25569 // 25569 = días entre 1899-12-30 y 1970-01-01
    return Math.round(diasUnix * 86400 + hora * 86400) + SEIS_HORAS
  }
  const f = (fecha ?? '').toString().trim()
  const h = (hora ?? '').toString().trim()
  const dmy = f.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  const hm = h.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
  if (!dmy || !hm) return null
  const [, d, mo, y] = dmy
  return Math.floor(Date.UTC(+y, +mo - 1, +d, +hm[1], +hm[2], +(hm[3] ?? 0)) / 1000) + SEIS_HORAS
}

/** El encabezado va en una fila cuya primera celda es "Folio"; arriba hay FOLIO ANTERIOR / OBJETIVO / FOLIO CON EL QUE INICIAR. */
export function leerExcel(filePath: string): ExcelData {
  const wb = XLSX.readFile(filePath)
  const ws = wb.Sheets[wb.SheetNames[0]]
  const rows: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true })
  const h = rows.findIndex(r => (r?.[0] ?? '').toString().trim().toLowerCase() === 'folio')
  if (h < 0) throw new Error(`No se encontró la fila de encabezado "Folio" en ${filePath}`)

  const iInicio = rows.findIndex(r => (r?.[0] ?? '').toString().includes('FOLIO CON EL QUE INICIAR'))
  const inicio = iInicio >= 0 ? (rows[iInicio + 1]?.[0] ?? '').toString().trim() || null : null
  const objetivo = rows.slice(0, h).map(r => toNum(r?.[12])).find(n => !Number.isNaN(n) && n > 0) ?? null

  const result: ExcelRow[] = []
  const sinParsear: string[] = []
  for (const r of rows.slice(h + 1)) {
    if (!r || r.length === 0) continue
    const folio = (r[0] ?? '').toString().trim()
    if (!folio || /^(total|folio)$/i.test(folio)) continue
    const seconds = excelFechaHoraASegundos(r[5], r[6])
    if (seconds === null) {
      sinParsear.push(folio)
      continue
    }
    result.push({
      folio,
      seconds,
      operador: (r[2] ?? '').toString().trim(),
      ruta: (r[3] ?? '').toString().trim(),
      bruto: toNum(r[7]),
      camion: toNum(r[8]),
      rsuKg: Math.round(toNum(r[9]) * 1000),
    })
  }
  return { rows: result, inicio, objetivo, sinParsear }
}

// ---------- Supabase ----------

export interface DbRow {
  id: string
  folio: string
  fecha_entrada: string
  peso_entrada: number | null
  peso_salida: number | null
  [key: string]: any
}

export const dbSeconds = (r: DbRow) => Math.floor(new Date(r.fecha_entrada).getTime() / 1000)
export const porFecha = (a: DbRow, b: DbRow) => new Date(a.fecha_entrada).getTime() - new Date(b.fecha_entrada).getTime()
export const formatFolio = (prefijo: string, n: number) => `${prefijo}-${n.toString().padStart(7, '0')}`
export const numFolio = (folio: string) => {
  const m = folio.match(/-(\d+)$/)
  return m ? parseInt(m[1], 10) : NaN
}

/** Registros de la empresa entre from y to (si no hay to, todos los posteriores), paginando de a 1000. */
export async function traerRegistros(ctx: Contexto, claveEmpresa: number, from: string, to?: string): Promise<DbRow[]> {
  const out: DbRow[] = []
  for (let offset = 0; ; offset += 1000) {
    let q = ctx.supabase.from('registros').select('*').eq('clave_empresa', claveEmpresa).gte('fecha_entrada', from)
    if (to) q = q.lt('fecha_entrada', to)
    const { data, error } = await q.order('fecha_entrada', { ascending: true }).order('id', { ascending: true }).range(offset, offset + 999)
    if (error) {
      console.error(`Error consultando Supabase para clave_empresa=${claveEmpresa}:`, error)
      process.exit(1)
    }
    out.push(...(data as DbRow[]))
    if (!data || data.length < 1000) break
  }
  return out
}

/** Último folio numérico de la empresa ANTES del mes, con prefijo exacto (no mezcla PALA-… en la misma clave). */
export async function ultimoFolioAntesDelMes(ctx: Contexto, claveEmpresa: number, prefijo: string): Promise<number> {
  const { data, error } = await ctx.supabase
    .from('registros')
    .select('folio')
    .eq('clave_empresa', claveEmpresa)
    .like('folio', `${prefijo}-%`)
    .lt('fecha_entrada', ctx.start)
    .order('folio', { ascending: false })
    .limit(1)
  if (error) {
    console.error(`Error buscando último folio previo para clave_empresa=${claveEmpresa}:`, error)
    process.exit(1)
  }
  if (!data || data.length === 0) return 0
  const n = numFolio(data[0].folio as string)
  if (Number.isNaN(n)) {
    console.error(`No se pudo parsear folio previo "${data[0].folio}"`)
    process.exit(1)
  }
  return n
}
