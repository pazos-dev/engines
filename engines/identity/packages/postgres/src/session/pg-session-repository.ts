import {
  CompanyId,
  resolveSessionPage,
  Session,
  SessionId,
  UserId,
  type SessionPageRequest,
  type SessionRepository,
} from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";

interface SessionRow {
  readonly id: string;
  readonly user_id: string;
  readonly company_id: string;
  readonly token_hash: string;
  readonly issued_at: Date;
  readonly expires_at: Date;
  readonly absolute_expires_at: Date;
  readonly revoked_at: Date | null;
  readonly closed_at: Date | null;
  readonly device_label: string | null;
}

const SESSION_COLUMNS =
  "id, user_id, company_id, token_hash, issued_at, expires_at, absolute_expires_at, revoked_at, closed_at, device_label";

/**
 * "Viva en `$2`" es el predicado de `Session.isActiveAt`, y nada mas: no revocada, no cerrada por
 * vencimiento, emitida (`issued_at <= $2`) y antes del primero de sus dos plazos. Se compara contra el instante que aporta el core y no
 * contra `now()` de la base, porque dos relojes distintos son dos respuestas distintas. `closed_at is
 * null` no cambia el resultado —una fila cerrada esta vencida y la fecha ya la descarta— pero deja escrito
 * que una sesion cerrada no esta viva por ninguna de las dos razones.
 */
const LIVE_SESSION = `revoked_at is null and closed_at is null and issued_at <= $2 and expires_at > $2 and absolute_expires_at > $2`;

/**
 * "Revocable en `$2`" es la vida sin el corte de emision: una sesion rotada por otro request o
 * emitida con un reloj adelantado sigue teniendo que poder revocarse. Los plazos siguen mandando:
 * una revocada, cerrada o vencida no se toca.
 */
const REVOCABLE_SESSION = `revoked_at is null and closed_at is null and expires_at > $2 and absolute_expires_at > $2`;

/**
 * El repositorio de sesiones contra la tabla `session` (S2, S7, D33, D39).
 *
 * **S22/A16 vive en la politica y en la base.** El indice parcial `session_live_idx` sobre `(user_id)
 * where revoked_at is null and closed_at is null` ya no es unico: varias sesiones vivas del mismo usuario
 * conviven. El tope lo aplica el login bajo el lock del usuario, con `countLiveByUser` y las revocaciones
 * estrechas; la base respalda el acceso del conteo y admite las filas concurrentes.
 *
 * Los dos finales de una sesion estan separados en la fila (L33): `revoked_at` es que alguien la revoco
 * —lo escribe `revoke` con el `revokedAt` que decidio el agregado— y `closed_at` es que vencio y el barrido
 * la cerro. La restriccion `session_ending_ck` impide las dos a la vez, y el indice parcial mira las dos:
 * una sesion no esta viva por ninguna de las dos razones.
 *
 * `findByTokenHash` resuelve la igualdad con `session(token_hash)`; el token crudo nunca llega aca, llega
 * su hash (D39). Las escrituras de una fila guardada son las estrechas del puerto (`revoke`, `rotate`,
 * `moveCompany`), cada una con su guarda de vida y de token esperado; este repositorio no expone una
 * reescritura completa que pudiera restaurar una sesion revocada (S3).
 *
 * `closeExpiredByUser` es el barrido de L32, en **una** sentencia: cierra las filas del usuario que
 * vencieron sin ser revocadas y escribe como `closed_at` el instante en que de verdad terminaron —el
 * primero de sus dos plazos— y nunca `now()`, porque anotar `now` diria que la sesion murio mas tarde de lo
 * que murio. No es una revocacion y no toca `Session.revoke`: nadie decidio terminar esas sesiones. No
 * toca las que ya tienen `revoked_at` ni las que ya tienen `closed_at`, asi que es idempotente. Devuelve
 * cuantas filas cerro, que es cero cuando no habia nada que cerrar.
 */
export class PgSessionRepository implements SessionRepository {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async findByTokenHash(tokenHash: string): Promise<Session | null> {
    const { rows } = await this.#database.query<SessionRow>(
      `select ${SESSION_COLUMNS} from session where token_hash = $1`,
      [tokenHash],
    );

    const [row] = rows;

