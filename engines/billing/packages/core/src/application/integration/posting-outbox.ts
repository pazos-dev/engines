import type { Money } from "@pazos-dev/money";

import type { PostingJob } from "../../domain/index.js";
import type { OutboxMessageRequest } from "../shared/outbox/index.js";

export const POSTING_REQUESTED_TOPIC = "billing.posting-requested";

export function postingAccountingKey(factId: string): string {
  return `posting:${factId}`;
}

export function buildPostingRequestedMessage(job: PostingJob): OutboxMessageRequest {
  const attempt = job.attempts + 1;
  return {
    id: `posting-requested:${job.factId}:attempt:${attempt}`,
    topic: POSTING_REQUESTED_TOPIC,
    aggregateId: job.factId,
    idempotencyKey: `posting:${job.factId}:attempt:${attempt}`,
    payload: {
      payloadVersion: 1,
      factId: job.factId,
      documentId: job.documentId,
      documentKind: job.documentKind,
      entryId: job.factId,
      accountingIdempotencyKey: postingAccountingKey(job.factId),
      attempt,
      status: job.status,
      accountingDate: job.accountingDate,
      currency: { code: job.currency.code, scale: job.currency.scale },
      description: job.description,
      rates: job.rates.map((rate) => rate.toJSON()),
      lines: job.lines.map((line) => ({
        role: line.role,
        side: line.side,
        amount: moneyPayload(line.amount),
        ...(line.description === null ? {} : { description: line.description }),
      })),
    },
  };
}

function moneyPayload(value: Money): { readonly minorUnits: string; readonly currency: unknown } {
  return { minorUnits: value.minorUnits.toString(), currency: value.currency.toJSON() };
}
