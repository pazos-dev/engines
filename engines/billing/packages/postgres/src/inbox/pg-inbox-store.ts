import type { InboxMessageRequest, InboxStore } from "@pazos-dev/billing-core";

import type { PgSession } from "../pg/index.js";

/** Inbox del consumidor: inserta el efecto en la transaccion en curso y reporta duplicados. */
export class PgInboxStore implements InboxStore {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async record(request: InboxMessageRequest): Promise<boolean> {
    const scope = this.#session.requireScope();
    const { rowCount } = await this.#session.query(
      `insert into billing.inbox_message (company_id, producer, consumer, message_id)
       values ($1, $2, $3, $4)
       on conflict (company_id, producer, consumer, message_id) do nothing`,
      [scope.companyId, request.producer, request.consumer, request.messageId],
    );

    return (rowCount ?? 0) === 1;
  }
}