    return row === undefined ? null : toSession(row);
  }

  async findActiveByUser(userId: UserId, now: Date): Promise<Session | null> {
    const { rows } = await this.#database.query<SessionRow>(
      `select ${SESSION_COLUMNS} from session
       where user_id = $1 and ${LIVE_SESSION}
       order by issued_at desc
       limit 1`,
      [userId.value, now],
    );

    const [row] = rows;

    return row === undefined ? null : toSession(row);
  }

  async listActiveByUser(
    userId: UserId,
    now: Date,
    page?: SessionPageRequest,
  ): Promise<readonly Session[]> {
    if (page === undefined) {
      const { rows } = await this.#database.query<SessionRow>(
        `select ${SESSION_COLUMNS} from session
         where user_id = $1 and ${LIVE_SESSION}
         order by issued_at desc, id desc`,
        [userId.value, now],
      );

      return rows.map(toSession);
    }

    const resolved = resolveSessionPage(page);
    const { rows } = await this.#database.query<SessionRow>(
      `select ${SESSION_COLUMNS} from session
       where user_id = $1 and ${LIVE_SESSION}
       order by issued_at desc, id desc
       limit $3 offset $4`,
      [userId.value, now, resolved.limit, resolved.offset],
    );

    return rows.map(toSession);
  }

  async listRevocableByUser(userId: UserId, now: Date): Promise<readonly Session[]> {
    const { rows } = await this.#database.query<SessionRow>(
      `select ${SESSION_COLUMNS} from session
       where user_id = $1 and ${REVOCABLE_SESSION}
       order by issued_at desc, id desc`,
      [userId.value, now],
    );

    return rows.map(toSession);
  }

  async countLiveByUser(userId: UserId, now: Date): Promise<number> {
    const { rows } = await this.#database.query<{ count: number }>(
      `select count(*)::int as count from session
       where user_id = $1 and ${LIVE_SESSION}`,
      [userId.value, now],
    );

    return rows[0]?.count ?? 0;
  }

  /**
   * El barrido de L32/L33. Solo toca filas sin revocar y sin cerrar, ya muertas por tiempo, y el instante
   * que escribe es el plazo —`least(expires_at, absolute_expires_at)`, el mismo `Session.deadline`—, nunca
   * el de la llamada. Es idempotente: lo que ya tiene `revoked_at` o `closed_at` no se vuelve a tocar.
   */
  async closeExpiredByUser(userId: UserId, now: Date): Promise<number> {
    const { rowCount } = await this.#database.query(
      `update session
          set closed_at = least(expires_at, absolute_expires_at)
        where user_id = $1
          and revoked_at is null
          and closed_at is null
          and least(expires_at, absolute_expires_at) <= $2`,
      [userId.value, now],
    );

    return rowCount ?? 0;
  }

  async revoke(sessionId: SessionId, now: Date): Promise<boolean> {
    const { rowCount } = await this.#database.query(
      `update session
          set revoked_at = $2
        where id = $1
          and revoked_at is null
          and closed_at is null
          and expires_at > $2
          and absolute_expires_at > $2`,
      [sessionId.value, now],
    );

    return (rowCount ?? 0) === 1;
  }

  async revokeByCompanyAndUser(
    companyId: CompanyId,
    userId: UserId,
    now: Date,
  ): Promise<readonly Session[]> {
    const { rows } = await this.#database.query<SessionRow>(
      `update session
          set revoked_at = $3
        where company_id = $1
          and user_id = $2
          and revoked_at is null
          and closed_at is null
          and expires_at > $3
          and absolute_expires_at > $3
        returning ${SESSION_COLUMNS}`,
      [companyId.value, userId.value, now],
    );

    return rows.map(toSession);
  }

  async revokeByCompany(companyId: CompanyId, now: Date): Promise<readonly Session[]> {
    const { rows } = await this.#database.query<SessionRow>(
      `update session
          set revoked_at = $2
        where company_id = $1
          and revoked_at is null
          and closed_at is null
          and expires_at > $2
          and absolute_expires_at > $2
        returning ${SESSION_COLUMNS}`,
      [companyId.value, now],
    );

    return rows.map(toSession);
  }

  async moveCompany(
    sessionId: SessionId,
    previousTokenHash: string,
    companyId: CompanyId,
    now: Date,
  ): Promise<boolean> {
    const { rowCount } = await this.#database.query(
      `update session
          set company_id = $3
        where id = $1
          and token_hash = $2
          and revoked_at is null
          and closed_at is null
          and issued_at <= $4
          and expires_at > $4
          and absolute_expires_at > $4`,
      [sessionId.value, previousTokenHash, companyId.value, now],
    );

    return (rowCount ?? 0) === 1;
  }

  async rotate(previousTokenHash: string, rotated: Session): Promise<boolean> {
    const { rowCount } = await this.#database.query(
      `update session
          set token_hash = $4,
              issued_at = $5,
              expires_at = $6
        where id = $1
          and token_hash = $2
          and revoked_at is null
          and closed_at is null
          and expires_at > $3
          and absolute_expires_at > $3`,
      [
        rotated.id.value,
        previousTokenHash,
        rotated.issuedAt,
        rotated.tokenHash,
        rotated.issuedAt,
        rotated.expiresAt,
      ],
    );

    return (rowCount ?? 0) === 1;
  }

  async insert(session: Session): Promise<void> {
    await this.#database.query(
      `insert into session
         (id, user_id, company_id, token_hash, issued_at, expires_at, absolute_expires_at,
          revoked_at, device_label)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        session.id.value,
        session.userId.value,
        session.companyId.value,
        session.tokenHash,
        session.issuedAt,
        session.expiresAt,
        session.absoluteExpiresAt,
        session.revokedAt ?? null,
        session.deviceLabel ?? null,
      ],
    );
  }
}

/**
 * La fila al agregado. `closed_at` **no** se mapea a proposito: el `Session` del core no tiene ese estado
 * (L33). Cerrar es un acto de persistencia, y una sesion cerrada llega al dominio como lo que es, una
 * sesion vencida que nadie revoco.
 */
function toSession(row: SessionRow): Session {
  const revokedAt = row.revoked_at;

  return new Session({
    id: new SessionId(row.id),
    userId: new UserId(row.user_id),
    companyId: new CompanyId(row.company_id),
    tokenHash: row.token_hash,
    issuedAt: row.issued_at,
    expiresAt: row.expires_at,
    absoluteExpiresAt: row.absolute_expires_at,
    ...(revokedAt === null ? {} : { revokedAt }),
    ...(row.device_label === null ? {} : { deviceLabel: row.device_label }),
  });
}
