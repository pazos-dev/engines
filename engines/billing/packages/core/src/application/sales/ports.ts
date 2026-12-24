import type {
  Quote,
  QuoteDirection,
  QuoteStatus,
  Sale,
  SaleStatus,
} from "../../domain/sales/index.js";

export interface QuoteFilter {
  readonly direction?: QuoteDirection | undefined;
  readonly status?: QuoteStatus | undefined;
  readonly partyId?: string | undefined;
}

export interface SaleFilter {
  readonly status?: SaleStatus | undefined;
  readonly partyId?: string | undefined;
}

export type RevisionUpdateOutcome = "updated" | "revisionConflict" | "notFound";

export type SaleInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "idTaken" }
  | { readonly status: "quoteAlreadyConverted"; readonly saleId: string };

/** Lectura de presupuestos; la ausencia es null y RLS acota la empresa del ambito activo. */
export interface QuoteReader {
  findById(id: string): Promise<Quote | null>;
  list(filter: QuoteFilter, after: string | null, limit: number): Promise<readonly Quote[]>;
  findRevision(id: string, revision: number): Promise<Quote | null>;
  listRevisions(id: string): Promise<readonly Quote[]>;
}

/** Escritura de presupuestos con revision optimista y archivo de snapshots historicos. */
export interface QuoteWriter {
  insert(quote: Quote): Promise<void>;
  update(quote: Quote, expectedRevision: number): Promise<RevisionUpdateOutcome>;
  archiveRevision(quote: Quote): Promise<void>;
}

/** Lectura de ventas; la ausencia es null y RLS acota la empresa del ambito activo. */
export interface SaleReader {
  findById(id: string): Promise<Sale | null>;
  findByQuoteId(quoteId: string): Promise<Sale | null>;
  list(filter: SaleFilter, after: string | null, limit: number): Promise<readonly Sale[]>;
}

/** Escritura de ventas con revision optimista y unicidad parcial por presupuesto. */
export interface SaleWriter {
  insert(sale: Sale): Promise<SaleInsertion>;
  update(sale: Sale, expectedRevision: number): Promise<RevisionUpdateOutcome>;
}
