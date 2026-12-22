import type {
  AccountingMapping,
  PostingDocumentKind,
  PostingJob,
  PostingJobStatus,
} from "../../domain/index.js";

export interface PostingJobFilter {
  readonly status?: PostingJobStatus | undefined;
  readonly documentKind?: PostingDocumentKind | undefined;
  readonly documentId?: string | undefined;
}

export type PostingJobInsertion = { readonly status: "inserted" } | { readonly status: "idTaken" };

export type PostingJobTransition = "updated" | "notFound" | "statusConflict";

/** Lectura de trabajos contables por la empresa del ambito; la ausencia es null. */
export interface PostingJobReader {
  findById(factId: string): Promise<PostingJob | null>;
  list(
    filter: PostingJobFilter,
    after: string | null,
    limit: number,
  ): Promise<readonly PostingJob[]>;
}

/** Alta atomica en la emision y transiciones condicionales por estado del trabajo. */
export interface PostingJobWriter {
  insert(job: PostingJob): Promise<PostingJobInsertion>;
  transition(
    factId: string,
    expectedStatus: PostingJobStatus,
    job: PostingJob,
  ): Promise<PostingJobTransition>;
}

export interface AccountingMappingReader {
  get(): Promise<AccountingMapping | null>;
}

export interface AccountingMappingWriter {
  set(mapping: AccountingMapping): Promise<void>;
}
