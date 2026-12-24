import type { Currency, ExchangeRate, Money } from "@pazos-dev/money";

import type {
  AccountingAccounts,
  PostingDocumentKind,
  PostingJobStatus,
  PostingJobLine,
  PostingRole,
  PostingSide,
} from "../../domain/index.js";

export interface SetAccountingMappingDto {
  readonly ledgerId: string;
  readonly journalId: string;
  readonly accounts: AccountingAccounts;
}

export interface AccountingMappingDto {
  readonly ledgerId: string;
  readonly journalId: string;
  readonly accounts: AccountingAccounts;
}

export interface PostingJobLineDto {
  readonly role: PostingRole;
  readonly side: PostingSide;
  readonly amount: Money;
  readonly description: string | null;
}

export interface PostingJobDto {
  readonly factId: string;
  readonly documentId: string;
  readonly documentKind: PostingDocumentKind;
  readonly status: PostingJobStatus;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly entryId: string | null;
  readonly accountingDate: string;
  readonly currency: Currency;
  readonly rates: readonly ExchangeRate[];
  readonly description: string;
  readonly lines: readonly PostingJobLineDto[];
}

export interface ListPostingJobsQuery {
  readonly limit: number;
  readonly after?: string | null | undefined;
  readonly status?: PostingJobStatus | undefined;
  readonly documentKind?: PostingDocumentKind | undefined;
  readonly documentId?: string | undefined;
}

export interface PostingDispatchLineDto {
  readonly lineId: string;
  readonly accountId: string;
  readonly side: PostingSide;
  readonly amount: Money;
  readonly description?: string | undefined;
}

export interface PostingDispatchDto {
  readonly entryId: string;
  readonly idempotencyKey: string;
  readonly ledgerId: string;
  readonly journalId: string;
  readonly accountingDate: string;
  readonly description: string;
  readonly lines: readonly PostingDispatchLineDto[];
  readonly rates?: readonly ExchangeRate[] | undefined;
}

export function toPostingJobLineDto(line: PostingJobLine): PostingJobLineDto {
  return Object.freeze({
    role: line.role,
    side: line.side,
    amount: line.amount,
    description: line.description,
  });
}

export type { Money };
