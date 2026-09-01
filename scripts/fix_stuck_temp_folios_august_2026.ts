/**
 * One-off repair: 16 August 2026 records got stuck at TEMP-#### folios when
 * renumber_folios_august_2026.ts collided with new physical records entered
 * live in production on Sept 1 (which grabbed OOSL-0001651/0001652).
 * Assigns them OOSL-0001653..0001668, which do not collide with anything.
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

const FIXES: { id: string; folio: string }[] = [
  { id: '4b13a9a0-48df-4cc8-a969-c45406f0af20', folio: 'OOSL-0001653' },
  { id: 'a0b23baf-705d-4852-a0db-28b347d30973', folio: 'OOSL-0001654' },
  { id: '396ddf91-3616-4b45-8c22-9e87ba707b8e', folio: 'OOSL-0001655' },
  { id: '8dafac3c-ef8c-4f18-973e-c0f9694c0a77', folio: 'OOSL-0001656' },
  { id: '91449725-fc8e-4318-a785-9ad53800ddc4', folio: 'OOSL-0001657' },
  { id: '759f1e3c-678f-4765-8dfc-54562a69b77d', folio: 'OOSL-0001658' },
  { id: '01c7f095-8635-451c-9a97-eb16debbaf87', folio: 'OOSL-0001659' },
  { id: '1796eb39-8d80-45ea-8ba7-bb272c97cdf9', folio: 'OOSL-0001660' },
  { id: 'c0f8c819-4c4c-474e-ba75-04efe330a54f', folio: 'OOSL-0001661' },
  { id: '13d02b4a-412d-4882-a0e2-b4e481063a1e', folio: 'OOSL-0001662' },
  { id: '427670f0-ff33-4a39-8220-8bb0f2b5f093', folio: 'OOSL-0001663' },
  { id: '20bdd613-51d4-4e64-b3e7-cb898f905c74', folio: 'OOSL-0001664' },
  { id: '2d0c972f-e456-4fbf-ad1f-5a6c8d2e3b3c', folio: 'OOSL-0001665' },
  { id: '1ec4e62c-77df-4880-b694-22787502b581', folio: 'OOSL-0001666' },
  { id: 'eecdfad9-e66d-45d1-a330-25463b5bec76', folio: 'OOSL-0001667' },
  { id: 'bbad2d42-e8f4-42bf-adc3-30f6b729c3c5', folio: 'OOSL-0001668' },
]

async function main() {
  for (const fix of FIXES) {
    const { error } = await supabase
      .from('registros')
      .update({ folio: fix.folio })
      .eq('id', fix.id)

    if (error) {
      console.error(`❌ Error fixing ${fix.id} -> ${fix.folio}:`, error)
      process.exit(1)
    }
    console.log(`✓ ${fix.id} -> ${fix.folio}`)
  }
  console.log('\n✨ 16 registros reparados')
}

main().catch(err => {
  console.error('❌ Error:', err)
  process.exit(1)
})
