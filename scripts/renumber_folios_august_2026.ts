/**
 * Renumber August 2026 records with consecutive folios starting after July 2026
 *
 * The backfill run for August left 13 orphaned/skipped folio numbers (gaps) because
 * the collision-avoidance logic in backfill_ooslmp.ts permanently burns folio numbers
 * whenever it sees them as "used" in a stale snapshot, even if they end up unassigned.
 * This script repacks August's folios into a clean consecutive sequence.
 *
 * IMPORTANT: Uses Mexico time (UTC-6) to determine month boundaries!
 */

import { createClient } from '@supabase/supabase-js'
import dotenv from 'dotenv'

dotenv.config({ path: '.env.backfill' })
dotenv.config({ path: '.env' })

const SUPABASE_URL = process.env.SUPABASE_URL || ''
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
const CLAVE_EMPRESA = 4
const DRY_RUN = process.env.DRY_RUN === 'true'

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('❌ Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY')
  process.exit(1)
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false }
})

function getMexicoDate(utcTimestamp: string): { date: Date; month: number; year: number } {
  const d = new Date(utcTimestamp)
  const mxDate = new Date(d.getTime() - 6 * 60 * 60 * 1000) // UTC-6
  return {
    date: mxDate,
    month: mxDate.getUTCMonth() + 1,
    year: mxDate.getUTCFullYear()
  }
}

async function renumber() {
  console.log('🔄 Renumerando folios de agosto 2026 (HORA MÉXICO UTC-6)...')
  console.log(`   ${DRY_RUN ? '📋 MODO DRY RUN' : '🔥 MODO EJECUCIÓN'}\n`)

  console.log('📥 Buscando último folio de julio 2026 (hora México)...')
  const { data: julRecords, error: julError } = await supabase
    .from('registros')
    .select('id, folio, fecha_entrada')
    .eq('clave_empresa', CLAVE_EMPRESA)
    .gte('fecha_entrada', '2026-07-01T00:00:00Z')
    .lt('fecha_entrada', '2026-09-01T00:00:00Z')
    .not('folio', 'is', null)
    .order('fecha_entrada', { ascending: false })
    .limit(1000)

  if (julError) {
    console.error('❌ Error fetching records:', julError)
    process.exit(1)
  }

  let lastJulyFolio = 0
  for (const r of julRecords || []) {
    const mxTime = getMexicoDate(r.fecha_entrada)
    if (mxTime.month === 7 && mxTime.year === 2026) {
      const folioNum = parseInt(r.folio.replace('OOSL-', ''), 10)
      lastJulyFolio = Math.max(lastJulyFolio, folioNum)
    }
  }

  if (lastJulyFolio === 0) {
    console.log('⚠️ No se encontraron registros de julio 2026 (hora México)')
    process.exit(1)
  }

  const startFolioNum = lastJulyFolio + 1
  console.log(`✓ Último folio de julio: OOSL-${String(lastJulyFolio).padStart(7, '0')}`)
  console.log(`✓ Agosto 2026 comenzará en: OOSL-${String(startFolioNum).padStart(7, '0')}\n`)

  console.log('📥 Obteniendo registros de agosto 2026 (hora México)...')
  const { data: augRecords, error: augError } = await supabase
    .from('registros')
    .select('id, folio, fecha_entrada, numero_economico')
    .eq('clave_empresa', CLAVE_EMPRESA)
    .gte('fecha_entrada', '2026-07-31T06:00:00Z') // Jul 31 6am UTC = Aug 1 12am México
    .lt('fecha_entrada', '2026-09-01T06:00:00Z')  // Sep 1 6am UTC = Sep 1 12am México
    .order('fecha_entrada', { ascending: true })

  if (augError) {
    console.error('❌ Error fetching records:', augError)
    process.exit(1)
  }

  const augustRecords = (augRecords || []).filter(r => {
    const mxTime = getMexicoDate(r.fecha_entrada)
    return mxTime.month === 8 && mxTime.year === 2026
  })

  if (augustRecords.length === 0) {
    console.log('⚠️ No hay registros de agosto 2026 (hora México)')
    process.exit(0)
  }

  console.log(`✓ ${augustRecords.length} registros de agosto 2026 (hora México)\n`)

  console.log('1️⃣ Asignando folios temporales...')
  const tempUpdates = augustRecords.map((r, i) => ({
    id: r.id,
    folio: `TEMP-${String(i + 1).padStart(4, '0')}`
  }))

  if (!DRY_RUN) {
    for (const update of tempUpdates) {
      const { error } = await supabase
        .from('registros')
        .update({ folio: update.folio })
        .eq('id', update.id)

      if (error) {
        console.error(`❌ Error updating record ${update.id}:`, error)
        process.exit(1)
      }
    }
    console.log(`✓ ${augustRecords.length} folios temporales asignados\n`)
  } else {
    console.log(`[DRY] Se asignarían ${augustRecords.length} folios temporales\n`)
  }

  console.log('2️⃣ Renumerando a folios consecutivos OOSL...')
  const finalUpdates = augustRecords.map((r, i) => ({
    id: r.id,
    newFolio: `OOSL-${String(startFolioNum + i).padStart(7, '0')}`,
    numero_economico: r.numero_economico,
    fecha_entrada: r.fecha_entrada,
    position: i + 1
  }))

  if (!DRY_RUN) {
    for (const update of finalUpdates) {
      const { error } = await supabase
        .from('registros')
        .update({ folio: update.newFolio })
        .eq('id', update.id)

      if (error) {
        console.error(`❌ Error renumbering record ${update.id}:`, error)
        process.exit(1)
      }
    }
  }

  console.log('✓ Folios renumerados exitosamente\n')
  console.log('📊 Resultado final:')
  console.log(`   Primer folio: ${finalUpdates[0].newFolio}`)
  console.log(`   Último folio: ${finalUpdates[finalUpdates.length - 1].newFolio}`)
  console.log(`   Total: ${finalUpdates.length} registros`)
  console.log(`\n   Ejemplo de registros (hora México):`)

  const samples = [
    finalUpdates[0],
    finalUpdates[Math.floor(finalUpdates.length / 2)],
    finalUpdates[finalUpdates.length - 1]
  ]

  samples.forEach(s => {
    const mxTime = getMexicoDate(s.fecha_entrada)
    console.log(`   ${s.position}: ${s.newFolio} @ ${mxTime.date.toLocaleString()} (${s.numero_economico})`)
  })

  console.log('\n✨ ¡Completado!')
  if (DRY_RUN) {
    console.log('   (sin cambios en BD)')
  }
}

renumber().catch(err => {
  console.error('❌ Error:', err)
  process.exit(1)
})
