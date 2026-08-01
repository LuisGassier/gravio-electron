/**
 * Caché en memoria para catálogos (empresas, conceptos, etc.)
 * Evita queries repetitivas a la base de datos
 */

interface CacheEntry<T> {
  data: T
  timestamp: number
}

interface EmpresaCache {
  clave_empresa: number
  empresa: string
  imprime_tickets: boolean
}

export interface EmpresaLimite {
  id: string
  clave_empresa: number
  ilimitada: boolean
  limite_toneladas: number | null
  habilitado: boolean
}

interface ConceptoCache {
  id: string
  clave_concepto: number
  nombre: string
}

// Listeners para cambios de límites (usado por WeighingPanel para re-render en tiempo real)
type LimiteChangeListener = (claveEmpresa: number) => void
const limiteChangeListeners: LimiteChangeListener[] = []

export function onEmpresaLimiteChange(cb: LimiteChangeListener): () => void {
  limiteChangeListeners.push(cb)
  return () => {
    const i = limiteChangeListeners.indexOf(cb)
    if (i > -1) limiteChangeListeners.splice(i, 1)
  }
}

export function notifyEmpresaLimiteChange(claveEmpresa: number) {
  limiteChangeListeners.forEach(cb => cb(claveEmpresa))
}

class CatalogCache {
  private empresasCache: Map<number, CacheEntry<EmpresaCache>> = new Map()
  private conceptosCache: Map<string, CacheEntry<ConceptoCache>> = new Map()
  private empresaLimitesCache: Map<number, CacheEntry<EmpresaLimite>> = new Map()
  private readonly TTL = 5 * 60 * 1000 // 5 minutos
  private readonly LIMITE_TTL = 60 * 1000 // 1 minuto (datos críticos)

  /**
   * Obtiene una empresa por clave (con caché) — devuelve nombre e imprime_tickets
   */
  async getEmpresaData(claveEmpresa: number): Promise<{ nombre: string; imprimeTickets: boolean }> {
    const cached = this.empresasCache.get(claveEmpresa)
    if (cached && Date.now() - cached.timestamp < this.TTL) {
      return { nombre: cached.data.empresa, imprimeTickets: cached.data.imprime_tickets }
    }

    try {
      const result = await window.electron.db.query(
        'SELECT empresa, imprime_tickets FROM empresa WHERE clave_empresa = ?',
        [claveEmpresa]
      )

      if (result && result[0]) {
        const data: EmpresaCache = {
          clave_empresa: claveEmpresa,
          empresa: result[0].empresa,
          imprime_tickets: result[0].imprime_tickets !== 0,
        }
        this.empresasCache.set(claveEmpresa, { data, timestamp: Date.now() })
        return { nombre: data.empresa, imprimeTickets: data.imprime_tickets }
      }
    } catch (error) {
      console.warn('⚠️ Error al obtener empresa:', error)
    }

    return { nombre: 'Sin empresa', imprimeTickets: true }
  }

  /**
   * Obtiene una empresa por clave (con caché)
   */
  async getEmpresa(claveEmpresa: number): Promise<string> {
    const { nombre } = await this.getEmpresaData(claveEmpresa)
    return nombre
  }

  /**
   * Obtiene un concepto por ID (con caché)
   */
  async getConcepto(conceptoId: string): Promise<{ clave: number; nombre: string }> {
    // 1. Verificar caché
    const cached = this.conceptosCache.get(conceptoId)
    if (cached && Date.now() - cached.timestamp < this.TTL) {
      console.log(`📦 Concepto ${conceptoId} obtenido de caché`)
      return { clave: cached.data.clave_concepto, nombre: cached.data.nombre }
    }

    // 2. Consultar BD
    try {
      const result = await window.electron.db.query(
        'SELECT clave_concepto, nombre FROM conceptos WHERE id = ?',
        [conceptoId]
      )

      if (result && result[0]) {
        const conceptoData = {
          id: conceptoId,
          clave_concepto: result[0].clave_concepto || 0,
          nombre: result[0].nombre || 'Sin concepto'
        }

        // 3. Guardar en caché
        this.conceptosCache.set(conceptoId, {
          data: conceptoData,
          timestamp: Date.now()
        })

        console.log(`💾 Concepto ${conceptoId} guardado en caché`)
        return { clave: conceptoData.clave_concepto, nombre: conceptoData.nombre }
      }
    } catch (error) {
      console.warn('⚠️ Error al obtener concepto:', error)
    }

    return { clave: 0, nombre: 'Sin concepto' }
  }

  /**
   * Precarga empresas en caché (útil al inicio de la app)
   */
  async preloadEmpresas(): Promise<void> {
    try {
      const empresas = await window.electron.db.query('SELECT clave_empresa, empresa, imprime_tickets FROM empresa')

      for (const empresa of empresas) {
        this.empresasCache.set(empresa.clave_empresa, {
          data: { ...empresa, imprime_tickets: empresa.imprime_tickets !== 0 },
          timestamp: Date.now()
        })
      }

      console.log(`✅ Precargadas ${empresas.length} empresas en caché`)
    } catch (error) {
      console.warn('⚠️ Error al precargar empresas:', error)
    }
  }

