import {
  Credential,
  UserId,
  type CredentialAlgorithm,
  type CredentialRepository,
} from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";

interface CredentialRow {
  readonly user_id: string;
  readonly password_hash: string;
  readonly algorithm: CredentialAlgorithm;
  readonly updated_at: Date;
}

const CREDENTIAL_COLUMNS = "user_id, password_hash, algorithm, updated_at";

/**
 * El repositorio de credenciales contra la tabla `credential` (S8, S21, D34, D38).
 *
 * Una sola credencial por usuario: `user_id` es la clave primaria, asi que `save` es un upsert sobre esa
 * fila y no un alta con id propio. Lo que guarda es el string que devolvio el hasher junto con su
 * `algorithm`; no hashea, no compara, no interpreta los parametros y no decide si hay que rehashear.
 *
 * Las columnas de D34 —`failed_attempts`, `locked_until`— **no se escriben desde aca**: el core todavia
 * no las pide por ningun puerto, y el adaptador no inventa contadores que nadie lee. El upsert no las
 * toca ni siquiera para ponerlas en cero, porque reiniciar un contador de fuerza bruta en un cambio de
 * contrasena seria una decision de seguridad que ningun caso de uso tomo.
 */
export class PgCredentialRepository implements CredentialRepository {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async findByUserId(userId: UserId): Promise<Credential | null> {
    const { rows } = await this.#database.query<CredentialRow>(
      `select ${CREDENTIAL_COLUMNS} from credential where user_id = $1`,
      [userId.value],
    );

    const [row] = rows;

    if (row === undefined) {
      return null;
    }

    return new Credential({
      userId: new UserId(row.user_id),
      passwordHash: row.password_hash,
      algorithm: row.algorithm,
      updatedAt: row.updated_at,
    });
  }

  async save(credential: Credential): Promise<void> {
    await this.#database.query(
      `insert into credential (user_id, password_hash, algorithm, updated_at)
       values ($1, $2, $3, $4)
       on conflict (user_id) do update
         set password_hash = excluded.password_hash,
             algorithm = excluded.algorithm,
             updated_at = excluded.updated_at`,
      [
        credential.userId.value,
        credential.passwordHash,
        credential.algorithm,
        credential.updatedAt,
      ],
    );
  }
}
