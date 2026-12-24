import type { Currency, Money } from "@pazos-dev/money";

import type {
  CreditNote,
  DebitNote,
  DocumentSeries,
  DocumentType,
  Invoice,
  InvoiceDirection,
  InvoiceStatus,
  Note,
  NoteCreditState,
  NoteKind,
  RoundingPolicySetting,
  SourceLineRef,
  SourceLineUsage,
  TaxDefinition,
} from "../../domain/index.js";
import type { ReturnReader } from "../fulfillment/index.js";
import type { FiscalOperationWriter, FiscalSettingReader } from "../fiscal/index.js";
import type { PostingJobWriter } from "../integration/index.js";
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
  readonly postingJobs: PostingJobWriter;
  readonly fiscalSettings: FiscalSettingReader;
  readonly fiscalOperations: FiscalOperationWriter;
  readonly clock: Clock;
}

export interface NoteFilter {
  readonly kind?: NoteKind | undefined;
  readonly direction?: InvoiceDirection | undefined;
  readonly sourceInvoiceId?: string | undefined;
}

export type NoteInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "idTaken" }
  | { readonly status: "duplicateNumber"; readonly detail: string };

export interface NoteReader {
  findById(id: string): Promise<Note | null>;
  list(filter: NoteFilter, after: string | null, limit: number): Promise<readonly Note[]>;
}

export interface NoteWriter {
  insert(note: CreditNote | DebitNote): Promise<NoteInsertion>;
}

export interface CreditAccumulatorSeed {
  readonly invoiceId: string;
  readonly invoiceLineId: string;
  readonly currency: CreditNote["currency"];
  readonly eligible: Money;
}

export interface CreditLineState extends NoteCreditState {
  readonly invoiceId: string;
  readonly invoiceLineId: string;
  readonly currency: CreditNote["currency"];
  readonly eligible: Money;
}

export interface CreditAccumulatorStore {
  lock(seeds: readonly CreditAccumulatorSeed[]): Promise<readonly CreditLineState[]>;
  save(states: readonly CreditLineState[]): Promise<void>;
}

export interface NoteIssuanceContext {
  readonly invoices: InvoiceReader;
  readonly notes: NoteReader;
  readonly noteWriter: NoteWriter;
  readonly series: DocumentSeriesReader;
  readonly numbering: DocumentSeriesNumberingStore;
  readonly creditAccumulator: CreditAccumulatorStore;
  readonly obligations: ObligationWriter;
  readonly outbox: OutboxStore;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
  readonly returns: ReturnReader;
  readonly postingJobs: PostingJobWriter;
  readonly fiscalSettings: FiscalSettingReader;
  readonly fiscalOperations: FiscalOperationWriter;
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
