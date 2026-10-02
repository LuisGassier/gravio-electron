import type { Result } from '../../shared/Result';
import { ResultFactory } from '../../shared/Result';
import type { IRegistroRepository } from '../../repositories/IRegistroRepository';
import type { Registro } from '../../entities/Registro';

export interface SyncRegistrosOutput {
  synced: number;
  failed: number;
  errors: Array<{ registroId: string; error: string }>;
}

/**
 * Use Case: Sincronizar registros locales con Supabase
 *
 * Responsabilidades:
 * 1. Obtener todos los registros no sincronizados de SQLite
 * 2. Enviarlos a Supabase con el folio ya asignado (offline-first — SQLite es fuente de verdad)
 * 3. Marcar como sincronizados los exitosos
 * 4. Reportar errores sin bloquear otros registros
 */
export class SyncRegistrosUseCase {
  private readonly localRepository: IRegistroRepository;
  private readonly remoteRepository: IRegistroRepository;

  constructor(
    localRepository: IRegistroRepository,
    remoteRepository: IRegistroRepository
  ) {
    this.localRepository = localRepository;
    this.remoteRepository = remoteRepository;
  }

  /**
   * Caso típico de reintento infinito: el registro local tiene un `id` que no existe en
   * Supabase (UPDATE por id → 0 filas) y el upsert por id_offline es descartado porque el
   * folio YA existe allí bajo otro id. Reconciliamos por folio: si es el mismo pesaje
   * (mismo peso de entrada) completamos la salida en la fila remota y lo damos por sincronizado.
   * Devuelve false si no existe o si es un conflicto genuino (datos distintos).
   */
  private async reconcileByFolio(registro: Registro): Promise<boolean> {
    if (!registro.folio || registro.folio.startsWith('TEMP-')) return false;

    const found = await this.remoteRepository.findByFolio(registro.folio);
    if (!found.success || !found.value) return false;

    const remoto = found.value;
    if (remoto.pesoEntrada !== registro.pesoEntrada) return false;

    if (registro.isCompleto() && !remoto.pesoSalida && remoto.id) {
      const updated = await this.remoteRepository.updateWithSalida(
        remoto.id,
        registro.pesoSalida!,
        registro.fechaSalida!,
        registro.observaciones
      );
      if (!updated.success) return false;
    }

    console.log(`🔗 ${registro.folio} ya existe en Supabase (id remoto ${remoto.id}) — reconciliado por folio`);
    return true;
  }

  /**
   * Sincroniza un ÚNICO registro específico (optimizado para flujo de pesaje)
   * @param registroId ID del registro a sincronizar
   */
  async executeSingle(registroId: string): Promise<Result<{ folio?: string }>> {
    try {
      // 1. Obtener el registro local
      const registroResult = await this.localRepository.findById(registroId);

      if (!registroResult.success || !registroResult.value) {
        return ResultFactory.fail(new Error(`Registro ${registroId} no encontrado localmente`));
      }

      const registro = registroResult.value;

      // 2. Intentar insertar/actualizar en Supabase
      let remoteResult: Result<any>;
      
      if (registro.isCompleto()) {
        // 🔄 Tiene salida - intentar UPDATE primero
        console.log(`🔄 Intentando actualizar salida en Supabase para registro ${registroId}`);
        remoteResult = await this.remoteRepository.updateWithSalida(
          registroId,
          registro.pesoSalida!,
          registro.fechaSalida!,
          registro.observaciones
        );
        
        // Si el UPDATE falla (registro no existe en remoto), intentar INSERT
        if (!remoteResult.success) {
          console.log(`📥 UPDATE falló (${remoteResult.error?.message}), intentando INSERT`);
          remoteResult = await this.remoteRepository.saveEntrada(registro);
        }
      } else {
        // 📥 Solo entrada - intentar INSERT
        console.log(`📥 Creando entrada en Supabase para registro ${registroId}`);
        remoteResult = await this.remoteRepository.saveEntrada(registro);
      }

      if (!remoteResult.success) {
        if (await this.reconcileByFolio(registro)) {
          await this.localRepository.markAsSynced(registroId);
          return ResultFactory.ok({ folio: registro.folio });
        }
        await this.localRepository.markSyncFailed(registroId, remoteResult.error.message);
        return ResultFactory.fail(remoteResult.error);
      }

      const registroRemoto = remoteResult.value;

      // 3. Si tenía folio temporal, actualizar local con el folio definitivo de Supabase
      if (registro.folio?.startsWith('TEMP-') && registroRemoto.folio) {
        console.log(`📝 Reemplazando folio temporal ${registro.folio} → ${registroRemoto.folio}`);
        await this.localRepository.saveEntrada({ ...registroRemoto, sincronizado: false } as any);
      }

      // 4. Marcar como sincronizado
      await this.localRepository.markAsSynced(registroId);

      return ResultFactory.ok({ folio: registroRemoto.folio ?? registro.folio });
    } catch (error) {
      return ResultFactory.fromError(error);
    }
  }

