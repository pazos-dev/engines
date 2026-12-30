import { AllocationError, Money } from "@pazos-dev/treasury-core";
import type {
  Allocation,
  Allocation as AllocationRecord,
  AllocationId,
  AllocationInsertion,
  AllocationRepository,
  CompanyScope,
  Payment,
  PaymentId,
  Receipt,
  ReceiptId,
} from "@pazos-dev/treasury-core";

import { TreasuryPostgresError } from "../errors.js";
import { decodeMinorUnits, encodeDecimal } from "../persistence/index.js";
import type { PgSession } from "../pg/index.js";
import {
  ALLOCATION_COLUMNS,
  allocationFromStoredRow,
  translateAllocationInsertError,
  type AllocationRow,
} from "./allocation-rows.js";
import { PAYMENT_COLUMNS, paymentFromRow, type MovementRow } from "./movement-rows.js";
import { RECEIPT_COLUMNS, receiptFromRow } from "./movement-rows.js";

/** Repositorio de imputaciones sobre `treasury.allocations` con bloqueo por origen y obligacion. */
export class PgAllocationRepository implements AllocationRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(allocation: Allocation): Promise<AllocationInsertion> {
    const scope = this.#session.requireScope();
    await this.#lockSourceAndObligation(scope, allocation);
    await this.#assertLimits(scope, allocation);

