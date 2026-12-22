import type { Currency } from "@pazos-dev/money";

import type {
  DocumentSeries,
  DocumentType,
  Invoice,
  InvoiceDirection,
  InvoiceStatus,
  RoundingPolicySetting,
  SourceLineRef,
  SourceLineUsage,
  TaxDefinition,
} from "../../domain/index.js";
import type { ObligationWriter } from "../obligations/index.js";
import type { PurchaseReader } from "../purchases/index.js";
import type { SaleReader } from "../sales/index.js";
import type { Clock } from "../shared/clock/index.js";
import type { IdempotencyStore } from "../shared/idempotency/index.js";
import type { OutboxStore } from "../shared/outbox/index.js";

/** Definiciones tributarias de la empresa del ambito activo; solo se agregan versiones. */
export interface TaxDefinitionStore {
  register(definition: TaxDefinition): Promise<void>;
  list(): Promise<readonly TaxDefinition[]>;
  findValidByCode(code: string, at: Date): Promise<TaxDefinition | null>;
  findValidAt(at: Date): Promise<readonly TaxDefinition[]>;
}

/** Politica de redondeo configurada por tipo de documento en la empresa del ambito activo. */
export interface RoundingPolicyStore {
  set(setting: RoundingPolicySetting): Promise<void>;
  find(documentType: string): Promise<RoundingPolicySetting | null>;
  list(): Promise<readonly RoundingPolicySetting[]>;
}

export interface InvoiceFilter {
  readonly status?: InvoiceStatus | undefined;
  readonly direction?: InvoiceDirection | undefined;
  readonly partyId?: string | undefined;
}

export type InvoiceInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "idTaken" }
  | { readonly status: "duplicateSupplierVoucher" };

export type InvoiceUpdateOutcome =
  "updated" | "revisionConflict" | "notFound" | "duplicateSupplierVoucher" | "alreadyIssued";

export type InvoiceIssueOutcome = "issued" | "notFound" | "alreadyIssued";

/** Lectura de facturas por empresa del ambito; la ausencia es null. */
export interface InvoiceReader {
  findById(id: string): Promise<Invoice | null>;
  list(filter: InvoiceFilter, after: string | null, limit: number): Promise<readonly Invoice[]>;
}

/** Escritura de borradores de factura con revision optimista y unicidad de comprobante proveedor. */
export interface InvoiceWriter {
  insert(invoice: Invoice): Promise<InvoiceInsertion>;
  update(invoice: Invoice, expectedRevision: number): Promise<InvoiceUpdateOutcome>;
  issue(invoice: Invoice): Promise<InvoiceIssueOutcome>;
}

/** Puertos necesarios para emitir una factura en una unica unidad de trabajo. */
export interface InvoiceIssuanceContext {
  readonly invoices: InvoiceReader;
  readonly invoiceWriter: InvoiceWriter;
  readonly sales: SaleReader;
  readonly purchases: PurchaseReader;
  readonly series: DocumentSeriesReader;
  readonly numbering: DocumentSeriesNumberingStore;
  readonly usage: SourceUsageStore;
  readonly obligations: ObligationWriter;
  readonly idempotency: IdempotencyStore;
  readonly outbox: OutboxStore;
  readonly clock: Clock;
}

export type DocumentSeriesInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "idTaken" }
  | { readonly status: "codeTaken" };

export type DocumentSeriesUpdateOutcome = "updated" | "notFound";

/** Lectura de series documentales configuradas por empresa. */
export interface DocumentSeriesReader {
  findById(id: string): Promise<DocumentSeries | null>;
  list(): Promise<readonly DocumentSeries[]>;
}

/** Alta y activacion de series documentales. */
export interface DocumentSeriesWriter {
  insert(series: DocumentSeries): Promise<DocumentSeriesInsertion>;
  setActive(series: DocumentSeries): Promise<DocumentSeriesUpdateOutcome>;
}

/** Asignacion transaccional del siguiente numero de una serie interna. */
export interface DocumentSeriesNumberingStore {
  assignNextNumber(seriesId: string): Promise<number>;
}

export interface SourceUsageSeed extends SourceLineRef {
  readonly currency: Currency;
}

/** Consumo acumulado por linea de origen confirmada, con lectura y bloqueo determinista. */
export interface SourceUsageStore {
  read(refs: readonly SourceLineRef[]): Promise<readonly SourceLineUsage[]>;
  lock(seeds: readonly SourceUsageSeed[]): Promise<readonly SourceLineUsage[]>;
  save(usages: readonly SourceLineUsage[]): Promise<void>;
}

export type { DocumentType };
