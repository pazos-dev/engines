import { Currency } from "@pazos-dev/money";
import type { Money } from "@pazos-dev/money";

import { PartySnapshot } from "../sales/index.js";
import { isIsoDate } from "../shared/rules/iso-date.js";
import { NoteError } from "./note-errors.js";
import { NoteLine, addMoney, zeroMoney } from "./note-line.js";
import { IssuerSnapshot, type IssuerSnapshotValue } from "./value-objects/issuer-snapshot.js";
import { SupplierVoucher, type SupplierVoucherInput } from "./value-objects/supplier-voucher.js";
import type { InvoiceDirection } from "./invoice.js";

export type NoteKind = "credit" | "debit";
export type NoteStatus = "issued";

export interface NoteTotals {
  readonly net: Money;
  readonly taxes: Money;
  readonly total: Money;
}

export interface NoteProps {
  readonly id: string;
  readonly direction: InvoiceDirection;
  readonly sourceInvoiceId: string;
  readonly status?: NoteStatus | undefined;
  readonly counterparty: PartySnapshot;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly issuerSnapshot: IssuerSnapshot | IssuerSnapshotValue;
  readonly supplierVoucher?: SupplierVoucher | SupplierVoucherInput | null | undefined;
  readonly seriesId?: string | null | undefined;
  readonly number?: number | null | undefined;
  readonly issuedAt: Date;
  readonly accountingDate: string;
  readonly reason: string;
  readonly actorId: string;
  readonly returnId?: string | null | undefined;
  readonly lines: readonly NoteLine[];
}

export abstract class NoteDocument {
  readonly id: string;
  readonly kind: NoteKind;
  readonly direction: InvoiceDirection;
  readonly status: NoteStatus;
  readonly sourceInvoiceId: string;
  readonly counterparty: PartySnapshot;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly issuerSnapshot: IssuerSnapshot;
  readonly supplierVoucher: SupplierVoucher | null;
  readonly seriesId: string | null;
  readonly number: number | null;
  readonly issuedAt: Date;
  readonly accountingDate: string;
  readonly reason: string;
  readonly actorId: string;
  readonly returnId: string | null;
  readonly lines: readonly NoteLine[];
  readonly totals: NoteTotals;

  protected constructor(props: NoteProps, kind: NoteKind) {
    if (typeof props !== "object" || props === null) {
      throw NoteError.invalidId();
    }
    this.kind = kind;
    this.id = requireText(props.id, NoteError.invalidId);
    if (props.direction !== "sale" && props.direction !== "purchase") {
      throw NoteError.invalidDirection();
    }
    this.direction = props.direction;
    const status = props.status ?? "issued";
    if (status !== "issued") {
      throw NoteError.invalidStatus();
    }
    this.status = status;
    this.sourceInvoiceId = requireText(props.sourceInvoiceId, NoteError.invalidSourceInvoiceId);
    if (!(props.counterparty instanceof PartySnapshot)) {
      throw NoteError.invalidCounterparty();
    }
    this.counterparty = props.counterparty;
    if (!(props.currency instanceof Currency)) {
      throw NoteError.invalidCurrency();
    }
    this.currency = props.currency;
    if (typeof props.pricesIncludeTaxes !== "boolean") {
      throw NoteError.invalidPricesIncludeTaxes();
    }
    this.pricesIncludeTaxes = props.pricesIncludeTaxes;
    this.issuerSnapshot =
      props.issuerSnapshot instanceof IssuerSnapshot
        ? props.issuerSnapshot
        : new IssuerSnapshot(props.issuerSnapshot);
    this.supplierVoucher = normalizeSupplierVoucher(props.supplierVoucher, this.direction);
    this.seriesId = normalizeSeriesId(props.seriesId);
    this.number = normalizeNumber(props.number, this.seriesId);
    this.issuedAt = normalizeIssuedAt(props.issuedAt);
    if (!isIsoDate(props.accountingDate)) {
      throw NoteError.invalidDate("accountingDate");
    }
    this.accountingDate = props.accountingDate;
    this.reason = requireText(props.reason, NoteError.invalidReason);
    this.actorId = requireText(props.actorId, NoteError.invalidActor);
    this.returnId = normalizeReturnId(props.returnId);
    if (!Array.isArray(props.lines) || props.lines.length === 0) {
      throw NoteError.invalidLines("a note needs at least one line");
    }
    const seen = new Set<string>();
    for (const line of props.lines) {
      if (!(line instanceof NoteLine)) {
        throw NoteError.invalidLine("each line must be a NoteLine");
      }
      if (seen.has(line.invoiceLineId)) {
        throw NoteError.duplicateLine(line.invoiceLineId);
      }
      seen.add(line.invoiceLineId);
      if (!line.amount.currency.equals(this.currency)) {
        throw NoteError.invalidCurrency(`note line ${line.invoiceLineId} uses another currency`);
      }
    }
    this.lines = Object.freeze([...props.lines]);
    this.totals = buildTotals(this.lines, this.currency);
  }
}

/** Nota de credito emitida e inmutable: reduce el importe de la factura origen. */
export class CreditNote extends NoteDocument {
  override readonly kind = "credit" as const;

  constructor(props: NoteProps) {
    super(props, "credit");
    Object.freeze(this);
  }
}

/** Nota de debito emitida e inmutable: aumenta el importe con causa valida. */
export class DebitNote extends NoteDocument {
  override readonly kind = "debit" as const;

  constructor(props: NoteProps) {
    super(props, "debit");
    Object.freeze(this);
  }
}

export type Note = CreditNote | DebitNote;

function buildTotals(lines: readonly NoteLine[], currency: Currency): NoteTotals {
  let net = zeroMoney(currency);
  let taxes = zeroMoney(currency);
  let total = zeroMoney(currency);
  for (const line of lines) {
    net = addMoney(net, line.net, "net");
    taxes = addMoney(taxes, line.totalTax, "taxes");
    total = addMoney(total, line.total, "total");
  }
  const expected = addMoney(net, taxes, "total");
  if (!expected.equals(total)) {
    throw NoteError.invalidLines("note totals do not reconcile");
  }
  return Object.freeze({ net, taxes, total });
}

function requireText(value: unknown, create: () => NoteError): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw create();
  }
  return value.trim();
}

function normalizeSeriesId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw NoteError.invalidSeriesId();
  }
  return value.trim();
}

function normalizeNumber(value: unknown, seriesId: string | null): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 999_999_999) {
    throw NoteError.invalidNumber("note number must be an integer between 1 and 999999999");
  }
  if (seriesId === null) {
    throw NoteError.invalidNumber("an assigned number requires a series");
  }
  return value;
}

function normalizeIssuedAt(value: unknown): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw NoteError.invalidDate("issuedAt");
  }
  return new Date(value.getTime());
}

function normalizeReturnId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw NoteError.invalidReturnId();
  }
  return value.trim();
}

function normalizeSupplierVoucher(
  value: unknown,
  direction: InvoiceDirection,
): SupplierVoucher | null {
  if (value === undefined || value === null) {
    if (direction === "purchase") {
      throw NoteError.supplierVoucherRequired();
    }
    return null;
  }
  if (direction === "sale") {
    throw NoteError.unexpectedSupplierVoucher();
  }
  return value instanceof SupplierVoucher ? value : new SupplierVoucher(value);
}
