import type { Purchase, PurchaseStatus } from "../../domain/purchases/index.js";
import type { RevisionUpdateOutcome } from "../sales/index.js";

export interface PurchaseFilter {
  readonly status?: PurchaseStatus | undefined;
  readonly partyId?: string | undefined;
}

export type PurchaseInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "idTaken" }
  | { readonly status: "quoteAlreadyConverted"; readonly purchaseId: string };

/** Lectura de compras; la ausencia es null y RLS acota la empresa del ambito activo. */
export interface PurchaseReader {
  findById(id: string): Promise<Purchase | null>;
  findByQuoteId(quoteId: string): Promise<Purchase | null>;
  list(filter: PurchaseFilter, after: string | null, limit: number): Promise<readonly Purchase[]>;
}

/** Escritura de compras con revision optimista y unicidad parcial por presupuesto. */
export interface PurchaseWriter {
  insert(purchase: Purchase): Promise<PurchaseInsertion>;
  update(purchase: Purchase, expectedRevision: number): Promise<RevisionUpdateOutcome>;
}
