import type {
  IdempotencyClaim,
  IdempotencyClaimResult,
  IdempotencyResultUpdate,
  IdempotencySafeResult,
  IdempotencyScope,
  IdempotencyStore,
} from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";
import { RecordVanishedError } from "../pg/index.js";

interface IdempotencyRow {
  readonly id: string;
  readonly request_hash: string;
  readonly result: IdempotencySafeResult | null;
  readonly expires_at: Date;
}

class IdempotencyRecordIncompleteError extends Error {
  readonly code = "IDEMPOTENCY_RECORD_INCOMPLETE";

  constructor(operation: string) {
    super(
      `the idempotency record for operation ${operation} is committed without a stored result, so ` +
        "it cannot be replayed safely",
    );
    this.name = "IdempotencyRecordIncompleteError";
  }
}

/** El centinela de alcance ausente: PostgreSQL trata los NULL como distintos en un `unique`. */
function scopeColumns(scope: IdempotencyScope): readonly [string, string, string] {
  return [scope.operation, scope.companyId ?? "", scope.actorId ?? ""];
}

/**
 * El almacen de claves de idempotencia sobre `idempotency_key` (S7, D43, A7).
 *
 * Corre por `PgDatabase`, asi que el reclamo, la operacion de negocio y el resultado guardado
 * comparten la conexion de la transaccion que abrio el caso de uso: si la operacion falla, el
 * rollback se lleva el reclamo y la clave sigue libre para el reintento (S7).
 *
 * **Concurrencia (peticiones simultaneas de la misma clave).** `claim` hace primero un `INSERT ...
 * ON CONFLICT DO NOTHING` sobre el unico del alcance. Si otra transaccion inserto la misma clave y
 * todavia no cerro, el indice especulativo de PostgreSQL deja este INSERT esperando el desenlace de
 * la primera: si la primera confirma, el INSERT no inserta y el `SELECT ... FOR UPDATE` posterior ve
 * la fila ya commiteada con su resultado y contesta `replayed` o `conflict`; si la primera revierte,
 * el INSERT gana y contesta `acquired`. No hay una lectura previa que pueda perder la carrera ni un
 * `23505` crudo que traducir. La fila vencida se vuelve a reclamar actualizandola bajo el mismo
 * `FOR UPDATE` de la transaccion del llamador.
 *
 * El resultado guardado solo admite referencias (ids y textos) y nunca un token ni un secreto: el
 * caso de uso arma el objeto seguro y el `check` de la tabla exige un objeto jsonb acotado.
 */
export class PgIdempotencyStore implements IdempotencyStore {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async claim(request: IdempotencyClaim): Promise<IdempotencyClaimResult> {
    const [operation, companyId, actorId] = scopeColumns(request.scope);
    const inserted = await this.#database.query(
      `insert into idempotency_key
         (operation, company_id, actor_id, key_hash, request_hash, result, created_at, expires_at)
       values ($1, $2, $3, $4, $5, null, $6, $7)
       on conflict (operation, company_id, actor_id, key_hash) do nothing`,
      [
        operation,
        companyId,
        actorId,
        request.keyHash,
        request.requestHash,
        request.now,
        request.expiresAt,
      ],
    );

    if ((inserted.rowCount ?? 0) === 1) {
      return { status: "acquired" };
    }

    const selected = await this.#database.query<IdempotencyRow>(
      `select id, request_hash, result, expires_at
         from idempotency_key
        where operation = $1 and company_id = $2 and actor_id = $3 and key_hash = $4
        for update`,
      [operation, companyId, actorId, request.keyHash],
    );
    const row = selected.rows[0];

    if (row === undefined) {
      throw new RecordVanishedError("idempotency_key", `${operation}/${request.keyHash}`);
    }

    if (row.expires_at.getTime() <= request.now.getTime()) {
      const reclaimed = await this.#database.query(
        `update idempotency_key
            set request_hash = $5, result = null, created_at = $6, expires_at = $7
          where operation = $1 and company_id = $2 and actor_id = $3 and key_hash = $4`,
        [
          operation,
          companyId,
          actorId,
          request.keyHash,
          request.requestHash,
          request.now,
          request.expiresAt,
        ],
      );

      if ((reclaimed.rowCount ?? 0) !== 1) {
        throw new RecordVanishedError("idempotency_key", `${operation}/${request.keyHash}`);
      }

      return { status: "acquired" };
    }

    if (row.request_hash !== request.requestHash) {
      return { status: "conflict" };
    }

    if (row.result === null) {
      throw new IdempotencyRecordIncompleteError(operation);
    }

    return { status: "replayed", result: row.result };
  }

  async storeResult(update: IdempotencyResultUpdate): Promise<void> {
    const [operation, companyId, actorId] = scopeColumns(update.scope);
    const changed = await this.#database.query(
      `update idempotency_key
          set result = $5::jsonb
        where operation = $1 and company_id = $2 and actor_id = $3 and key_hash = $4`,
      [operation, companyId, actorId, update.keyHash, JSON.stringify(update.result)],
    );

    if ((changed.rowCount ?? 0) !== 1) {
      throw new RecordVanishedError("idempotency_key", `${operation}/${update.keyHash}`);
    }
  }
}
