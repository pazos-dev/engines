import {
  CompanyId,
  Email,
  Invitation,
  InvitationId,
  RoleId,
  type InvitationRepository,
  type InvitationStatus,
  type PendingInvitationReader,
} from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";
import { RecordVanishedError } from "../pg/index.js";

interface InvitationRow {
  readonly id: string;
  readonly company_id: string;
  readonly email: string;
  readonly token_hash: string;
  readonly status: InvitationStatus;
  readonly role_ids: readonly string[];
  readonly expires_at: Date;
}

const INVITATION_COLUMNS = "id, company_id, email, token_hash, status, role_ids, expires_at";

/**
 * El repositorio de invitaciones contra la tabla `invitation` (S5, S15, D19, D30, D40).
 *
 * `findByTokenHash` devuelve la fila **tal como esta** —pendiente, aceptada, revocada o vencida— porque
 * quien decide si todavia sirve es el agregado: filtrar por `pending` convertiria un vencimiento en "no
 * existe" y el invitado recibiria un mensaje falso. El token crudo no llega nunca aca, llega su hash.
 *
 * `findById` pide la compania porque los ids no son globales (D35, L15). `update` reemplaza una fila ya
 * guardada con el mismo id —aceptar y revocar devuelven una invitacion nueva— y falla si no toco ninguna.
 *
 * Dos columnas del esquema quedan **sin escribir** a proposito, y es un hueco del puerto, no del
 * adaptador: `accepted_at`/`revoked_at` no existen en el agregado, que solo lleva su estado, y
 * `invited_by_user_id` no lo pide ninguna firma. Escribirlas con `now()` de la base seria un segundo
 * reloj —el unico que lee el reloj es el core— y guardar una fecha que nadie decidio es inventar un
 * hecho. Queda anotado para cuando el puerto las pida.
 *
 * El conteo de pendientes no vive aca: `PendingInvitationReader` es el puerto angosto que pide un numero
 * para el cupo (D19, L11) y se resuelve con un `COUNT` sobre `invitation_pending_idx`.
 */
export class PgInvitationRepository implements InvitationRepository {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async findById(companyId: CompanyId, invitationId: InvitationId): Promise<Invitation | null> {
    const { rows } = await this.#database.query<InvitationRow>(
      `select ${INVITATION_COLUMNS} from invitation where company_id = $1 and id = $2`,
      [companyId.value, invitationId.value],
    );

    const [row] = rows;

    return row === undefined ? null : toInvitation(row);
  }

  async findByTokenHash(tokenHash: string): Promise<Invitation | null> {
    const { rows } = await this.#database.query<InvitationRow>(
      `select ${INVITATION_COLUMNS} from invitation where token_hash = $1`,
      [tokenHash],
    );

    const [row] = rows;

    return row === undefined ? null : toInvitation(row);
  }

  async insert(invitation: Invitation): Promise<void> {
    await this.#database.query(
      `insert into invitation (id, company_id, email, token_hash, status, role_ids, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [
        invitation.id.value,
        invitation.companyId.value,
        invitation.email.value,
        invitation.tokenHash,
        invitation.status,
        invitation.roleIds.map((roleId) => roleId.value),
        invitation.expiresAt,
      ],
    );
  }

  async update(invitation: Invitation): Promise<void> {
    const { rowCount } = await this.#database.query(
      `update invitation set status = $3, role_ids = $4, expires_at = $5
       where company_id = $1 and id = $2`,
      [
        invitation.companyId.value,
        invitation.id.value,
        invitation.status,
        invitation.roleIds.map((roleId) => roleId.value),
        invitation.expiresAt,
      ],
    );

    if ((rowCount ?? 0) !== 1) {
      throw new RecordVanishedError(
        "invitation",
        `${invitation.companyId.value}/${invitation.id.value}`,
      );
    }
  }
}

/**
 * Las invitaciones pendientes de una compania, contadas (S15, D19, D26).
 *
 * Es un `COUNT` y no una lista: el cupo efectivo necesita un numero, y traer las filas para contarlas
 * seria una lectura que crece con la tabla (L11). El indice parcial `invitation_pending_idx` deja el
 * conteo en una lectura de indice.
 */
export class PgPendingInvitationReader implements PendingInvitationReader {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async countPendingByCompany(companyId: CompanyId, now: Date): Promise<number> {
    const { rows } = await this.#database.query<{ count: number }>(
      `select count(*)::int as count from invitation
       where company_id = $1 and status = 'pending' and expires_at > $2`,
      [companyId.value, now],
    );

    return rows[0]?.count ?? 0;
  }
}

function toInvitation(row: InvitationRow): Invitation {
  return new Invitation({
    id: new InvitationId(row.id),
    companyId: new CompanyId(row.company_id),
    email: new Email(row.email),
    tokenHash: row.token_hash,
    status: row.status,
    roleIds: row.role_ids.map((roleId) => new RoleId(roleId)),
    expiresAt: row.expires_at,
  });
}
