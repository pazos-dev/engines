import {
  OfferError,
  PriceEntryError,
  PricingApplicationError,
  type IdempotencyClaimRequest,
  type IdempotencyClaimResult,
  type IdempotencyCompleteRequest,
  type IdempotencyRepository,
  type Offer,
  type OfferRepository,
  type PriceEntry,
  type PriceEntryRepository,
  type PriceList,
  type PriceListRepository,
  type PricingCompanyScope,
  type PricingRepositories,
} from "@pazos-dev/pricing-core";

import { PricingPostgresError } from "./errors.js";
import type { PricingQueryable } from "./pg-executor.js";
import {
  offerFromRow,
  priceEntryFromRow,
  priceListFromRow,
  type OfferRow,
  type PriceEntryRow,
  type PriceListRow,
} from "./rows.js";

export type PricingQueryRunner = <T>(work: (client: PricingQueryable) => Promise<T>) => Promise<T>;

const PRICE_ENTRY_COLUMNS =
  "id, list_id, sellable_id, amount_minor_units, currency_code, currency_scale, " +
  "valid_from, valid_to, origin, supersedes_id";
const OFFER_COLUMNS =
  "id, sellable_id, amount_minor_units, currency_code, currency_scale, valid_from, valid_to, " +
  "supersedes_id";

interface IdempotencyRow {
  readonly request_fingerprint: string;
  readonly status: string;
  readonly result: unknown;
}

export function createPricingRepositories(
  run: PricingQueryRunner,
  scope: PricingCompanyScope,
): PricingRepositories {
  return {
    priceLists: createPriceListRepository(run, scope),
    priceEntries: createPriceEntryRepository(run, scope),
    offers: createOfferRepository(run, scope),
    idempotency: createIdempotencyRepository(run, scope),
  };
}

function createPriceListRepository(
  run: PricingQueryRunner,
  scope: PricingCompanyScope,
): PriceListRepository {
  return {
    async insert(list: PriceList) {
      await run(async (client) => {
        try {
          await client.query(
            `insert into pricing.price_lists (company_id, id, name, active)
             values ($1, $2, $3, $4)`,
            [scope.companyId, list.id, list.name, list.active],
          );
        } catch (error) {
          throw translatePriceListInsert(error, list.id);
        }
      });
    },
    async update(list: PriceList) {
      await run(async (client) => {
        const written = await client.query(
          "update pricing.price_lists set name = $2, active = $3 where id = $1",
          [list.id, list.name, list.active],
        );
        if ((written.rowCount ?? 0) === 0) {
          throw PricingApplicationError.priceListNotFound(list.id);
        }
      });
    },
    async findById(id: string, options?: { readonly forUpdate?: boolean }) {
      return run(async (client) => {
        const lock = options?.forUpdate === true ? " for update" : "";
        const { rows } = await client.query<PriceListRow>(
          `select id, name, active from pricing.price_lists where id = $1${lock}`,
          [id],
        );
        const row = rows[0];
        return row === undefined ? null : priceListFromRow(row);
      });
    },
    async list() {
      return run(async (client) => {
        const { rows } = await client.query<PriceListRow>(
          'select id, name, active from pricing.price_lists order by id collate "C"',
        );
        return rows.map(priceListFromRow);
      });
    },
  };
}

