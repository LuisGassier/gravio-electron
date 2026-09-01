/**
 * Sincronización de entidades maestras desde Supabase a SQLite
 * Para reflejar cambios realizados en Supabase
 */

import { supabase } from './supabase'

interface SyncResult {
  success: boolean
  synced: number
  errors: string[]
}

/**
 * Descarga solo filas creadas/actualizadas desde la última sincronización de esa tabla,
 * usando la columna updated_at. Evita traer la tabla completa en cada corrida.
 */
function getSince(storageKey: string): string {
  const last = localStorage.getItem(storageKey)
  // Si nunca se ha sincronizado, traer desde el inicio de los tiempos (primera carga completa)
  return last || new Date(0).toISOString()
}

/**
 * Sincroniza vehículos desde Supabase a SQLite local (incremental por updated_at)
 */
export async function syncVehiculos(): Promise<SyncResult> {
  const result: SyncResult = { success: true, synced: 0, errors: [] }

  try {
    if (!supabase) {
      return { success: false, synced: 0, errors: ['Supabase no configurado'] }
    }

    const storageKey = 'lastVehiculosEntitySync'
    const { data, error } = await supabase
      .from('vehiculos')
      .select('*')
      .gte('updated_at', getSince(storageKey))
      .order('updated_at', { ascending: false })

    if (error) {
      result.success = false
      result.errors.push(`Error al obtener vehículos: ${error.message}`)
      return result
    }

    if (!data || data.length === 0) {
      return result
    }

    // Insertar/actualizar en SQLite local
    for (const vehiculo of data) {
      try {
        await window.electron.db.run(
          `INSERT OR REPLACE INTO vehiculos (id, no_economico, placas, clave_empresa, created_at)
           VALUES (?, ?, ?, ?, ?)`,
          [
            vehiculo.id,
            vehiculo.no_economico,
            vehiculo.placas,
            vehiculo.clave_empresa,
            vehiculo.created_at,
          ]
        )
        result.synced++
      } catch (err) {
        result.errors.push(`Error al guardar vehículo ${vehiculo.id}: ${err}`)
      }
    }

    localStorage.setItem(storageKey, new Date().toISOString())

  } catch (error) {
    result.success = false
    result.errors.push(`Error general: ${error}`)
  }

  return result
}

/**
 * Sincroniza operadores desde Supabase a SQLite local (incremental por updated_at)
 */
export async function syncOperadores(): Promise<SyncResult> {
  const result: SyncResult = { success: true, synced: 0, errors: [] }

  try {
    if (!supabase) {
      return { success: false, synced: 0, errors: ['Supabase no configurado'] }
    }

    const storageKey = 'lastOperadoresEntitySync'
    const { data, error } = await supabase
      .from('operadores')
      .select('*')
      .gte('updated_at', getSince(storageKey))
      .order('updated_at', { ascending: false })

    if (error) {
      result.success = false
      result.errors.push(`Error al obtener operadores: ${error.message}`)
      return result
    }

    if (!data || data.length === 0) {
      return result
    }

    // Insertar/actualizar en SQLite local
    for (const operador of data) {
      try {
        await window.electron.db.run(
          `INSERT OR REPLACE INTO operadores (id, operador, clave_operador, created_at)
           VALUES (?, ?, ?, ?)`,
          [
            operador.id,
            operador.operador,
            operador.clave_operador,
            operador.created_at,
          ]
        )
        result.synced++
      } catch (err) {
        result.errors.push(`Error al guardar operador ${operador.id}: ${err}`)
      }
    }

    // Sincronizar operadores_empresas (tabla puente sin timestamp, se trae completa;
    // es pequeña y solo se consulta si hubo operadores nuevos/actualizados)
    const { data: opEmpresas } = await supabase
      .from('operadores_empresas')
      .select('*')

    if (opEmpresas && opEmpresas.length > 0) {
      for (const oe of opEmpresas) {
        try {
          await window.electron.db.run(
            `INSERT OR REPLACE INTO operadores_empresas (operador_id, clave_empresa)
             VALUES (?, ?)`,
            [oe.operador_id, oe.clave_empresa]
          )
        } catch (err) {
          // Silenciar errores de duplicados
        }
      }
    }

    localStorage.setItem(storageKey, new Date().toISOString())

  } catch (error) {
    result.success = false
    result.errors.push(`Error general: ${error}`)
  }

  return result
}

/**
 * Sincroniza rutas desde Supabase a SQLite local (incremental por updated_at)
 */
