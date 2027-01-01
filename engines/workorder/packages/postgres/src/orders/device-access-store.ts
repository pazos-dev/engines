/** Cifrados de las claves de acceso; el texto en claro nunca llega hasta aca (R7). */
import type { OrderId, SecretRepository } from "@pazos-dev/workorder-core";

import type { PgSession } from "../pg/index.js";

export class PgSecretRepository implements SecretRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async save(orderId: OrderId, itemId: string, ciphertext: string): Promise<void> {
    const { companyId } = this.#session.requireScope();
    await this.#session.query(
      `insert into workorder.device_access (company_id, order_id, item_id, ciphertext)
       values ($1, $2, $3, $4)
       on conflict (company_id, order_id, item_id) do update set ciphertext = excluded.ciphertext`,
      [companyId, orderId.value, itemId, ciphertext],
    );
  }

  async find(orderId: OrderId, itemId: string): Promise<string | null> {
    const { companyId } = this.#session.requireScope();
    const { rows } = await this.#session.query<{ ciphertext: string }>(
      `select ciphertext from workorder.device_access
        where company_id = $1 and order_id = $2 and item_id = $3`,
      [companyId, orderId.value, itemId],
    );
    return rows[0]?.ciphertext ?? null;
  }

  async delete(orderId: OrderId, itemId: string): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    const deleted = await this.#session.query(
      `delete from workorder.device_access
        where company_id = $1 and order_id = $2 and item_id = $3`,
      [companyId, orderId.value, itemId],
    );
    return deleted.rowCount === 1;
  }
}
