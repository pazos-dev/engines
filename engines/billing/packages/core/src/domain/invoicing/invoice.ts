import { Currency } from "@pazos-dev/money";
import type { Money } from "@pazos-dev/money";

import { PartySnapshot } from "../sales/index.js";
import { InvoiceError } from "./invoice-errors.js";
import { addInvoiceMoney, zeroInvoiceMoney } from "./invoice-money.js";
import { InvoiceLine } from "./invoice-line.js";
import { IssuerSnapshot, type IssuerSnapshotValue } from "./value-objects/issuer-snapshot.js";
import {
  SupplierVoucher,
  type SupplierVoucherIdentity,
  type SupplierVoucherInput,
} from "./value-objects/supplier-voucher.js";

export type InvoiceDirection = "sale" | "purchase";
export type InvoiceStatus = "draft";

export interface InvoiceTotals {
  readonly lineDiscounts: Money;
  readonly globalDiscounts: Money;
  readonly net: Money;
  readonly taxes: Money;
  readonly total: Money;
}

export interface InvoiceProps {
  readonly id: string;
  readonly direction: InvoiceDirection;
  readonly status?: InvoiceStatus | undefined;
  readonly revision?: number | undefined;
  readonly counterparty: PartySnapshot;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly issuerSnapshot: IssuerSnapshot | IssuerSnapshotValue;
  readonly seriesId?: string | null | undefined;
  readonly supplierVoucher?: SupplierVoucher | SupplierVoucherInput | null | undefined;
  readonly lines: readonly InvoiceLine[];
}

export interface InvoiceTerms {
  readonly counterparty: PartySnapshot;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly issuerSnapshot: IssuerSnapshot | IssuerSnapshotValue;
  readonly seriesId?: string | null | undefined;
  readonly supplierVoucher?: SupplierVoucher | SupplierVoucherInput | null | undefined;
  readonly lines: readonly InvoiceLine[];
}

/** Borrador de factura inmutable; conserva fuentes imputadas, snapshot del emisor y revision. */
export class Invoice {
  readonly id: string;
  readonly direction: InvoiceDirection;
  readonly status: InvoiceStatus;
  readonly revision: number;
  readonly counterparty: PartySnapshot;
  readonly currency: Currency;
  readonly pricesIncludeTaxes: boolean;
  readonly issuerSnapshot: IssuerSnapshot;
  readonly seriesId: string | null;
  readonly supplierVoucher: SupplierVoucher | null;
  readonly lines: readonly InvoiceLine[];
  readonly totals: InvoiceTotals;

