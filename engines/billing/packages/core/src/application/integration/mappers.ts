import type { AccountingMapping, PostingJob } from "../../domain/index.js";
import { toPostingJobLineDto } from "./dto.js";
import type { AccountingMappingDto, PostingJobDto } from "./dto.js";

export function toPostingJobDto(job: PostingJob): PostingJobDto {
  return Object.freeze({
    factId: job.factId,
    documentId: job.documentId,
    documentKind: job.documentKind,
    status: job.status,
    attempts: job.attempts,
    lastError: job.lastError,
    entryId: job.entryId,
    accountingDate: job.accountingDate,
    currency: job.currency,
    rates: Object.freeze([...job.rates]),
    description: job.description,
    lines: Object.freeze(job.lines.map(toPostingJobLineDto)),
  });
}

export function toAccountingMappingDto(mapping: AccountingMapping): AccountingMappingDto {
  return Object.freeze({
    ledgerId: mapping.ledgerId,
    journalId: mapping.journalId,
    accounts: mapping.accounts,
  });
}
