import { IntegrationCommands } from "@pazos-dev/billing-core";

export const FULL_ACCOUNTS = {
  "accounts-receivable": "acc-ar",
  "sales-revenue": "acc-sales",
  "output-tax": "acc-output-tax",
  "accounts-payable": "acc-ap",
  "purchase-cost": "acc-purchase-cost",
  "input-tax": "acc-input-tax",
};

export async function setMapping(db, scope, overrides = {}) {
  // El mapping se persiste por empresa dentro de la UoW activa.
  return db.unitOfWork.run(scope, () =>
    IntegrationCommands.setAccountingMapping(db.accountingMappingWriter, {
      ledgerId: overrides.ledgerId ?? "ledger-1",
      journalId: overrides.journalId ?? "journal-1",
      accounts: overrides.accounts ?? FULL_ACCOUNTS,
    }),
  );
}

export async function postingOutbox(admin, companyId) {
  const { rows } = await admin.query(
    `select id, topic, aggregate_id, idempotency_key, status, payload
       from billing.outbox_message
      where company_id = $1 and topic = 'billing.posting-requested'
      order by id asc`,
    [companyId],
  );
  return rows;
}
