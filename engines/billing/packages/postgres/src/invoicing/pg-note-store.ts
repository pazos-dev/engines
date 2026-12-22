import { CreditNote, DebitNote } from "@pazos-dev/billing-core";
import type {
  Note as NoteEntity,
  NoteFilter,
  NoteInsertion,
  NoteKind,
  NoteReader,
  NoteWriter,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import { encodeMinorUnits } from "../persistence/index.js";
import type { PgSession } from "../pg/index.js";
import {
  decodeCurrency,
  decodeDirection,
  decodeParty,
  encodeParty,
} from "../sales/document-codec.js";
import {
  decodeIssuerSnapshot,
  decodeSupplierVoucher,
  encodeIssuerSnapshot,
  encodeSupplierVoucher,
} from "./invoice-codec.js";
import { encodeNoteSnapshot, encodeNoteTaxes, mapNoteLine } from "./note-codec.js";

interface NoteRow {
  readonly id: string;
  readonly kind: string;
  readonly direction: string;
  readonly source_invoice_id: string;
  readonly series_id: string | null;
  readonly number: number | null;
  readonly issued_at: Date | string;
  readonly accounting_date: string;
  readonly counterparty: unknown;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly prices_include_taxes: boolean;
  readonly issuer_snapshot: unknown;
  readonly supplier_voucher: unknown;
  readonly reason: string;
  readonly actor_id: string;
  readonly return_id: string | null;
  readonly net_minor: string;
  readonly taxes_minor: string;
  readonly total_minor: string;
}

interface NoteLineRow {
  readonly note_id: string;
  readonly invoice_line_id: string;
  readonly source_total_minor: string;
  readonly amount_minor: string;
  readonly net_minor: string;
  readonly taxes_minor: string;
  readonly snapshot: unknown;
  readonly taxes: unknown;
}

const NOTE_COLUMNS = `id, kind, direction, source_invoice_id, series_id, number, issued_at,
  accounting_date::text as accounting_date, counterparty, currency_code, currency_scale,
  prices_include_taxes, issuer_snapshot, supplier_voucher, reason, actor_id, return_id,
  net_minor::text as net_minor, taxes_minor::text as taxes_minor,
  total_minor::text as total_minor`;

/** Repositorio Postgres de notas emitidas inmutables con snapshot historico por linea. */
export class PgNoteStore implements NoteReader, NoteWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(note: NoteEntity): Promise<NoteInsertion> {
    const scope = this.#session.requireScope();
    const companyId = scope.companyId;
    try {
      await this.#session.query(
        `insert into billing.notes
           (company_id, id, kind, direction, source_invoice_id, series_id, number, issued_at,
            accounting_date, party_id, counterparty, currency_code, currency_scale,
            prices_include_taxes, issuer_snapshot, supplier_voucher, reason, actor_id, return_id,
            net_minor, taxes_minor, total_minor)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10, $11::jsonb, $12, $13, $14,
                 $15::jsonb, $16::jsonb, $17, $18, $19, $20, $21, $22)`,
        [
          companyId,
          note.id,
          note.kind,
          note.direction,
          note.sourceInvoiceId,
          note.seriesId,
          note.number,
          note.issuedAt,
          note.accountingDate,
          note.counterparty.partyId,
          JSON.stringify(encodeParty(note.counterparty)),
          note.currency.code,
          note.currency.scale,
          note.pricesIncludeTaxes,
          JSON.stringify(encodeIssuerSnapshot(note.issuerSnapshot)),
          note.supplierVoucher === null
            ? null
            : JSON.stringify(encodeSupplierVoucher(note.supplierVoucher)),
          note.reason,
          note.actorId,
          note.returnId,
          encodeMinorUnits(note.totals.net.minorUnits),
          encodeMinorUnits(note.totals.taxes.minorUnits),
          encodeMinorUnits(note.totals.total.minorUnits),
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error, "notes_pkey")) {
        return { status: "idTaken" };
      }
      if (isUniqueViolation(error, "notes_series_number_unique")) {
        return {
          status: "duplicateNumber",
          detail: `series ${note.seriesId ?? "none"} already has number ${String(note.number)}`,
        };
      }
      throw error;
    }
    for (let position = 0; position < note.lines.length; position += 1) {
      const line = note.lines[position];
      if (line === undefined) continue;
      await this.#session.query(
        `insert into billing.note_lines
           (company_id, note_id, invoice_id, invoice_line_id, position, source_total_minor,
            amount_minor, net_minor, taxes_minor, snapshot, taxes)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb)`,
        [
          companyId,
          note.id,
          note.sourceInvoiceId,
          line.invoiceLineId,
          position,
          encodeMinorUnits(line.sourceLineTotal.minorUnits),
          encodeMinorUnits(line.amount.minorUnits),
          encodeMinorUnits(line.net.minorUnits),
          encodeMinorUnits(line.totalTax.minorUnits),
          encodeNoteSnapshot(line),
          encodeNoteTaxes(line),
        ],
      );
    }
    return { status: "inserted" };
  }

  async findById(id: string): Promise<NoteEntity | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<NoteRow>(
      `select ${NOTE_COLUMNS} from billing.notes where id = $1`,
      [id],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const lines = await this.#loadLines([row.id]);
    return mapNote(row, lines.get(row.id) ?? []);
  }

  async list(
    filter: NoteFilter,
    after: string | null,
    limit: number,
  ): Promise<readonly NoteEntity[]> {
    this.#session.requireScope();
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (after !== null) {
      values.push(after);
      conditions.push(`id > $${String(values.length)}`);
    }
    if (filter.kind !== undefined) {
      values.push(filter.kind);
      conditions.push(`kind = $${String(values.length)}`);
    }
    if (filter.direction !== undefined) {
      values.push(filter.direction);
      conditions.push(`direction = $${String(values.length)}`);
    }
    if (filter.sourceInvoiceId !== undefined) {
      values.push(filter.sourceInvoiceId);
      conditions.push(`source_invoice_id = $${String(values.length)}`);
    }
    values.push(limit);
    const where = conditions.length === 0 ? "" : `where ${conditions.join(" and ")}`;
    const { rows } = await this.#session.query<NoteRow>(
      `select ${NOTE_COLUMNS} from billing.notes
       ${where}
       order by id asc
       limit $${String(values.length)}`,
      values,
    );
    if (rows.length === 0) return [];
    const lines = await this.#loadLines(rows.map((row) => row.id));
    return rows.map((row) => mapNote(row, lines.get(row.id) ?? []));
  }

  async #loadLines(ids: readonly string[]): Promise<Map<string, NoteEntity["lines"][number][]>> {
    const { rows } = await this.#session.query<NoteLineRow>(
      `select note_id, invoice_line_id, source_total_minor::text as source_total_minor,
              amount_minor::text as amount_minor, net_minor::text as net_minor,
              taxes_minor::text as taxes_minor, snapshot, taxes
         from billing.note_lines
        where note_id = any($1::text[])
        order by note_id asc, position asc`,
      [ids],
    );
    const grouped = new Map<string, NoteEntity["lines"][number][]>();
    for (const row of rows) {
      const line = mapNoteLine(row);
      const list = grouped.get(row.note_id);
      if (list === undefined) grouped.set(row.note_id, [line]);
      else list.push(line);
    }
    return grouped;
  }
}

