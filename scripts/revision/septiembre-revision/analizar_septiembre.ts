/**
 * SOLO LECTURA. Compara cada Excel de septiembre 2026 contra Supabase (por fecha_entrada, no por folio)
 * e imprime: filas Excel vs DB, sobrantes en DB, faltantes en DB, totales vs OBJETIVO y folio inicial.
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

const supabase = createClient(
  process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  { auth: { persistSession: false } },
)

const START = '2026-09-01T06:00:00Z'
const END = '2026-10-01T06:00:00Z'

const FILES = [
  { file: 'Municipio de Amozoc.xlsx', clave: 6, prefijo: 'AMOZ' },
  { file: 'Municipio San Andrés Cholula.xlsx', clave: 7, prefijo: 'MSAC' },
  { file: 'Municipio de Cuautlancingo.xlsx', clave: 8, prefijo: 'MCUA' },
  { file: 'Municipio de San Pedro Cholula.xlsx', clave: 10, prefijo: 'MSPC' },
  { file: 'Municipio de Coronango.xlsx', clave: 12, prefijo: 'MCOR' },
  { file: 'Municipio de Santa Clara Ocoyucan.xlsx', clave: 11, prefijo: 'MSCO' },
  { file: 'Central de Abastos (1).xlsx', clave: 5, prefijo: 'CEAB' },
  { file: 'Parques y Jardines (1).xlsx', clave: 3, prefijo: 'PYJR' },
  { file: 'OOSLMP.xlsx', clave: 4, prefijo: 'OOSL' },
]

function toMillis(fecha: string, hora: string): number | null {
  let d, mo, y
  const dmy = fecha.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  const mdy = fecha.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/)
  if (dmy) [, d, mo, y] = dmy
  else if (mdy) { [, mo, d, y] = mdy; y = `20${y}` }
  else return null
  const hm = hora.match(/^(\d{1,2}):(\d{2}):(\d{2})$/)
  if (!hm) return null
  return Date.UTC(+y!, +mo! - 1, +d!, +hm[1] + 6, +hm[2], +hm[3])
}
const num = (v: any) => parseFloat((v ?? '').toString().replace(/,/g, '').trim())

function readExcel(filePath: string) {
  const wb = XLSX.readFile(filePath)
  const rows: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false })
  const h = rows.findIndex(r => (r?.[0] ?? '').toString().trim().toLowerCase() === 'folio')
  let inicio: string | null = null
  const i = rows.findIndex(r => (r?.[0] ?? '').toString().includes('FOLIO CON EL QUE INICIAR'))
  if (i >= 0) inicio = (rows[i + 1]?.[0] ?? '').toString().trim()
  const objetivo = rows.slice(0, h).map(r => num(r?.[12])).find(n => !Number.isNaN(n)) ?? null
  const data = rows.slice(h + 1).filter(r => r?.[0] && !/^(total|folio)$/i.test(r[0].toString().trim()))
  return data.map(r => ({
    folio: r[0].toString().trim(), operador: (r[2] ?? '').toString().trim(), ruta: (r[3] ?? '').toString().trim(),
    sec: (() => { const m = toMillis((r[5] ?? '').toString().trim(), (r[6] ?? '').toString().trim()); return m === null ? null : Math.floor(m / 1000) })(),
    rsu: num(r[9]),
  })).reduce((acc, r) => { acc.rows.push(r); return acc }, { rows: [] as any[], inicio, objetivo })
}

async function main() {
  for (const { file, clave, prefijo } of FILES) {
    const ex = readExcel(path.join(__dirname, file))
    const { data: db, error } = await supabase.from('registros').select('id,folio,fecha_entrada,ruta,operador,peso_entrada,peso_salida')
      .eq('clave_empresa', clave).gte('fecha_entrada', START).lt('fecha_entrada', END).order('fecha_entrada')
    if (error) throw error
    const sec = (r: any) => Math.floor(new Date(r.fecha_entrada).getTime() / 1000)
    const exSecs = new Set(ex.rows.map((r: any) => r.sec))
    const dbSecs = new Set(db!.map(sec))
    const sobran = db!.filter(r => !exSecs.has(sec(r)))
    const faltan = ex.rows.filter((r: any) => !dbSecs.has(r.sec))
    const sinParse = ex.rows.filter((r: any) => r.sec === null)
    const dupEx = ex.rows.length - exSecs.size
    const netoKeep = db!.filter(r => exSecs.has(sec(r))).reduce((s, r) => s + (r.peso_entrada - r.peso_salida) / 1000, 0)
    const sumEx = ex.rows.reduce((s: number, r: any) => s + (Number.isNaN(r.rsu) ? 0 : r.rsu), 0)
    const netoSobran = sobran.reduce((s, r) => s + (r.peso_entrada - r.peso_salida) / 1000, 0)
    console.log(`\n=== ${file} (${prefijo}, clave ${clave}) ===`)
    console.log(`  Excel: ${ex.rows.length} filas | DB septiembre: ${db!.length} | folio inicio (Excel): ${ex.inicio} | OBJETIVO: ${ex.objetivo}`)
    console.log(`  Suma RSU Excel: ${sumEx.toFixed(2)} t | DB que coincide con Excel: ${netoKeep.toFixed(2)} t`)
    console.log(`  SOBRAN en DB (no están en Excel): ${sobran.length} (${netoSobran.toFixed(2)} t) | FALTAN en DB: ${faltan.length} | sin parsear: ${sinParse.length} | timestamps duplicados en Excel: ${dupEx}`)
    sobran.slice(0, 4).forEach(r => console.log(`     sobra ${r.folio} ${r.fecha_entrada}`))
    faltan.slice(0, 4).forEach((r: any) => console.log(`     falta ${r.folio} sec=${r.sec}`))
    const exBySec = new Map(ex.rows.map((r: any) => [r.sec, r]))
    for (const r of db!) {
      const e: any = exBySec.get(sec(r))
      if (!e) continue
      const neto = (Number(r.peso_entrada) - Number(r.peso_salida)) / 1000
      if (Math.abs(neto - e.rsu) > 0.011) console.log(`     PESO DIFERENTE ${r.folio} (excel ${e.folio}): excel=${e.rsu} t, db=${neto.toFixed(3)} t (entrada=${r.peso_entrada}, salida=${r.peso_salida})`)
    }
    if (clave === 4) {
      const c: Record<string, number> = {}
      ex.rows.forEach((r: any) => { const k = `${r.ruta} | ${r.operador}`; c[k] = (c[k] || 0) + 1 })
      console.log('  Rutas/operadores en Excel OOSLMP:', c)
      const nums = ex.rows.map((r: any) => parseInt(r.folio.split('-')[1], 10))
      console.log(`  Folios Excel OOSLMP: ${Math.min(...nums)}..${Math.max(...nums)} (únicos ${new Set(nums).size})`)
      const dbn = db!.map(r => parseInt(r.folio.split('-')[1], 10))
      console.log(`  Folios DB OOSLMP: ${Math.min(...dbn)}..${Math.max(...dbn)} (únicos ${new Set(dbn).size})`)
    }
  }
}
main().catch(e => { console.error(e); process.exit(1) })
