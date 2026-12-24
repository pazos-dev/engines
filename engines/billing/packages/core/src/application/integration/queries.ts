import { IntegrationError, POSTING_DOCUMENT_KINDS } from "../../domain/index.js";
import type { PostingDocumentKind, PostingJobStatus } from "../../domain/index.js";
import { PaginationRules } from "../shared/pagination/rules.js";
import type { KeysetPage } from "../shared/pagination/page.js";
import type {
  ListPostingJobsQuery,
  PostingDispatchDto,
  PostingDispatchLineDto,
  PostingJobDto,
} from "./dto.js";
import { toPostingJobDto } from "./mappers.js";
import { postingAccountingKey } from "./posting-outbox.js";
import type { AccountingMappingReader, PostingJobFilter, PostingJobReader } from "./ports.js";

const STATUSES: readonly PostingJobStatus[] = ["pending", "posted", "failed"];

/** Consultas CQRS de PostingJob, dispatch contable y listado keyset por empresa. */
export class IntegrationQueries {
  private constructor() {}

  static async getPostingJob(
    reader: PostingJobReader,
    rawFactId: string,
  ): Promise<PostingJobDto | null> {
    const factId = requireFactId(rawFactId);
    const job = await reader.findById(factId);
    return job === null ? null : toPostingJobDto(job);
  }

  static async getPostingDispatch(
    reader: PostingJobReader,
    mappings: AccountingMappingReader,
    rawFactId: string,
  ): Promise<PostingDispatchDto | null> {
    const factId = requireFactId(rawFactId);
    const job = await reader.findById(factId);
    if (job === null) return null;
    const mapping = await mappings.get();
    if (mapping === null) {
      throw IntegrationError.accountingMappingIncomplete(
        `posting job ${factId} has no accounting mapping in this company`,
      );
    }
    const lines: PostingDispatchLineDto[] = job.lines.map((line, index) => {
      const accountId = mapping.accountFor(line.role);
      if (accountId === null) {
        throw IntegrationError.accountingMappingIncomplete(
          `accounting mapping has no account for role ${line.role}`,
        );
      }
      return Object.freeze({
        lineId: `${job.factId}:${String(index + 1)}`,
        accountId,
        side: line.side,
        amount: line.amount,
        ...(line.description === null ? {} : { description: line.description }),
      });
    });
    return Object.freeze({
      entryId: job.factId,
      idempotencyKey: postingAccountingKey(job.factId),
      ledgerId: mapping.ledgerId,
      journalId: mapping.journalId,
      accountingDate: job.accountingDate,
      description: job.description,
      lines: Object.freeze(lines),
      ...(job.rates.length === 0 ? {} : { rates: Object.freeze([...job.rates]) }),
    });
  }

  static async listPostingJobs(
    reader: PostingJobReader,
    query: ListPostingJobsQuery,
  ): Promise<KeysetPage<PostingJobDto>> {
    const limit = PaginationRules.limit(query.limit);
    const after = PaginationRules.cursor(query.after);
    const filter = postingFilter(query);
    const found = await reader.list(filter, after, limit + 1);
    const hasMore = found.length > limit;
    const visible = hasMore ? found.slice(0, limit) : found;
    const last = visible[visible.length - 1];
    return Object.freeze({
      items: Object.freeze(visible.map(toPostingJobDto)),
      nextCursor: hasMore && last !== undefined ? last.factId : null,
    });
  }
}

function postingFilter(query: ListPostingJobsQuery): PostingJobFilter {
  if (query.status !== undefined && !STATUSES.includes(query.status)) {
    throw IntegrationError.invalidStatus(query.status);
  }
  if (
    query.documentKind !== undefined &&
    !POSTING_DOCUMENT_KINDS.includes(query.documentKind as PostingDocumentKind)
  ) {
    throw IntegrationError.invalidDocumentKind(query.documentKind);
  }
  const documentId = optionalText(query.documentId, "documentId");
  return {
    ...(query.status === undefined ? {} : { status: query.status }),
    ...(query.documentKind === undefined ? {} : { documentKind: query.documentKind }),
    ...(documentId === null ? {} : { documentId }),
  };
}

function optionalText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw IntegrationError.invalidJob(`${field} must be a non-empty string when present`);
  }
  return value.trim();
}

function requireFactId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw IntegrationError.invalidFactId();
  }
  return value.trim();
}
