import {
  Credential,
  LOCKOUT_MAX_BACKOFF_EXPONENT,
  UserId,
  type CredentialAlgorithm,
  type CredentialRepository,
  type LockoutPolicy,
  type LockoutState,
} from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";
import { RecordVanishedError } from "../pg/index.js";

interface CredentialRow {
  readonly user_id: string;
  readonly password_hash: string;
  readonly algorithm: CredentialAlgorithm;
  readonly updated_at: Date;
  readonly failed_attempts: number;
  readonly locked_until: Date | null;
}

interface LockoutRow {
  readonly failed_attempts: number;
  readonly locked_until: Date | null;
}

const CREDENTIAL_COLUMNS =
  "user_id, password_hash, algorithm, updated_at, failed_attempts, locked_until";

/**
 * El intento fallido de D34, en **una** sentencia (S4, A5).
 *
 * Es un `update ... returning` y no un leer-modificar-escribir a proposito: dos instancias del backend
 * sumando a la vez se serializan en el bloqueo de la fila, y ninguna pierde el incremento de la otra.
 * La formula es la de `LockoutRules` —`min(baseDelayMs * 2^(attempts - maxFailedAttempts),
 * maxDelayMs)`— escrita en SQL para que el valor lo calcule la base sobre el contador de la fila, no una
 * copia que el llamador leyo antes.
 *
 * Los tres casos del `case` son la regla completa:
 *
 * 1. Un bloqueo vigente (`locked_until > now`) se conserva: martillar la cuenta cuenta intentos pero no
 *    extiende el bloqueo, o unos pocos intentos maliciosos la dejarian fuera de servicio para siempre
 *    (S4).
 * 2. Alcanzado el umbral, `locked_until` se fija con el retraso que corresponde al contador nuevo,
 *    recortado por `maxDelayMs`. El exponente esta acotado por la misma constante que el dominio, asi que
 *    una fila con un contador absurdo no pide `power(2, 100000)`.
 * 3. Por debajo del umbral no hay bloqueo: `locked_until` queda en `null`, y un bloqueo vencido se
 *    limpia de paso.
 *
 * `now` y los tres numeros de la politica vienen del core: el adaptador no lee el reloj ni decide la
 * formula.
 */
const RECORD_FAILED_ATTEMPT_SQL = `
  update credential
     set failed_attempts = failed_attempts + 1,
         locked_until = case
           when locked_until is not null and locked_until > $2::timestamptz then locked_until
           when failed_attempts + 1 >= $3::integer then
             $2::timestamptz
               + interval '1 millisecond'
                 * (least(
                      $4::numeric
                        * power(
                            2::numeric,
                            least(
                              greatest(failed_attempts + 1 - $3::integer, 0),
                              ${LOCKOUT_MAX_BACKOFF_EXPONENT}
                            )
                          ),
                      $5::numeric
                    ))::double precision
           else null
         end
   where user_id = $1
   returning failed_attempts, locked_until`;

/**
 * El repositorio de credenciales contra la tabla `credential` (S8, S21, D34, D38).
 *
 * Una sola credencial por usuario: `user_id` es la clave primaria, asi que `save` es un upsert sobre esa
 * fila y no un alta con id propio. Lo que guarda es el string que devolvio el hasher junto con su
 * `algorithm`; no hashea, no compara, no interpreta los parametros y no decide si hay que rehashear.
 *
 * Las columnas de D34 —`failed_attempts`, `locked_until`— se leen con la credencial y se escriben solo
 * por `recordFailedAttempt` y `resetLockout`. El upsert de `save` **no las toca**: rehashear (D38) o
 * cambiar la contrasena no reinician el contador de fuerza bruta, porque ese reinicio es una decision del
 * caso de uso y no un efecto de guardar un hash. Por eso mismo tambien se leen: el caso de uso necesita
 * ver el bloqueo antes de pagar el KDF y no puede pedir dos lecturas para decidir una vez.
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
      failedAttempts: row.failed_attempts,
      ...(row.locked_until === null ? {} : { lockedUntil: row.locked_until }),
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

  async recordFailedAttempt(
    userId: UserId,
    now: Date,
    policy: LockoutPolicy,
  ): Promise<LockoutState> {
    const { rows } = await this.#database.query<LockoutRow>(RECORD_FAILED_ATTEMPT_SQL, [
      userId.value,
      now,
      policy.maxFailedAttempts,
      policy.baseDelayMs,
      policy.maxDelayMs,
    ]);

    const [row] = rows;

    // Sin fila no hay contador que mover: crear una credencial desde un intento fallido dejaria un
    // hash inventado y un bloqueo que no protege nada.
    if (row === undefined) {
      throw new RecordVanishedError("credential", userId.value);
    }

    return row.locked_until === null
      ? { failedAttempts: row.failed_attempts }
      : { failedAttempts: row.failed_attempts, lockedUntil: row.locked_until };
  }

  async resetLockout(userId: UserId): Promise<void> {
    // Las dos columnas de D34 son un solo estado: se limpian juntas o ninguna. Reiniciar una fila que
    // ya esta en cero no toca nada y no es un error.
    await this.#database.query(
      "update credential set failed_attempts = 0, locked_until = null where user_id = $1",
      [userId.value],
    );
  }
}