    try {
      const inserted = await this.#session.query<{ id: string }>(
        `insert into treasury.allocations
           (company_id, id, idempotency_key, source_kind, payment_id, receipt_id, date,
            amount_minor, amount_currency_code, amount_currency_scale, applied_amount_minor,
            applied_currency_code, applied_currency_scale, exchange_factor, exchange_from_code,
            exchange_from_scale, exchange_to_code, exchange_to_scale, obligation_id,
            obligation_party_id, obligation_direction, obligation_document_id,
            obligation_installment_id, obligation_due_date, obligation_note_id,
            obligation_amount_minor, obligation_currency_code, obligation_currency_scale)
         values ($1, $2, $3, $4, $5, $6, $7::date, $8, $9, $10, $11, $12, $13, $14, $15, $16,
                 $17, $18, $19, $20, $21, $22, $23, $24::date, $25, $26, $27, $28)
         on conflict do nothing
         returning id`,
        this.#insertValues(scope.companyId, allocation),
      );
      if ((inserted.rowCount ?? 0) === 1) {
        return { status: "inserted" };
      }
    } catch (error) {
      translateAllocationInsertError(allocation, error);
    }

    const existingByKey = await this.#selectOne("where company_id = $1 and idempotency_key = $2", [
      scope.companyId,
      allocation.idempotencyKey,
    ]);
    if (existingByKey !== null) {
      return { status: "alreadyRecorded", allocation: await this.#hydrate(existingByKey) };
    }
    const existingById = await this.findById(allocation.id);
    if (existingById !== null) {
      return { status: "idTaken", allocation: existingById };
    }
    throw TreasuryPostgresError.invalidRow(
      `allocation ${allocation.id.value} conflicted without an existing row`,
    );
  }

  async findById(id: AllocationId): Promise<AllocationRecord | null> {
    const scope = this.#session.requireScope();
    const row = await this.#selectOne(`where company_id = $1 and id = $2`, [
      scope.companyId,
      id.value,
    ]);
    return row === null ? null : this.#hydrate(row);
  }

  async listByPayment(paymentId: PaymentId): Promise<readonly AllocationRecord[]> {
    const scope = this.#session.requireScope();
    const payment = await this.#loadPayment(scope.companyId, paymentId.value);
    if (payment === null) return [];
    const rows = await this.#selectMany(
      `where company_id = $1 and source_kind = 'payment' and payment_id = $2
       order by created_at asc, id asc`,
      [scope.companyId, paymentId.value],
    );
    return rows.map((row) => allocationFromStoredRow(row, payment));
  }

  async listByReceipt(receiptId: ReceiptId): Promise<readonly AllocationRecord[]> {
    const scope = this.#session.requireScope();
    const receipt = await this.#loadReceipt(scope.companyId, receiptId.value);
    if (receipt === null) return [];
    const rows = await this.#selectMany(
      `where company_id = $1 and source_kind = 'receipt' and receipt_id = $2
       order by created_at asc, id asc`,
      [scope.companyId, receiptId.value],
    );
    return rows.map((row) => allocationFromStoredRow(row, receipt));
  }

  async listByObligation(obligationId: string): Promise<readonly AllocationRecord[]> {
    const scope = this.#session.requireScope();
    const rows = await this.#selectMany(
      `where company_id = $1 and obligation_id = $2 order by created_at asc, id asc`,
      [scope.companyId, obligationId],
    );
    const allocations: AllocationRecord[] = [];
    for (const row of rows) {
      allocations.push(await this.#hydrate(row));
    }
    return allocations;
  }

  async list(): Promise<readonly AllocationRecord[]> {
    const scope = this.#session.requireScope();
    const rows = await this.#selectMany(`where company_id = $1 order by created_at asc, id asc`, [
      scope.companyId,
    ]);
    return Promise.all(rows.map((row) => this.#hydrate(row)));
  }

  async #lockSourceAndObligation(scope: CompanyScope, allocation: Allocation): Promise<void> {
    const sourceId = allocation.paymentId?.value ?? allocation.receiptId?.value ?? "";
    if (allocation.sourceKind === "payment") {
      await this.#session.query(
        `select id from treasury.payments where company_id = $1 and id = $2 for update`,
        [scope.companyId, sourceId],
      );
    } else {
      await this.#session.query(
        `select id from treasury.receipts where company_id = $1 and id = $2 for update`,
        [scope.companyId, sourceId],
      );
    }
    const sourceKey = `treasury-allocation-source:${scope.companyId}:${allocation.sourceKind}:${sourceId}`;
    const obligationKey = `treasury-allocation-obligation:${scope.companyId}:${allocation.obligation.id}`;
    await this.#session.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [sourceKey]);
    await this.#session.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
      obligationKey,
    ]);
  }

  async #assertLimits(scope: CompanyScope, allocation: Allocation): Promise<void> {
    const sourceId = allocation.paymentId?.value ?? allocation.receiptId?.value ?? null;
    if (sourceId === null) return;
    const table = allocation.sourceKind === "payment" ? "treasury.payments" : "treasury.receipts";
    const column = allocation.sourceKind === "payment" ? "payment_id" : "receipt_id";
    const source = await this.#session.query<{ amount_minor: string; used: string }>(
      `select s.amount_minor::text as amount_minor,
              coalesce((
                select sum(a.amount_minor)
                  from treasury.allocations a
                 where a.company_id = s.company_id
                   and a.source_kind = $3
                   and a.${column} = s.id
                   and a.id <> $5
                   and a.idempotency_key <> $4
                   and not exists (
                     select 1 from treasury.cancellations c
                      where c.company_id = a.company_id
                        and (
                          (c.target_kind = 'allocation' and c.target_id = a.id)
                          or (c.target_kind = 'payment' and c.target_id = a.payment_id)
                          or (c.target_kind = 'receipt' and c.target_id = a.receipt_id)
                        )
                   )
              ), 0)::text as used
         from ${table} s
        where s.company_id = $1 and s.id = $2`,
      [
        scope.companyId,
        sourceId,
        allocation.sourceKind,
        allocation.idempotencyKey,
        allocation.id.value,
      ],
    );
    const sourceRow = source.rows[0];
    if (sourceRow !== undefined) {
      const amount = decodeMinorUnits(sourceRow.amount_minor);
      const used = decodeMinorUnits(sourceRow.used);
      const available = amount - used;
      if (allocation.amount.minorUnits > available) {
        const availableMoney = Money.fromMinorUnits(available, allocation.amount.currency);
        if (allocation.sourceKind === "payment") {
          throw AllocationError.exceedsPaymentAvailability(
            sourceId,
            availableMoney.toDecimal(),
            allocation.amount.toDecimal(),
          );
        }
        throw AllocationError.exceedsReceiptAvailability(
          sourceId,
          availableMoney.toDecimal(),
          allocation.amount.toDecimal(),
        );
      }
    }

    const obligationUsed = await this.#session.query<{ used: string }>(
      `select coalesce(sum(a.applied_amount_minor), 0)::text as used
         from treasury.allocations a
        where a.company_id = $1
          and a.obligation_id = $2
          and a.applied_currency_code = $3
          and a.applied_currency_scale = $4
          and a.id <> $6
          and a.idempotency_key <> $5
          and not exists (
            select 1 from treasury.cancellations c
             where c.company_id = a.company_id
               and (
                 (c.target_kind = 'allocation' and c.target_id = a.id)
                 or (c.target_kind = 'payment' and c.target_id = a.payment_id)
                 or (c.target_kind = 'receipt' and c.target_id = a.receipt_id)
               )
          )`,
      [
        scope.companyId,
        allocation.obligation.id,
        allocation.obligation.currency.code,
        allocation.obligation.currency.scale,
        allocation.idempotencyKey,
        allocation.id.value,
      ],
    );
    const used = decodeMinorUnits(obligationUsed.rows[0]?.used ?? "0");
    const available = allocation.obligation.obligationAmount.minorUnits - used;
    if (allocation.appliedAmount.minorUnits > available) {
      const availableMoney = Money.fromMinorUnits(available, allocation.obligation.currency);
      throw AllocationError.exceedsObligationBalance(
        allocation.obligation.id,
        availableMoney.toDecimal(),
        allocation.appliedAmount.toDecimal(),
      );
    }
  }

  #insertValues(companyId: string, allocation: Allocation): unknown[] {
    const rate = allocation.exchangeRate;
    const obligation = allocation.obligation;
    return [
      companyId,
      allocation.id.value,
      allocation.idempotencyKey,
      allocation.sourceKind,
      allocation.paymentId === null ? null : allocation.paymentId.value,
      allocation.receiptId === null ? null : allocation.receiptId.value,
      allocation.date,
      allocation.amount.minorUnits.toString(),
      allocation.amount.currency.code,
      allocation.amount.currency.scale,
      allocation.appliedAmount.minorUnits.toString(),
      allocation.appliedAmount.currency.code,
      allocation.appliedAmount.currency.scale,
      rate === null ? null : encodeDecimal(rate.factor),
      rate === null ? null : rate.from.code,
      rate === null ? null : rate.from.scale,
      rate === null ? null : rate.to.code,
      rate === null ? null : rate.to.scale,
      obligation.id,
      obligation.partyId,
      obligation.direction,
      obligation.documentId,
      obligation.installmentId,
      obligation.dueDate,
      obligation.noteId,
      obligation.obligationAmount.minorUnits.toString(),
      obligation.currency.code,
      obligation.currency.scale,
    ];
  }

  async #selectOne(where: string, values: readonly unknown[]): Promise<AllocationRow | null> {
    const { rows } = await this.#session.query<AllocationRow>(
      `select ${ALLOCATION_COLUMNS} from treasury.allocations ${where} limit 1`,
      [...values],
    );
    return rows[0] ?? null;
  }

  async #selectMany(where: string, values: readonly unknown[]): Promise<readonly AllocationRow[]> {
    const { rows } = await this.#session.query<AllocationRow>(
      `select ${ALLOCATION_COLUMNS} from treasury.allocations ${where}`,
      [...values],
    );
    return rows;
  }

  async #loadPayment(companyId: string, id: string): Promise<Payment | null> {
    const { rows } = await this.#session.query<MovementRow>(
      `select ${PAYMENT_COLUMNS} from treasury.payments where company_id = $1 and id = $2`,
      [companyId, id],
    );
    const row = rows[0];
    return row === undefined ? null : paymentFromRow(row);
  }

  async #loadReceipt(companyId: string, id: string): Promise<Receipt | null> {
    const { rows } = await this.#session.query<MovementRow>(
      `select ${RECEIPT_COLUMNS} from treasury.receipts where company_id = $1 and id = $2`,
      [companyId, id],
    );
    const row = rows[0];
    return row === undefined ? null : receiptFromRow(row);
  }

  async #hydrate(row: AllocationRow): Promise<Allocation> {
    const scope = this.#session.requireScope();
    if (row.source_kind === "payment" && row.payment_id !== null) {
      const payment = await this.#loadPayment(scope.companyId, row.payment_id);
      if (payment === null) {
        throw TreasuryPostgresError.invalidRow(
          `allocation ${row.id} references a missing payment ${row.payment_id}`,
        );
      }
      return allocationFromStoredRow(row, payment);
    }
    if (row.source_kind === "receipt" && row.receipt_id !== null) {
      const receipt = await this.#loadReceipt(scope.companyId, row.receipt_id);
      if (receipt === null) {
        throw TreasuryPostgresError.invalidRow(
          `allocation ${row.id} references a missing receipt ${row.receipt_id}`,
        );
      }
      return allocationFromStoredRow(row, receipt);
    }
    throw TreasuryPostgresError.invalidRow(`allocation ${row.id} has an invalid source`);
  }
}
