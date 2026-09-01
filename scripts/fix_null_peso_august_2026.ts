/**
 * One-off repair: 4 August 2026 physical records have peso = NULL even though
 * peso_entrada - peso_salida gives a valid RSU weight in range. The general
 * fix pass (FIX_PHYSICAL_RECORDS) skipped them because they weren't flagged
 * out-of-range or too-exact. Backfills peso from peso_entrada - peso_salida.
 */

import { createClient } from '@supabase/supabase-js'
import dotenv from 'dotenv'

dotenv.config({ path: '.env.backfill' })
dotenv.config({ path: '.env' })

const SUPABASE_URL = process.env.SUPABASE_URL || ''
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || ''

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false }
})

const FOLIOS = ['OOSL-0001565', 'OOSL-0001604', 'OOSL-0001613', 'OOSL-0001616']

async function main() {
  const { data: records, error } = await supabase
    .from('registros')
    .select('id, folio, peso_entrada, peso_salida, peso')
    .in('folio', FOLIOS)

  if (error) {
    console.error('❌ Error fetching records:', error)
    process.exit(1)
  }

  for (const r of records || []) {
    const entrada = parseFloat(r.peso_entrada)
    const salida = parseFloat(r.peso_salida)
    const neto = entrada - salida

    const { error: updateError } = await supabase
      .from('registros')
      .update({ peso: neto })
      .eq('id', r.id)

    if (updateError) {
      console.error(`❌ Error updating ${r.folio}:`, updateError)
      process.exit(1)
    }
    console.log(`✓ ${r.folio}: peso ${r.peso} -> ${neto}`)
  }

  console.log(`\n✨ ${records?.length || 0} registros reparados`)
}

main().catch(err => {
  console.error('❌ Error:', err)
  process.exit(1)
})