function mapNote(row: NoteRow, lines: readonly NoteEntity["lines"][number][]): NoteEntity {
  if (lines.length === 0) {
    throw BillingPostgresError.invalidRow(`note ${row.id} has no lines`);
  }
  if (row.kind !== "credit" && row.kind !== "debit") {
    throw BillingPostgresError.invalidStoredValue("notes.kind", "unsupported kind");
  }
  const kind: NoteKind = row.kind;
  const props = {
    id: row.id,
    direction: decodeDirection(row.direction),
    sourceInvoiceId: row.source_invoice_id,
    status: "issued" as const,
    counterparty: decodeParty(row.counterparty),
    currency: decodeCurrency(row.currency_code, row.currency_scale),
    pricesIncludeTaxes: row.prices_include_taxes,
    issuerSnapshot: decodeIssuerSnapshot(row.issuer_snapshot),
    supplierVoucher: decodeSupplierVoucher(row.supplier_voucher),
    seriesId: row.series_id,
    number: row.number,
    issuedAt: decodeDate(row.issued_at, "notes.issued_at"),
    accountingDate: row.accounting_date,
    reason: row.reason,
    actorId: row.actor_id,
    returnId: row.return_id,
    lines,
  };
  return kind === "credit" ? new CreditNote(props) : new DebitNote(props);
}

function decodeDate(value: unknown, field: string): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return new Date(value.getTime());
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  throw BillingPostgresError.invalidStoredValue(field, "invalid timestamp");
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { readonly code?: unknown }).code;
  const name = (error as { readonly constraint?: unknown }).constraint;
  return code === "23505" && name === constraint;
}
