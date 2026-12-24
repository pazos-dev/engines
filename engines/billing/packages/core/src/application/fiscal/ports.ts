import type { Currency, Decimal, Money } from "@pazos-dev/money";
import type { CompanyScope } from "../../domain/shared/index.js";
import type {
  CommercialLineKind,
  DocumentSeriesNumbering,
  FiscalDocumentKind,
  FiscalEvidence,
  FiscalOperation,
  FiscalOperationStatus,
  FiscalSetting,
  Invoice,
  Note,
  PurchaseTaxTreatment,
  TaxApplicationStatus,
} from "../../domain/index.js";

export interface FiscalIssueTax {
  readonly status: TaxApplicationStatus;
  readonly taxDefinitionId: string;
  readonly code: string;
  readonly name: string;
  readonly rate: Decimal;
  readonly purchaseTreatment: PurchaseTaxTreatment;
  readonly base: Money;
  readonly amount: Money;
}

export interface FiscalIssueLine {
  readonly lineId: string;
  readonly kind: CommercialLineKind;
  readonly sellableId: string | null;
  readonly description: string | null;
  readonly quantity: Decimal | null;
  readonly net: Money;
  readonly taxes: readonly FiscalIssueTax[];
  readonly totalTax: Money;
  readonly total: Money;
}

export interface FiscalIssueParty {
  readonly partyId: string;
  readonly name: string;
  readonly taxId: string | null;
  readonly taxCondition: string | null;
  readonly address: string | null;
}

export interface FiscalIssueTotals {
  readonly net: Money;
  readonly taxes: Money;
  readonly total: Money;
}

export interface FiscalSeriesInfo {
  readonly seriesId: string | null;
  readonly seriesCode: string | null;
  readonly numbering: DocumentSeriesNumbering | null;
}

export interface FiscalIssueRequest {
  readonly payloadVersion: 1;
  readonly operationId: string;
  readonly documentId: string;
  readonly documentKind: FiscalDocumentKind;
  readonly seriesId: string | null;
  readonly seriesCode: string | null;
  readonly numbering: DocumentSeriesNumbering | null;
  readonly number: number | null;
  readonly issuedAt: string;
  readonly accountingDate: string;
  readonly currency: Currency;
  readonly party: FiscalIssueParty;
  readonly issuerSnapshot: Readonly<Record<string, unknown>>;
  readonly totals: FiscalIssueTotals;
  readonly lines: readonly FiscalIssueLine[];
}

export type FiscalIssueResult =
  | {
      readonly status: "authorized";
      readonly authorizationCode: string;
      readonly authorizedAt: Date;
      readonly number?: number | undefined;
      readonly evidence?: FiscalEvidence | undefined;
    }
  | {
      readonly status: "rejected";
      readonly reason: string;
      readonly code?: string | undefined;
      readonly evidence?: FiscalEvidence | undefined;
    }
  | { readonly status: "pending" };

/** Contrato del adaptador fiscal externo: idempotente por operationId, timeout es pending. */
export interface FiscalPort {
  requestIssue(request: FiscalIssueRequest): Promise<FiscalIssueResult>;
  query(operationId: string): Promise<FiscalIssueResult>;
}

export interface FiscalOperationFilter {
  readonly status?: FiscalOperationStatus | undefined;
  readonly documentKind?: FiscalDocumentKind | undefined;
}

export type FiscalOperationInsertion =
  { readonly status: "inserted" } | { readonly status: "idTaken" };

export type FiscalOperationTransition = "updated" | "notFound" | "statusConflict";

export interface FiscalOperationReader {
  findById(documentId: string): Promise<FiscalOperation | null>;
  list(
    filter: FiscalOperationFilter,
    after: string | null,
    limit: number,
  ): Promise<readonly FiscalOperation[]>;
}

export interface FiscalOperationWriter {
  insert(operation: FiscalOperation): Promise<FiscalOperationInsertion>;
  transition(
    operationId: string,
    expectedStatus: FiscalOperationStatus,
    operation: FiscalOperation,
  ): Promise<FiscalOperationTransition>;
}

export interface FiscalSettingReader {
  find(documentKind: FiscalDocumentKind): Promise<FiscalSetting | null>;
  list(): Promise<readonly FiscalSetting[]>;
}

export interface FiscalSettingWriter {
  set(setting: FiscalSetting): Promise<void>;
}

export interface FiscalDocumentState {
  readonly documentId: string;
  readonly documentKind: FiscalDocumentKind;
  readonly seriesId: string | null;
  readonly seriesCode: string | null;
  readonly numbering: DocumentSeriesNumbering | null;
  readonly number: number | null;
}

export type FiscalNumberCompletion =
  "completed" | "notFound" | "alreadyNumbered" | "notExternal" | "duplicateNumber";

export interface FiscalDocumentNumberStore {
  read(documentId: string, documentKind: FiscalDocumentKind): Promise<FiscalDocumentState | null>;
  completeExternalNumber(
    documentId: string,
    documentKind: FiscalDocumentKind,
    number: number,
  ): Promise<FiscalNumberCompletion>;
}

export interface FiscalInvoiceSourceReader {
  findById(id: string): Promise<Invoice | null>;
}

export interface FiscalNoteSourceReader {
  findById(id: string): Promise<Note | null>;
}

export interface FiscalDocumentRegistrar {
  readonly settings: FiscalSettingReader;
  readonly operations: FiscalOperationWriter;
}

export interface FiscalWorkerContext {
  readonly reader: FiscalOperationReader;
  readonly writer: FiscalOperationWriter;
  readonly documents: FiscalDocumentNumberStore;
  readonly invoices: FiscalInvoiceSourceReader;
  readonly notes: FiscalNoteSourceReader;
  readonly port: FiscalPort;
}

export type { CompanyScope };
