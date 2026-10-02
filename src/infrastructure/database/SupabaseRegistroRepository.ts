import type { Result } from '../../domain/shared/Result';
import { ResultFactory } from '../../domain/shared/Result';
import { Registro } from '../../domain/entities/Registro';
import type { RegistroProps } from '../../domain/entities/Registro';
import type { IRegistroRepository } from '../../domain/repositories/IRegistroRepository';
import { supabase } from '../../lib/supabase';

/**
 * Implementación del repositorio de registros usando Supabase
 * Usado principalmente para sincronización desde SQLite
 */
export class SupabaseRegistroRepository implements IRegistroRepository {
  /**
   * Guarda un registro de ENTRADA en Supabase (INSERT puro)
   * El trigger generar_folio() se ejecutará automáticamente si folio es null
   *
   * IMPORTANTE: Solo usa INSERT para crear nuevos registros
   * Para actualizar con salida, usar updateWithSalida()
   */
  async saveEntrada(registro: Registro): Promise<Result<Registro>> {
    try {
      // Folio temporal (TEMP-XXXXXXXX): el trigger de Supabase generará el definitivo.
      // Folio normal: se respeta tal cual — es la fuente de verdad offline.
      const esFolioTemporal = registro.folio?.startsWith('TEMP-') ?? true;
      const folioParaSupabase = esFolioTemporal ? null : registro.folio;

      if (esFolioTemporal) {
        console.warn(`⚠️ saveEntrada: registro ${registro.id} tiene folio temporal (${registro.folio}) — Supabase generará el definitivo`);
      }

      const idOffline = registro.idOffline || registro.id;

      const data = {
        id: registro.id,
        id_offline: idOffline,
        folio: folioParaSupabase,
        clave_ruta: registro.claveRuta,
        ruta: registro.ruta,
        placa_vehiculo: registro.placaVehiculo,
        numero_economico: registro.numeroEconomico,
        clave_operador: registro.claveOperador,
        operador: registro.operador,
        clave_empresa: registro.claveEmpresa,
        clave_concepto: registro.claveConcepto,
        concepto_id: registro.conceptoId || null,
        peso_entrada: registro.pesoEntrada || null,
        peso_salida: null, // Entrada NUNCA tiene peso_salida
        fecha_entrada: registro.fechaEntrada?.toISOString() || null,
        fecha_salida: null, // Entrada NUNCA tiene fecha_salida
        tipo_pesaje: 'entrada', // Forzar tipo entrada
        observaciones: registro.observaciones || null,
        sincronizado: true, // En Supabase siempre es true
        fecha_registro: registro.fechaRegistro.toISOString(),
        registrado_por: registro.registradoPor || null,
      };

      console.log('🔵 SupabaseRegistroRepository.saveEntrada - Datos a enviar:', data);

      // UPSERT por id_offline: la huella generada al crear el registro
      // localmente, estable durante toda su vida (a diferencia del folio,
      // que puede cambiar por renumeración/resolución de colisión, o del
      // `id`, que en teoría también podría originarse en Supabase).
      // Reintentar el mismo registro con los mismos datos siempre converge
      // a la misma fila — nunca puede fallar por "0 filas devueltas" como
      // ocurría con INSERT+.single() cuando el trigger de folio duplicado
      // descartaba el insert silenciosamente.
      const { data: savedData, error } = await supabase
        .from('registros')
        .upsert(data, { onConflict: 'id_offline' })
        .select()
        .maybeSingle();

      console.log('🔵 SupabaseRegistroRepository.saveEntrada - Respuesta:', { savedData, error });

      if (error) {
        // No lanzar error por problemas de RLS o permisos - loguear y continuar
        if (error.code === '42501' || error.message.includes('policy')) {
          console.warn('⚠️ Error de política RLS (continuando):', error.message);
          return ResultFactory.ok(registro);
        }

        // Folio duplicado con otro id_offline (dato realmente distinto, no
        // un reintento del mismo registro) — conflicto genuino a reportar.
        if (error.code === '23505') {
          console.error(`❌ CONFLICTO DE FOLIO: folio=${registro.folio} ya existe en Supabase asignado a otro registro`);
          return ResultFactory.fail(new Error(`Conflicto de folio: ${registro.folio} ya está asignado a otro registro en Supabase`));
        }

        return ResultFactory.fail(new Error(`Error al guardar en Supabase: ${error.message}`));
      }

      if (!savedData) {
        // El trigger de absorción de folio duplicado descartó el upsert
        // (folio ya existe con otro id_offline). Tratar como conflicto,
        // no como éxito silencioso — evita marcar sincronizado un registro
        // cuyos datos nunca llegaron a Supabase.
        return ResultFactory.fail(new Error(`Registro descartado por Supabase (folio ${registro.folio} probablemente ya existe)`));
      }

      // El folio fue generado por Supabase, mapeamos el resultado
      const mappedResult = await this.mapRowToRegistro(savedData);

      if (!mappedResult.success || !mappedResult.value) {
        return ResultFactory.fail(new Error('Error al mapear registro guardado'));
      }

      console.log('✅ Registro guardado en Supabase con folio:', mappedResult.value.folio);

      return ResultFactory.ok(mappedResult.value);
    } catch (error) {
      return ResultFactory.fromError(error);
    }
  }

