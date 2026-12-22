import { AccountingMapping, IntegrationError } from "../../domain/index.js";
import type { SetAccountingMappingDto } from "./dto.js";
import type { AccountingMappingDto, PostingJobDto } from "./dto.js";
import { toAccountingMappingDto, toPostingJobDto } from "./mappers.js";
import { buildPostingRequestedMessage } from "./posting-outbox.js";
import type { AccountingMappingWriter, PostingJobReader, PostingJobWriter } from "./ports.js";
import type { OutboxStore } from "../shared/outbox/index.js";

/** Comandos CQRS del mapeo contable, de las transiciones de PostingJob y su reintento. */
export class IntegrationCommands {
  private constructor() {}

  static async setAccountingMapping(
    writer: AccountingMappingWriter,
    dto: SetAccountingMappingDto,
  ): Promise<AccountingMappingDto> {
    if (typeof dto !== "object" || dto === null) {
      throw IntegrationError.invalidMapping("expected an object");
    }
    const mapping = new AccountingMapping({
      ledgerId: dto.ledgerId,
      journalId: dto.journalId,
      accounts: dto.accounts,
    });
    await writer.set(mapping);
    return toAccountingMappingDto(mapping);
  }

  static async recordPostingSuccess(
    reader: PostingJobReader,
    writer: PostingJobWriter,
    rawFactId: string,
    rawEntryId: string,
  ): Promise<PostingJobDto> {
    const factId = requireFactId(rawFactId);
    const entryId = requireEntryId(rawEntryId);
    const current = await reader.findById(factId);
    if (current === null) {
      throw IntegrationError.jobNotFound(factId);
    }
    if (current.status === "posted") {
      return toPostingJobDto(current.post(entryId));
    }
    const posted = current.post(entryId);
    const outcome = await writer.transition(factId, "pending", posted);
    if (outcome === "updated") {
      return toPostingJobDto(posted);
    }
    if (outcome === "notFound") {
      throw IntegrationError.jobNotFound(factId);
    }
    const latest = await reader.findById(factId);
    if (latest === null) {
      throw IntegrationError.jobNotFound(factId);
    }
    return toPostingJobDto(latest.post(entryId));
  }

  static async recordPostingFailure(
    reader: PostingJobReader,
    writer: PostingJobWriter,
    rawFactId: string,
    text: string,
  ): Promise<PostingJobDto> {
    const factId = requireFactId(rawFactId);
    const current = await reader.findById(factId);
    if (current === null) {
      throw IntegrationError.jobNotFound(factId);
    }
    const failed = current.fail(text);
    const outcome = await writer.transition(factId, "pending", failed);
    if (outcome === "updated") {
      return toPostingJobDto(failed);
    }
    if (outcome === "notFound") {
      throw IntegrationError.jobNotFound(factId);
    }
    const latest = await reader.findById(factId);
    if (latest === null) {
      throw IntegrationError.jobNotFound(factId);
    }
    return toPostingJobDto(latest.fail(text));
  }

  static async retryPosting(
    reader: PostingJobReader,
    writer: PostingJobWriter,
    outbox: OutboxStore,
    rawFactId: string,
  ): Promise<PostingJobDto> {
    const factId = requireFactId(rawFactId);
    for (;;) {
      const current = await reader.findById(factId);
      if (current === null) {
        throw IntegrationError.jobNotFound(factId);
      }
      const next = current.retry();
      const outcome = await writer.transition(factId, "failed", next);
      if (outcome === "updated") {
        await outbox.enqueue(buildPostingRequestedMessage(next));
        return toPostingJobDto(next);
      }
      if (outcome === "notFound") {
        throw IntegrationError.jobNotFound(factId);
      }
      const latest = await reader.findById(factId);
      if (latest === null) {
        throw IntegrationError.jobNotFound(factId);
      }
      if (latest.status === "pending") {
        return toPostingJobDto(latest);
      }
      if (latest.status === "posted") {
        throw IntegrationError.invalidTransition(factId, "posted", "pending");
      }
    }
  }
}

function requireFactId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw IntegrationError.invalidFactId();
  }
  return value.trim();
}

function requireEntryId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw IntegrationError.invalidEntryId();
  }
  return value.trim();
}