function createPriceEntryRepository(
  run: PricingQueryRunner,
  scope: PricingCompanyScope,
): PriceEntryRepository {
  return {
    async insert(entry: PriceEntry) {
      await run(async (client) => {
        try {
          await client.query(
            `insert into pricing.price_entries
               (company_id, id, list_id, sellable_id, amount_minor_units, currency_code,
                currency_scale, valid_from, valid_to, origin, supersedes_id)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              scope.companyId,
              entry.id,
              entry.listId,
              entry.sellableId.value,
              entry.amount.minorUnits.toString(),
              entry.currency.code,
              entry.currency.scale,
              entry.validFrom,
              entry.validTo ?? null,
              entry.origin,
              entry.supersedesId ?? null,
            ],
          );
        } catch (error) {
          throw translatePriceEntryInsert(error, entry);
        }
      });
    },
    async closeOpen(id: string, validTo: Date) {
      return run(async (client) => {
        const written = await client.query(
          "update pricing.price_entries set valid_to = $2 where id = $1 and valid_to is null",
          [id, validTo],
        );
        return (written.rowCount ?? 0) > 0;
      });
    },
    async findById(id: string) {
      return run(async (client) => {
        const { rows } = await client.query<PriceEntryRow>(
          `select ${PRICE_ENTRY_COLUMNS} from pricing.price_entries where id = $1`,
          [id],
        );
        const row = rows[0];
        return row === undefined ? null : priceEntryFromRow(row);
      });
    },
    async findOverlapping(listId, sellableId, currency, validFrom, validTo) {
      return run(async (client) => {
        const { rows } = await client.query<PriceEntryRow>(
          `select ${PRICE_ENTRY_COLUMNS} from pricing.price_entries
            where company_id = $1
              and list_id = $2
              and sellable_id = $3
              and currency_code = $4
              and currency_scale = $5
              and validity && tstzrange($6::timestamptz, $7::timestamptz, '[)')
            order by valid_from asc, id collate "C" asc`,
          [
            scope.companyId,
            listId,
            sellableId.value,
            currency.code,
            currency.scale,
            validFrom,
            validTo ?? null,
          ],
        );
        return rows.map(priceEntryFromRow);
      });
    },
    async findByList(listId: string, sellableId) {
      return run(async (client) => {
        const values: unknown[] = [listId];
        let filter = "list_id = $1";
        if (sellableId !== undefined) {
          values.push(sellableId.value);
          filter += " and sellable_id = $2";
        }
        const { rows } = await client.query<PriceEntryRow>(
          `select ${PRICE_ENTRY_COLUMNS} from pricing.price_entries
            where ${filter}
            order by valid_from asc, id collate "C" asc`,
          values,
        );
        return rows.map(priceEntryFromRow);
      });
    },
    async findVigent(listId, sellableIds, at, currency) {
      if (sellableIds.length === 0) return [];
      return run(async (client) => {
        const { rows } = await client.query<PriceEntryRow>(
          `select ${PRICE_ENTRY_COLUMNS} from pricing.price_entries
            where list_id = $1
              and sellable_id = any($2::text[])
              and currency_code = $3
              and currency_scale = $4
              and valid_from <= $5
              and (valid_to is null or valid_to > $5)
            order by valid_from asc, id collate "C" asc`,
          [
            listId,
            sellableIds.map((sellable) => sellable.value),
            currency.code,
            currency.scale,
            at,
          ],
        );
        return rows.map(priceEntryFromRow);
      });
    },
  };
}

function createOfferRepository(
  run: PricingQueryRunner,
  scope: PricingCompanyScope,
): OfferRepository {
  return {
    async insert(offer: Offer) {
      await run(async (client) => {
        try {
          await client.query(
            `insert into pricing.offers
               (company_id, id, sellable_id, amount_minor_units, currency_code, currency_scale,
                valid_from, valid_to, supersedes_id)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              scope.companyId,
              offer.id,
              offer.sellableId.value,
              offer.amount.minorUnits.toString(),
              offer.currency.code,
              offer.currency.scale,
              offer.validFrom,
              offer.validTo ?? null,
              offer.supersedesId ?? null,
            ],
          );
        } catch (error) {
          throw translateOfferInsert(error, offer);
        }
      });
    },
    async closeOpen(id: string, validTo: Date) {
      return run(async (client) => {
        const written = await client.query(
          "update pricing.offers set valid_to = $2 where id = $1 and valid_to is null",
          [id, validTo],
        );
        return (written.rowCount ?? 0) > 0;
      });
    },
    async findById(id: string) {
      return run(async (client) => {
        const { rows } = await client.query<OfferRow>(
          `select ${OFFER_COLUMNS} from pricing.offers where id = $1`,
          [id],
        );
        const row = rows[0];
        return row === undefined ? null : offerFromRow(row);
      });
    },
    async findOverlapping(sellableId, currency, validFrom, validTo) {
      return run(async (client) => {
        const { rows } = await client.query<OfferRow>(
          `select ${OFFER_COLUMNS} from pricing.offers
            where company_id = $1
              and sellable_id = $2
              and currency_code = $3
              and currency_scale = $4
              and validity && tstzrange($5::timestamptz, $6::timestamptz, '[)')
            order by valid_from asc, id collate "C" asc`,
          [
            scope.companyId,
            sellableId.value,
            currency.code,
            currency.scale,
            validFrom,
            validTo ?? null,
          ],
        );
        return rows.map(offerFromRow);
      });
    },
    async list(sellableId) {
      return run(async (client) => {
        const values: unknown[] = [];
        let filter = "";
        if (sellableId !== undefined) {
          values.push(sellableId.value);
          filter = " where sellable_id = $1";
        }
        const { rows } = await client.query<OfferRow>(
          `select ${OFFER_COLUMNS} from pricing.offers${filter}
            order by valid_from asc, id collate "C" asc`,
          values,
        );
        return rows.map(offerFromRow);
      });
    },
    async findVigent(sellableIds, at, currency) {
      if (sellableIds.length === 0) return [];
      return run(async (client) => {
        const { rows } = await client.query<OfferRow>(
          `select ${OFFER_COLUMNS} from pricing.offers
            where sellable_id = any($1::text[])
              and currency_code = $2
              and currency_scale = $3
              and valid_from <= $4
              and (valid_to is null or valid_to > $4)
            order by valid_from asc, id collate "C" asc`,
          [sellableIds.map((sellable) => sellable.value), currency.code, currency.scale, at],
        );
        return rows.map(offerFromRow);
      });
    },
  };
}