  constructor(props: InvoiceProps) {
    if (typeof props !== "object" || props === null) {
      throw InvoiceError.invalidId();
    }
    if (typeof props.id !== "string" || props.id.trim() === "") {
      throw InvoiceError.invalidId();
    }
    this.id = props.id.trim();
    if (props.direction !== "sale" && props.direction !== "purchase") {
      throw InvoiceError.invalidDirection();
    }
    this.direction = props.direction;
    const status = props.status ?? "draft";
    if (status !== "draft") {
      throw InvoiceError.invalidStatus();
    }
    this.status = status;
    const revision = props.revision ?? 1;
    if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) {
      throw InvoiceError.invalidRevision();
    }
    this.revision = revision;
    if (!(props.counterparty instanceof PartySnapshot)) {
      throw InvoiceError.invalidCounterparty();
    }
    this.counterparty = props.counterparty;
    if (!(props.currency instanceof Currency)) {
      throw InvoiceError.invalidCurrency();
    }
    this.currency = props.currency;
    if (typeof props.pricesIncludeTaxes !== "boolean") {
      throw InvoiceError.invalidPricesIncludeTaxes();
    }
    this.pricesIncludeTaxes = props.pricesIncludeTaxes;
    this.issuerSnapshot =
      props.issuerSnapshot instanceof IssuerSnapshot
        ? props.issuerSnapshot
        : new IssuerSnapshot(props.issuerSnapshot);
    this.seriesId = normalizeSeriesId(props.seriesId);
    this.supplierVoucher = normalizeSupplierVoucher(props.supplierVoucher, this.direction);
    if (!Array.isArray(props.lines) || props.lines.length === 0) {
      throw InvoiceError.invalidLines("an invoice needs at least one line");
    }
    const lineIds = new Set<string>();
    const expectedSourceType = this.direction;
    for (const line of props.lines) {
      if (!(line instanceof InvoiceLine)) {
        throw InvoiceError.invalidLine("each line must be an InvoiceLine");
      }
      if (lineIds.has(line.lineId)) {
        throw InvoiceError.duplicateLineId(line.lineId);
      }
      lineIds.add(line.lineId);
      for (const source of line.sources) {
        if (source.sourceType !== expectedSourceType) {
          throw InvoiceError.sourceDirectionMismatch(
            `${this.direction} invoice cannot source ${source.sourceType} ${source.sourceId}`,
          );
        }
        if (!source.currency.equals(this.currency)) {
          throw InvoiceError.consolidationCurrencyMismatch(
            `source ${source.sourceId} uses ${source.currency.code}, invoice uses ${this.currency.code}`,
          );
        }
      }
      if (!line.snapshot.price.applied.currency.equals(this.currency)) {
        throw InvoiceError.invalidCurrency(
          `invoice line ${line.lineId} price snapshot uses another currency`,
        );
      }
    }
    this.lines = Object.freeze([...props.lines]);
    this.totals = buildTotals(this.lines, this.currency);
    Object.freeze(this);
  }

  update(expectedRevision: number, terms: InvoiceTerms): Invoice {
    if (
      typeof expectedRevision !== "number" ||
      !Number.isInteger(expectedRevision) ||
      expectedRevision < 1 ||
      expectedRevision !== this.revision
    ) {
      throw InvoiceError.revisionConflict(this.id, expectedRevision);
    }
    if (this.status !== "draft") {
      throw InvoiceError.invalidStatus();
    }
    return new Invoice({
      id: this.id,
      direction: this.direction,
      status: "draft",
      revision: this.revision + 1,
      counterparty: terms.counterparty,
      currency: terms.currency,
      pricesIncludeTaxes: terms.pricesIncludeTaxes,
      issuerSnapshot: terms.issuerSnapshot,
      seriesId: terms.seriesId,
      supplierVoucher: terms.supplierVoucher,
      lines: terms.lines,
    });
  }

  supplierVoucherIdentity(): SupplierVoucherIdentity | null {
    if (this.supplierVoucher === null) return null;
    return Object.freeze({
      partyId: this.counterparty.partyId,
      typeCode: this.supplierVoucher.typeCode,
      series: this.supplierVoucher.series,
      number: this.supplierVoucher.number,
    });
  }
}

function normalizeSeriesId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw InvoiceError.invalidSeriesId();
  }
  return value.trim();
}

function normalizeSupplierVoucher(
  value: unknown,
  direction: InvoiceDirection,
): SupplierVoucher | null {
  if (value === undefined || value === null) {
    if (direction === "purchase") {
      throw InvoiceError.supplierVoucherRequired();
    }
    return null;
  }
  if (direction === "sale") {
    throw InvoiceError.unexpectedSupplierVoucher();
  }
  return value instanceof SupplierVoucher ? value : new SupplierVoucher(value);
}

function buildTotals(lines: readonly InvoiceLine[], currency: Currency): InvoiceTotals {
  let lineDiscounts = zeroInvoiceMoney(currency);
  let globalDiscounts = zeroInvoiceMoney(currency);
  let net = zeroInvoiceMoney(currency);
  let taxes = zeroInvoiceMoney(currency);
  let total = zeroInvoiceMoney(currency);
  for (const line of lines) {
    lineDiscounts = addInvoiceMoney(lineDiscounts, line.lineDiscount, "lineDiscounts");
    globalDiscounts = addInvoiceMoney(globalDiscounts, line.globalDiscount, "globalDiscounts");
    net = addInvoiceMoney(net, line.net, "net");
    taxes = addInvoiceMoney(taxes, line.totalTax, "taxes");
    total = addInvoiceMoney(total, line.total, "total");
  }
  return Object.freeze({ lineDiscounts, globalDiscounts, net, taxes, total });
}
