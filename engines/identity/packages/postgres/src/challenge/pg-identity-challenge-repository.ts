import {
  IdentityChallenge,
  UserId,
  type ChallengePurpose,
  type IdentityChallengeRecord,
  type IdentityChallengeRepository,
} from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";
import { ConsumptionNotDecidedError, RecordVanishedError } from "../pg/index.js";

interface ChallengeRow {
  readonly user_id: string;
  readonly token_hash: string;
  readonly purpose: ChallengePurpose;
  readonly expires_at: Date;
  readonly consumed_at: Date | null;
}

const CHALLENGE_COLUMNS = "user_id, token_hash, purpose, expires_at, consumed_at";

/**
 * El repositorio de desafios de identidad contra `identity_challenge` (D31, D32).
 *
 * La clave primaria de la tabla es `(token_hash, purpose)` y no un id, porque el agregado no tiene id:
 * el desafio es el token, su proposito y su estado, y para quien se emitio es una relacion de la fila.
 * Esa clave es ademas el indice de la unica lectura del puerto, y por eso `findByTokenHash` filtra por
 * hash **y** proposito: un token de recuperacion presentado como verificacion no encuentra nada.
 *
 * `markConsumed` no decide nada: escribe el `consumedAt` que el agregado ya decidio y falla si no toco la
 * fila. Un registro sin `consumedAt` es un error de quien llama —marcar consumido un desafio que no lo
 * esta seria inventar un hecho— y el adaptador no lo completa con la hora de la base.
 *
 * `deleteByUserAndPurpose` borra todos los desafios del usuario para ese proposito, consumidos o no: es la
 * regla que impide acumular enlaces de recuperacion vivos, y el indice por usuario y proposito es el de
 * esa escritura.
 */
export class PgIdentityChallengeRepository implements IdentityChallengeRepository {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async findByTokenHash(
    tokenHash: string,
    purpose: ChallengePurpose,
  ): Promise<IdentityChallengeRecord | null> {
    const { rows } = await this.#database.query<ChallengeRow>(
      `select ${CHALLENGE_COLUMNS} from identity_challenge
       where token_hash = $1 and purpose = $2`,
      [tokenHash, purpose],
    );

    const [row] = rows;

    return row === undefined ? null : toRecord(row);
  }

  async consumeOnce(
    tokenHash: string,
    purpose: ChallengePurpose,
    now: Date,
  ): Promise<IdentityChallengeRecord | null> {
    const { rows } = await this.#database.query<ChallengeRow>(
      `update identity_challenge
          set consumed_at = $3
        where token_hash = $1
          and purpose = $2
          and consumed_at is null
          and expires_at > $3
        returning ${CHALLENGE_COLUMNS}`,
      [tokenHash, purpose, now],
    );

    const [row] = rows;

    return row === undefined ? null : toRecord(row);
  }

  async insert(record: IdentityChallengeRecord): Promise<void> {
    await this.#database.query(
      `insert into identity_challenge (user_id, token_hash, purpose, expires_at, consumed_at)
       values ($1, $2, $3, $4, $5)`,
      [
        record.userId.value,
        record.challenge.tokenHash,
        record.challenge.purpose,
        record.challenge.expiresAt,
        record.challenge.consumedAt ?? null,
      ],
    );
  }

  async markConsumed(record: IdentityChallengeRecord): Promise<void> {
    const consumedAt = record.challenge.consumedAt;

    if (consumedAt === undefined) {
      throw new ConsumptionNotDecidedError(record.challenge.tokenHash);
    }

    const { rowCount } = await this.#database.query(
      `update identity_challenge set consumed_at = $3 where token_hash = $1 and purpose = $2`,
      [record.challenge.tokenHash, record.challenge.purpose, consumedAt],
    );

    if ((rowCount ?? 0) !== 1) {
      throw new RecordVanishedError(
        "identity_challenge",
        `${record.challenge.tokenHash}/${record.challenge.purpose}`,
      );
    }
  }

  async deleteByUserAndPurpose(userId: UserId, purpose: ChallengePurpose): Promise<void> {
    await this.#database.query(
      "delete from identity_challenge where user_id = $1 and purpose = $2",
      [userId.value, purpose],
    );
  }
}

function toRecord(row: ChallengeRow): IdentityChallengeRecord {
  const consumedAt = row.consumed_at;

  return {
    userId: new UserId(row.user_id),
    challenge: new IdentityChallenge({
      tokenHash: row.token_hash,
      purpose: row.purpose,
      expiresAt: row.expires_at,
      ...(consumedAt === null ? {} : { consumedAt }),
    }),
  };
}