function createIdempotencyRepository(
  run: PricingQueryRunner,
  scope: PricingCompanyScope,
): IdempotencyRepository {
  return {
    async claim(request: IdempotencyClaimRequest): Promise<IdempotencyClaimResult> {
      assertRequestScope(scope, request.companyId);
      return run(async (client) => {
        const inserted = await client.query(
          `insert into pricing.idempotency_keys
             (company_id, scope, operation, key, request_fingerprint, status, claimed_at)
           values ($1, $2, $3, $4, $5, 'in_progress', now())
           on conflict (company_id, scope, operation, key) do nothing`,
          [request.companyId, request.scope, request.operation, request.key, request.fingerprint],
        );
        if ((inserted.rowCount ?? 0) === 1) return { status: "acquired" };

        const selected = await client.query<IdempotencyRow>(
          `select request_fingerprint, status, result
             from pricing.idempotency_keys
            where scope = $1 and operation = $2 and key = $3
            for update`,
          [request.scope, request.operation, request.key],
        );
        const row = selected.rows[0];
        if (row === undefined) {
          throw PricingPostgresError.invalidRow("idempotency key row disappeared after a conflict");
        }
        if (row.request_fingerprint !== request.fingerprint) return { status: "conflict" };
        if (row.status === "completed") return { status: "replayed", result: row.result };
        if (row.status === "in_progress") return { status: "in_progress" };
        throw PricingPostgresError.invalidRow(`unexpected idempotency status ${row.status}`);
      });
    },
    async complete(request: IdempotencyCompleteRequest): Promise<void> {
      assertRequestScope(scope, request.companyId);
      const result = request.result === undefined ? null : JSON.stringify(request.result);
      await run(async (client) => {
        const changed = await client.query(
          `update pricing.idempotency_keys
              set status = 'completed', result = $4::jsonb, completed_at = now()
            where scope = $1 and operation = $2 and key = $3 and status = 'in_progress'`,
          [request.scope, request.operation, request.key, result],
        );
        if ((changed.rowCount ?? 0) !== 1) {
          throw PricingApplicationError.idempotencyRecordNotFound(request.operation);
        }
      });
    },
  };
}

function assertRequestScope(scope: PricingCompanyScope, companyId: string): void {
  if (companyId !== scope.companyId) {
    throw PricingApplicationError.invalidScope(
      "idempotency request company does not match the adapter scope",
    );
  }
}

function translatePriceListInsert(error: unknown, listId: string): unknown {
  const { code, constraint } = sqlError(error);
  if (code === "23505" && constraint === "price_lists_pkey") {
    return PricingApplicationError.priceListAlreadyExists(listId);
  }
  return error;
}

function translatePriceEntryInsert(error: unknown, entry: PriceEntry): unknown {
  const { code, constraint } = sqlError(error);
  if (code === "23505" && constraint === "price_entries_pkey") {
    return PricingApplicationError.priceEntryAlreadyExists(entry.id);
  }
  if (code === "23P01" && constraint === "price_entries_validity_exclusion") {
    return PriceEntryError.overlappingValidity(
      `price entry ${entry.id} overlaps another entry for list ${entry.listId}, sellable ` +
        `${entry.sellableId.value} and currency ${entry.currency.code}`,
    );
  }
  if (code === "23503" && constraint === "price_entries_list_fk") {
    return PricingApplicationError.priceListNotFound(entry.listId);
  }
  if (code === "23503" && constraint === "price_entries_supersedes_fk") {
    return PriceEntryError.invalidSupersedes(
      `price entry ${entry.id} supersedes unknown entry ${entry.supersedesId ?? ""}`,
    );
  }
  return error;
}

function translateOfferInsert(error: unknown, offer: Offer): unknown {
  const { code, constraint } = sqlError(error);
  if (code === "23505" && constraint === "offers_pkey") {
    return PricingApplicationError.offerAlreadyExists(offer.id);
  }
  if (code === "23P01" && constraint === "offers_validity_exclusion") {
    return OfferError.overlappingValidity(
      `offer ${offer.id} overlaps another offer for sellable ${offer.sellableId.value} and ` +
        `currency ${offer.currency.code}`,
    );
  }
  if (code === "23503" && constraint === "offers_supersedes_fk") {
    return OfferError.invalidSupersedes(
      `offer ${offer.id} supersedes unknown offer ${offer.supersedesId ?? ""}`,
    );
  }
  return error;
}

function sqlError(error: unknown): {
  readonly code: string | null;
  readonly constraint: string | null;
} {
  if (typeof error !== "object" || error === null) return { code: null, constraint: null };
  const candidate = error as { readonly code?: unknown; readonly constraint?: unknown };
  return {
    code: typeof candidate.code === "string" ? candidate.code : null,
    constraint: typeof candidate.constraint === "string" ? candidate.constraint : null,
  };
}