export async function syncRutas(): Promise<SyncResult> {
  const result: SyncResult = { success: true, synced: 0, errors: [] }

  try {
    if (!supabase) {
      return { success: false, synced: 0, errors: ['Supabase no configurado'] }
    }

    const storageKey = 'lastRutasEntitySync'
    const { data, error } = await supabase
      .from('rutas')
      .select('*')
      .gte('updated_at', getSince(storageKey))
      .order('updated_at', { ascending: false })

    if (error) {
      result.success = false
      result.errors.push(`Error al obtener rutas: ${error.message}`)
      return result
    }

    if (!data || data.length === 0) {
      return result
    }

    // Insertar/actualizar en SQLite local
    for (const ruta of data) {
      try {
        await window.electron.db.run(
          `INSERT OR REPLACE INTO rutas (id, ruta, clave_ruta, clave_empresa)
           VALUES (?, ?, ?, ?)`,
          [ruta.id, ruta.ruta, ruta.clave_ruta, ruta.clave_empresa]
        )
        result.synced++
      } catch (err) {
        result.errors.push(`Error al guardar ruta ${ruta.id}: ${err}`)
      }
    }

    localStorage.setItem(storageKey, new Date().toISOString())

  } catch (error) {
    result.success = false
    result.errors.push(`Error general: ${error}`)
  }

  return result
}

/**
 * Sincroniza conceptos desde Supabase a SQLite local (incremental por updated_at)
 */
export async function syncConceptos(): Promise<SyncResult> {
  const result: SyncResult = { success: true, synced: 0, errors: [] }

  try {
    if (!supabase) {
      return { success: false, synced: 0, errors: ['Supabase no configurado'] }
    }

    const storageKey = 'lastConceptosEntitySync'
    const { data, error } = await supabase
      .from('conceptos')
      .select('*')
      .gte('updated_at', getSince(storageKey))
      .order('updated_at', { ascending: false })

    if (error) {
      result.success = false
      result.errors.push(`Error al obtener conceptos: ${error.message}`)
      return result
    }

    if (!data || data.length === 0) {
      return result
    }

    // Insertar/actualizar en SQLite local
    for (const concepto of data) {
      try {
        await window.electron.db.run(
          `INSERT OR REPLACE INTO conceptos (id, nombre, clave_concepto, activo, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            concepto.id,
            concepto.nombre,
            concepto.clave_concepto,
            concepto.activo ? 1 : 0,
            concepto.created_at,
            concepto.updated_at,
          ]
        )
        result.synced++
      } catch (err) {
        result.errors.push(`Error al guardar concepto ${concepto.id}: ${err}`)
      }
    }

    // Sincronizar conceptos_empresas (tabla puente sin timestamp, se trae completa;
    // es pequeña y solo se consulta si hubo conceptos nuevos/actualizados)
    const { data: concEmpresas } = await supabase
      .from('conceptos_empresas')
      .select('*')

    if (concEmpresas && concEmpresas.length > 0) {
      for (const ce of concEmpresas) {
        try {
          await window.electron.db.run(
            `INSERT OR REPLACE INTO conceptos_empresas (concepto_id, clave_empresa)
             VALUES (?, ?)`,
            [ce.concepto_id, ce.clave_empresa]
          )
        } catch (err) {
          // Silenciar errores de duplicados
        }
      }
    }

    localStorage.setItem(storageKey, new Date().toISOString())

  } catch (error) {
    result.success = false
    result.errors.push(`Error general: ${error}`)
  }

  return result
}

/**
 * Sincroniza empresas desde Supabase a SQLite local
 */
export async function syncEmpresas(): Promise<SyncResult> {
  const result: SyncResult = { success: true, synced: 0, errors: [] }

  try {
    if (!supabase) {
      return { success: false, synced: 0, errors: ['Supabase no configurado'] }
    }

    // Obtener empresas de Supabase
    const { data, error } = await supabase
      .from('empresa')
      .select('*')
      .order('clave_empresa', { ascending: true })

    if (error) {
      result.success = false
      result.errors.push(`Error al obtener empresas: ${error.message}`)
      return result
    }

    if (!data || data.length === 0) {
      return result
    }

    // Insertar/actualizar en SQLite local
    for (const empresa of data) {
      try {
        await window.electron.db.run(
          `INSERT OR REPLACE INTO empresa (id, empresa, clave_empresa, prefijo)
           VALUES (?, ?, ?, ?)`,
          [empresa.id, empresa.empresa, empresa.clave_empresa, empresa.prefijo]
        )
        result.synced++
      } catch (err) {
        result.errors.push(`Error al guardar empresa ${empresa.id}: ${err}`)
      }
    }


  } catch (error) {
    result.success = false
    result.errors.push(`Error general: ${error}`)
  }

  return result
}

/**
 * Sincroniza todas las entidades maestras
 */
export async function syncAllEntities(): Promise<{
  vehiculos: SyncResult
  operadores: SyncResult
  rutas: SyncResult
  conceptos: SyncResult
  empresas: SyncResult
}> {


  const results = {
    vehiculos: await syncVehiculos(),
    operadores: await syncOperadores(),
    rutas: await syncRutas(),
    conceptos: await syncConceptos(),
    empresas: await syncEmpresas(),
  }

  return results
}