  /**
   * Actualiza un registro con peso de salida en Supabase
   */
  async updateWithSalida(
    id: string,
    pesoSalida: number,
    fechaSalida: Date,
    observaciones?: string
  ): Promise<Result<Registro>> {
    try {
      // .maybeSingle(): si el `id` todavía no existe en Supabase (registro
      // nunca insertado, ej. offline prolongado), el UPDATE afecta 0 filas.
      // Con .single() eso disparaba un 406 fantasma en vez de un resultado
      // manejable; con .maybeSingle() data queda null y el caller
      // (SyncRegistrosUseCase) hace fallback a saveEntrada (upsert por
      // id_offline), que sí puede crear el registro completo.
      const { data, error } = await supabase
        .from('registros')
        .update({
          peso_salida: pesoSalida,
          fecha_salida: fechaSalida.toISOString(),
          tipo_pesaje: 'completo',
          observaciones: observaciones || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', id)
        .select()
        .maybeSingle();

      if (error) {
        // No lanzar error por problemas de RLS o permisos - loguear y continuar
        if (error.code === '42501' || error.message.includes('policy')) {
          console.warn('⚠️ Error de política RLS al actualizar (continuando):', error.message);
          // Retornar un error suave que no interrumpa el flujo
          return ResultFactory.fail(new Error('Pendiente de sincronización'));
        }
        return ResultFactory.fail(new Error(`Error al actualizar en Supabase: ${error.message}`));
      }

      if (!data) {
        return ResultFactory.fail(new Error(`Registro ${id} no existe en Supabase aún`));
      }

      const mappedResult = await this.mapRowToRegistro(data);
      
      if (!mappedResult.success || !mappedResult.value) {
        return ResultFactory.fail(new Error('Error al mapear registro actualizado'));
      }

      return ResultFactory.ok(mappedResult.value);
    } catch (error) {
      return ResultFactory.fromError(error);
    }
  }

  /**
   * Busca un registro por ID
   */
  async findById(id: string): Promise<Result<Registro | null>> {
    try {
      const { data, error } = await supabase
        .from('registros')
        .select('id,id_offline,folio,clave_ruta,ruta,placa_vehiculo,numero_economico,clave_operador,operador,clave_empresa,clave_concepto,concepto_id,peso_entrada,peso_salida,fecha_entrada,fecha_salida,tipo_pesaje,observaciones,sincronizado,fecha_registro,created_at,updated_at,registrado_por')
        .eq('id', id)
        .maybeSingle();

      if (error) {
        if (error.code === 'PGRST116') {
          // No encontrado
          return ResultFactory.ok(null);
        }
        // Error de RLS o 406 - retornar null en lugar de fallar
        if (error.code === '42501' || error.code === 'PGRST301' || error.message.includes('policy') || error.message.includes('406')) {
          console.warn('⚠️ Error de acceso al buscar (retornando null):', error.message);
          return ResultFactory.ok(null);
        }
        console.warn('⚠️ Error desconocido al buscar registro:', error);
        return ResultFactory.ok(null); // Retornar null en lugar de fallar
      }

      if (!data) {
        return ResultFactory.ok(null);
      }

      return this.mapRowToRegistro(data);
    } catch (error) {
      console.warn('⚠️ Excepción al buscar registro:', error);
      return ResultFactory.ok(null);
    }
  }

  /**
   * Busca un registro por folio
   */
  async findByFolio(folio: string): Promise<Result<Registro | null>> {
    try {
      const { data, error } = await supabase
        .from('registros')
        .select('id,id_offline,folio,clave_ruta,ruta,placa_vehiculo,numero_economico,clave_operador,operador,clave_empresa,clave_concepto,concepto_id,peso_entrada,peso_salida,fecha_entrada,fecha_salida,tipo_pesaje,observaciones,sincronizado,fecha_registro,created_at,updated_at,registrado_por')
        .eq('folio', folio)
        .single();

      if (error) {
        if (error.code === 'PGRST116') {
          return ResultFactory.ok(null);
        }
        return ResultFactory.fail(new Error(`Error al buscar registro: ${error.message}`));
      }

      return this.mapRowToRegistro(data);
    } catch (error) {
      return ResultFactory.fromError(error);
    }
  }

  /**
   * Busca registros pendientes por placa
   */
  async findPendingByPlaca(placa: string): Promise<Result<Registro[]>> {
    try {
      const { data, error } = await supabase
        .from('registros')
        .select('id,id_offline,folio,clave_ruta,ruta,placa_vehiculo,numero_economico,clave_operador,operador,clave_empresa,clave_concepto,concepto_id,peso_entrada,peso_salida,fecha_entrada,fecha_salida,tipo_pesaje,observaciones,sincronizado,fecha_registro,created_at,updated_at,registrado_por')
        .eq('placa_vehiculo', placa.toUpperCase())
        .eq('tipo_pesaje', 'entrada')
        .is('peso_salida', null)
        .order('fecha_entrada', { ascending: false});

      if (error) {
        return ResultFactory.fail(new Error(`Error al buscar registros: ${error.message}`));
      }

      const registros: Registro[] = [];

      for (const row of data || []) {
        const registroResult = await this.mapRowToRegistro(row);
        if (registroResult.success && registroResult.value) {
          registros.push(registroResult.value);
        }
      }

      return ResultFactory.ok(registros);
    } catch (error) {
      return ResultFactory.fromError(error);
    }
  }

  /**
   * Obtiene registros pendientes (sin salida) de las últimas 48 horas
   * Optimizado para sincronización inicial - solo trae registros recientes
   */
  async findAllPending(): Promise<Result<Registro[]>> {
    try {
      // Solo traer registros de las últimas 48 horas (2 días)
      const twoDaysAgo = new Date();
      twoDaysAgo.setDate(twoDaysAgo.getDate() - 2);

      const { data, error } = await supabase
        .from('registros')
        .select('*')
        .eq('tipo_pesaje', 'entrada')
        .is('peso_salida', null)
        .gte('fecha_entrada', twoDaysAgo.toISOString()) // Solo últimas 48 horas
        .order('fecha_entrada', { ascending: false })
        .limit(100); // Límite de seguridad: máximo 100 registros pendientes

      if (error) {
        return ResultFactory.fail(new Error(`Error al buscar registros: ${error.message}`));
      }

      const registros: Registro[] = [];

      for (const row of data || []) {
        const registroResult = await this.mapRowToRegistro(row);
        if (registroResult.success && registroResult.value) {
          registros.push(registroResult.value);
        }
      }

      console.log(`📥 Descargados ${registros.length} registros pendientes de las últimas 48 horas`);

      return ResultFactory.ok(registros);
    } catch (error) {
      return ResultFactory.fromError(error);
    }
  }

  /**
   * Obtiene todos los registros
   */
  async findAll(): Promise<Result<Registro[]>> {
    try {
      const { data, error } = await supabase
        .from('registros')
        .select('*')
        .order('fecha_registro', { ascending: false });

      if (error) {
        return ResultFactory.fail(new Error(`Error al buscar registros: ${error.message}`));
      }

      const registros: Registro[] = [];

      for (const row of data || []) {
        const registroResult = await this.mapRowToRegistro(row);
        if (registroResult.success && registroResult.value) {
          registros.push(registroResult.value);
        }
      }

      return ResultFactory.ok(registros);
    } catch (error) {
      return ResultFactory.fromError(error);
    }
  }

  /**
   * No usado para Supabase - todos los registros están sincronizados
   */
  async findUnsynchronized(): Promise<Result<Registro[]>> {
    return ResultFactory.ok([]);
  }

  /**
   * No aplica para Supabase
   */
  async markAsSynced(_id: string): Promise<Result<void>> {
    return ResultFactory.ok(undefined);
  }

  /**
   * No aplica para Supabase - el contador de intentos vive en SQLite
   */
  async markSyncFailed(_id: string, _error: string): Promise<Result<void>> {
    return ResultFactory.ok(undefined);
  }

  /**
   * Busca registros por rango de fechas
   */
  async findByDateRange(startDate: Date, endDate: Date): Promise<Result<Registro[]>> {
    try {
      const { data, error } = await supabase
        .from('registros')
        .select('*')
        .gte('fecha_registro', startDate.toISOString())
        .lte('fecha_registro', endDate.toISOString())
        .order('fecha_registro', { ascending: false });

      if (error) {
        return ResultFactory.fail(new Error(`Error al buscar registros: ${error.message}`));
      }

      const registros: Registro[] = [];

      for (const row of data || []) {
        const registroResult = await this.mapRowToRegistro(row);
        if (registroResult.success && registroResult.value) {
          registros.push(registroResult.value);
        }
      }

      return ResultFactory.ok(registros);
    } catch (error) {
      return ResultFactory.fromError(error);
    }
  }

  /**
   * Busca registros por empresa
   */
  async findByEmpresa(claveEmpresa: number, limit = 100): Promise<Result<Registro[]>> {
    try {
      const { data, error } = await supabase
        .from('registros')
        .select('*')
        .eq('clave_empresa', claveEmpresa)
        .order('fecha_registro', { ascending: false })
        .limit(limit);

      if (error) {
        return ResultFactory.fail(new Error(`Error al buscar registros: ${error.message}`));
      }

      const registros: Registro[] = [];

      for (const row of data || []) {
        const registroResult = await this.mapRowToRegistro(row);
        if (registroResult.success && registroResult.value) {
          registros.push(registroResult.value);
        }
      }

      return ResultFactory.ok(registros);
    } catch (error) {
      return ResultFactory.fromError(error);
    }
  }

  /**
   * Elimina un registro
   */
  async delete(id: string): Promise<Result<void>> {
    try {
      const { error } = await supabase.from('registros').delete().eq('id', id);

      if (error) {
        return ResultFactory.fail(new Error(`Error al eliminar registro: ${error.message}`));
      }

      return ResultFactory.ok(undefined);
    } catch (error) {
      return ResultFactory.fromError(error);
    }
  }

  /**
   * Mapea una fila de Supabase a una entidad Registro
   */
  private async mapRowToRegistro(row: any): Promise<Result<Registro | null>> {
    try {
      const props: RegistroProps = {
        id: row.id,
        idOffline: row.id_offline || row.id,
        folio: row.folio || undefined,
        claveRuta: row.clave_ruta,
        ruta: row.ruta,
        placaVehiculo: row.placa_vehiculo,
        numeroEconomico: row.numero_economico,
        claveOperador: row.clave_operador,
        operador: row.operador,
        claveEmpresa: row.clave_empresa,
        claveConcepto: row.clave_concepto,
        conceptoId: row.concepto_id || undefined,
        pesoEntrada: row.peso_entrada ? parseFloat(row.peso_entrada) : undefined,
        pesoSalida: row.peso_salida ? parseFloat(row.peso_salida) : undefined,
        fechaEntrada: row.fecha_entrada ? new Date(row.fecha_entrada) : undefined,
        fechaSalida: row.fecha_salida ? new Date(row.fecha_salida) : undefined,
        tipoPesaje: row.tipo_pesaje,
        observaciones: row.observaciones || undefined,
        sincronizado: row.sincronizado || true,
        fechaRegistro: row.fecha_registro ? new Date(row.fecha_registro) : undefined,
        createdAt: row.created_at ? new Date(row.created_at) : undefined,
        updatedAt: row.updated_at ? new Date(row.updated_at) : undefined,
        registradoPor: row.registrado_por || undefined,
      };

      return Registro.create(props);
    } catch (error) {
      return ResultFactory.fromError(error);
    }
  }
}
