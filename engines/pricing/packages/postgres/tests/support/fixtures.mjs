import { money } from "@pazos-dev/money";

import { adminUrl, appUrl, poolFor, prepareSchema } from "./database.mjs";

export const UYU = money.Currency.create("UYU", 2);
export const USD = money.Currency.create("USD", 2);

export function amount(text = "10.00", currency = UYU) {
  return money.Money.fromDecimal(text, currency);
}

export function instant(text) {
  return new Date(text);
}

export function sequence(prefix = "id") {
  let next = 0;
  return () => {
    next += 1;
    return `${prefix}-${next}`;
  };
}

export async function withDatabase(run, options = {}) {
  const admin = poolFor(adminUrl);
  const app = poolFor(appUrl(), options.appOptions ?? {});
  try {
    await prepareSchema(admin);
    await run(admin, app);
  } finally {
    await app.end();
    await admin.end();
  }
}