  async execute(): Promise<Result<SyncRegistrosOutput>> {
    try {
      let synced = 0;
      let failed = 0;
      const errors: Array<{ registroId: string; error: string }> = [];

      // ⚡ OPTIMIZACIÓN: Solo subir registros no sincronizados
      // La descarga de registros pendientes se hace vía Realtime
      // Esto reduce dramáticamente el uso de ancho de banda

      console.log('🔄 Sincronizando registros no sincronizados...');

      // Subir registros no sincronizados de SQLite → Supabase
      const unsyncedResult = await this.localRepository.findUnsynchronized();

      if (!unsyncedResult.success) {
        return unsyncedResult as any;
      }

      const unsyncedRegistros = unsyncedResult.value;

      if (unsyncedRegistros.length > 0) {
        // Sincronizar cada registro
        for (const registro of unsyncedRegistros) {
          try {
            let remoteResult: Result<any>;

            if (registro.isCompleto()) {
              // Registro completo: intentar UPDATE con salida primero
              remoteResult = await this.remoteRepository.updateWithSalida(
                registro.id!,
                registro.pesoSalida!,
                registro.fechaSalida!,
                registro.observaciones
              );
              // Si no existe en remoto, crear entrada completa
              if (!remoteResult.success) {
                remoteResult = await this.remoteRepository.saveEntrada(registro);
              }
            } else {
              // Solo entrada
              remoteResult = await this.remoteRepository.saveEntrada(registro);
            }

            if (remoteResult.success) {
              const registroRemoto = remoteResult.value;
              // Si tenía folio temporal, actualizar el local con el folio definitivo de Supabase
              if (registro.folio?.startsWith('TEMP-') && registroRemoto.folio) {
                console.log(`📝 Reemplazando folio temporal ${registro.folio} → ${registroRemoto.folio}`);
                await this.localRepository.saveEntrada({ ...registroRemoto, sincronizado: false } as any);
              }
              await this.localRepository.markAsSynced(registro.id!);
              synced++;
            } else if (registro.id && await this.reconcileByFolio(registro)) {
              await this.localRepository.markAsSynced(registro.id);
              synced++;
            } else {
              failed++;
              errors.push({
                registroId: registro.id || 'unknown',
                error: remoteResult.error.message,
              });
              if (registro.id) {
                await this.localRepository.markSyncFailed(registro.id, remoteResult.error.message);
              }
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            failed++;
            errors.push({
              registroId: registro.id || 'unknown',
              error: message,
            });
            if (registro.id) {
              await this.localRepository.markSyncFailed(registro.id, message);
            }
          }
        }
      }

      return ResultFactory.ok({
        synced,
        failed,
        errors,
      });
    } catch (error) {
      return ResultFactory.fromError(error);
    }
  }
}
