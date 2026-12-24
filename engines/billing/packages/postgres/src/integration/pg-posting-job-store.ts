import { Money } from "@pazos-dev/money";
import {
  PostingJob,
  PostingJobLine,
  type PostingDocumentKind,
  type PostingJobFilter,
  type PostingJobInsertion,
  type PostingJobReader,
  type PostingJobStatus,
  type PostingJobTransition,
  type PostingJobWriter,
  type PostingRole,
  type PostingSide,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import { decodeMinorUnits, encodeMinorUnits } from "../persistence/index.js";
import type { PgSession } from "../pg/index.js";
import { decodeCurrency, decodeExchangeRate, encodeExchangeRate } from "../sales/line-codec.js";

interface PostingJobRow {
  readonly fact_id: string;
  readonly document_id: string;
  readonly document_kind: string;
  readonly status: string;
  readonly attempts: number;
  readonly last_error: string | null;
  readonly entry_id: string | null;
  readonly accounting_date: string;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly rates: unknown;
  readonly description: string;
}

interface PostingJobLineRow {
  readonly fact_id: string;
  readonly position: number;
  readonly role: string;
  readonly side: string;
  readonly amount_minor: string;
  readonly description: string | null;
}

const JOB_COLUMNS = `fact_id, document_id, document_kind, status, attempts, last_error, entry_id,
  accounting_date::text as accounting_date, currency_code, currency_scale, rates, description`;

const LINE_COLUMNS = `fact_id, position, role, side, amount_minor::text as amount_minor,
  description`;

const ROLES: readonly PostingRole[] = [
  "accounts-receivable",
  "sales-revenue",
  "output-tax",
  "accounts-payable",
  "purchase-cost",
  "input-tax",
];

const KINDS: readonly PostingDocumentKind[] = [
  "sale-invoice",
  "purchase-invoice",
  "sale-credit-note",
  "sale-debit-note",
  "purchase-credit-note",
  "purchase-debit-note",
];

/** Repositorio Postgres de PostingJob y sus lineas con transiciones condicionales. */
export class PgPostingJobStore implements PostingJobReader, PostingJobWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(job: PostingJob): Promise<PostingJobInsertion> {
    const scope = this.#session.requireScope();
    const rates = JSON.stringify(job.rates.map(encodeExchangeRate));
    try {
      await this.#session.query(
        `insert into billing.posting_jobs
           (company_id, fact_id, document_id, document_kind, status, attempts, last_error,
            entry_id, accounting_date, currency_code, currency_scale, rates, description)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10, $11, $12::jsonb, $13)`,
        [
          scope.companyId,
          job.factId,
          job.documentId,
          job.documentKind,
          job.status,
          job.attempts,
          job.lastError,
          job.entryId,
          job.accountingDate,
          job.currency.code,
          job.currency.scale,
          rates,
          job.description,
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error, "posting_jobs_pkey")) {
        return { status: "idTaken" };
      }
      throw error;
    }
    for (let position = 0; position < job.lines.length; position += 1) {
      const line = job.lines[position];
      if (line === undefined) continue;
      await this.#session.query(
        `insert into billing.posting_job_lines
           (company_id, fact_id, position, role, side, amount_minor, description)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          scope.companyId,
          job.factId,
          position,
          line.role,
          line.side,
          encodeMinorUnits(line.amount.minorUnits),
          line.description,
        ],
      );
    }
    return { status: "inserted" };
  }

  async transition(
    factId: string,
    expectedStatus: PostingJobStatus,
    job: PostingJob,
  ): Promise<PostingJobTransition> {
    const scope = this.#session.requireScope();
    const updated = await this.#session.query(
      `update billing.posting_jobs
          set status = $4,
              attempts = $5,
              last_error = $6,
              entry_id = $7,
              updated_at = now()
        where company_id = $1 and fact_id = $2 and status = $3`,
      [
        scope.companyId,
        factId,
        expectedStatus,
        job.status,
        job.attempts,
        job.lastError,
        job.entryId,
      ],
    );
    if ((updated.rowCount ?? 0) === 1) {
      return "updated";
    }
    const existing = await this.#session.query<{ readonly status: string }>(
      "select status from billing.posting_jobs where company_id = $1 and fact_id = $2",
      [scope.companyId, factId],
    );
    if (existing.rows[0] === undefined) {
      return "notFound";
    }
    return "statusConflict";
  }

  async findById(factId: string): Promise<PostingJob | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<PostingJobRow>(
      `select ${JOB_COLUMNS} from billing.posting_jobs where fact_id = $1`,
      [factId],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const lines = await this.#loadLines([row.fact_id]);
    return mapJob(row, lines.get(row.fact_id) ?? []);
  }

  async list(
    filter: PostingJobFilter,
    after: string | null,
    limit: number,
  ): Promise<readonly PostingJob[]> {
    this.#session.requireScope();
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (after !== null) {
      values.push(after);
      conditions.push(`fact_id > $${String(values.length)}`);
    }
    if (filter.status !== undefined) {
      values.push(filter.status);
      conditions.push(`status = $${String(values.length)}`);
    }
    if (filter.documentKind !== undefined) {
      values.push(filter.documentKind);
      conditions.push(`document_kind = $${String(values.length)}`);
    }
    if (filter.documentId !== undefined) {
      values.push(filter.documentId);
      conditions.push(`document_id = $${String(values.length)}`);
    }
    values.push(limit);
    const where = conditions.length === 0 ? "" : `where ${conditions.join(" and ")}`;
    const { rows } = await this.#session.query<PostingJobRow>(
      `select ${JOB_COLUMNS} from billing.posting_jobs
       ${where}
       order by fact_id asc
       limit $${String(values.length)}`,
      values,
    );
    if (rows.length === 0) return [];
    const lines = await this.#loadLines(rows.map((row) => row.fact_id));
    return rows.map((row) => mapJob(row, lines.get(row.fact_id) ?? []));
  }

  async #loadLines(factIds: readonly string[]): Promise<Map<string, readonly PostingJobLineRow[]>> {
    const { rows } = await this.#session.query<PostingJobLineRow>(
      `select ${LINE_COLUMNS}
         from billing.posting_job_lines
        where fact_id = any($1::text[])
        order by fact_id asc, position asc`,
      [factIds],
    );
    const grouped = new Map<string, PostingJobLineRow[]>();
    for (const row of rows) {
      const list = grouped.get(row.fact_id) ?? [];
      list.push(row);
      grouped.set(row.fact_id, list);
    }
    return grouped;
  }
}

function mapJob(row: PostingJobRow, lineRows: readonly PostingJobLineRow[]): PostingJob {
  if (lineRows.length === 0) {
    throw BillingPostgresError.invalidRow(`posting job ${row.fact_id} has no lines`);
  }
  const currency = decodeCurrency(row.currency_code, row.currency_scale);
  const lines = lineRows.map((line) => mapLine(line, currency));
  return new PostingJob({
    factId: row.fact_id,
    documentId: row.document_id,
    documentKind: decodeKind(row.document_kind),
    status: decodeStatus(row.status),
    attempts: row.attempts,
    lastError: row.last_error,
    entryId: row.entry_id,
    accountingDate: row.accounting_date,
    currency,
    rates: decodeRates(row.rates),
    description: row.description,
    lines,
  });
}

function mapLine(
  row: PostingJobLineRow,
  currency: ReturnType<typeof decodeCurrency>,
): PostingJobLine {
  return new PostingJobLine({
    role: decodeRole(row.role),
    side: decodeSide(row.side),
    amount: Money.fromMinorUnits(decodeMinorUnits(row.amount_minor), currency),
    description: row.description,
  });
}

function decodeKind(value: string): PostingDocumentKind {
  if (!KINDS.includes(value as PostingDocumentKind)) {
    throw BillingPostgresError.invalidStoredValue("posting_jobs.document_kind", value);
  }
  return value as PostingDocumentKind;
}

function decodeStatus(value: string): PostingJobStatus {
  if (value !== "pending" && value !== "posted" && value !== "failed") {
    throw BillingPostgresError.invalidStoredValue("posting_jobs.status", value);
  }
  return value;
}

function decodeRole(value: string): PostingRole {
  if (!ROLES.includes(value as PostingRole)) {
    throw BillingPostgresError.invalidStoredValue("posting_job_lines.role", value);
  }
  return value as PostingRole;
}

function decodeSide(value: string): PostingSide {
  if (value !== "debit" && value !== "credit") {
    throw BillingPostgresError.invalidStoredValue("posting_job_lines.side", value);
  }
  return value;
}

function decodeRates(value: unknown): readonly ReturnType<typeof decodeExchangeRate>[] {
  if (!Array.isArray(value)) {
    throw BillingPostgresError.invalidStoredValue("posting_jobs.rates", "expected an array");
  }
  return value.map((entry) => decodeExchangeRate(entry));
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { readonly code?: unknown }).code;
  const name = (error as { readonly constraint?: unknown }).constraint;
  return code === "23505" && name === constraint;
}