  /**
   * Precarga conceptos en caché (útil al inicio de la app)
   */
  async preloadConceptos(): Promise<void> {
    try {
      const conceptos = await window.electron.db.query('SELECT id, clave_concepto, nombre FROM conceptos WHERE activo = 1')

      for (const concepto of conceptos) {
        this.conceptosCache.set(concepto.id, {
          data: concepto,
          timestamp: Date.now()
        })
      }

      console.log(`✅ Precargados ${conceptos.length} conceptos en caché`)
    } catch (error) {
      console.warn('⚠️ Error al precargar conceptos:', error)
    }
  }

  /**
   * Invalida toda la caché (útil después de sincronizar catálogos)
   */
  invalidateAll(): void {
    this.empresasCache.clear()
    this.conceptosCache.clear()
    this.empresaLimitesCache.clear()
    console.log('🗑️ Caché de catálogos invalidada')
  }

  /**
   * Invalida empresa específica
   */
  invalidateEmpresa(claveEmpresa: number): void {
    this.empresasCache.delete(claveEmpresa)
    console.log(`🗑️ Empresa ${claveEmpresa} invalidada de caché`)
  }

  /**
   * Invalida concepto específico
   */
  invalidateConcepto(conceptoId: string): void {
    this.conceptosCache.delete(conceptoId)
    console.log(`🗑️ Concepto ${conceptoId} invalidado de caché`)
  }

  /**
   * Obtiene el límite mensual de una empresa (con caché de 1 min)
   */
  async getEmpresaLimite(claveEmpresa: number): Promise<EmpresaLimite | null> {
    const cached = this.empresaLimitesCache.get(claveEmpresa)
    if (cached && Date.now() - cached.timestamp < this.LIMITE_TTL) {
      return cached.data
    }

    try {
      const result = await window.electron.db.query(
        'SELECT id, clave_empresa, ilimitada, limite_toneladas, habilitado FROM empresa_limites WHERE clave_empresa = ?',
        [claveEmpresa]
      )
      if (result && result[0]) {
        const data: EmpresaLimite = {
          id: result[0].id,
          clave_empresa: result[0].clave_empresa,
          ilimitada: result[0].ilimitada !== 0,
          limite_toneladas: result[0].limite_toneladas ?? null,
          habilitado: result[0].habilitado !== 0,
        }
        this.empresaLimitesCache.set(claveEmpresa, { data, timestamp: Date.now() })
        return data
      }
    } catch (error) {
      console.warn('⚠️ Error al obtener empresa_limites:', error)
    }
    return null
  }

  /**
   * Calcula el consumo mensual local en toneladas (replica consumo_mensual_empresa de Postgres)
   */
  async getConsumoMensualLocal(claveEmpresa: number): Promise<number> {
    const now = new Date()
    const year = now.getFullYear()
    const month = now.getMonth() // 0-based

    // Inicio y fin del mes en UTC (timestamps Unix en segundos)
    const inicioMes = Math.floor(new Date(year, month, 1, 0, 0, 0).getTime() / 1000)
    const finMes = Math.floor(new Date(year, month + 1, 1, 0, 0, 0).getTime() / 1000)

    try {
      const result = await window.electron.db.query(
        `SELECT COALESCE(SUM((peso_entrada - peso_salida) / 1000.0), 0) as toneladas
         FROM registros
         WHERE clave_empresa = ?
           AND peso_entrada IS NOT NULL AND peso_salida IS NOT NULL
           AND peso_entrada > peso_salida
           AND fecha_entrada >= ?
           AND fecha_entrada < ?`,
        [claveEmpresa, inicioMes, finMes]
      )
      return result?.[0]?.toneladas ?? 0
    } catch (error) {
      console.warn('⚠️ Error al calcular consumo mensual local:', error)
      return 0
    }
  }

  /**
   * Invalida el caché del límite de una empresa específica
   */
  invalidateEmpresaLimite(claveEmpresa: number): void {
    this.empresaLimitesCache.delete(claveEmpresa)
  }

  /**
   * Obtiene estadísticas del caché
   */
  getStats(): { empresas: number; conceptos: number; size: string } {
    const empresasCount = this.empresasCache.size
    const conceptosCount = this.conceptosCache.size

    // Estimar tamaño aproximado en memoria
    const avgEmpresaSize = 100 // bytes aprox
    const avgConceptoSize = 150 // bytes aprox
    const totalBytes = (empresasCount * avgEmpresaSize) + (conceptosCount * avgConceptoSize)
    const totalKB = (totalBytes / 1024).toFixed(2)

    return {
      empresas: empresasCount,
      conceptos: conceptosCount,
      size: `${totalKB} KB`
    }
  }
}

// Singleton global
export const catalogCache = new CatalogCache()

export function invalidateEmpresaLimiteAndNotify(claveEmpresa: number) {
  catalogCache.invalidateEmpresaLimite(claveEmpresa)
  notifyEmpresaLimiteChange(claveEmpresa)
}
