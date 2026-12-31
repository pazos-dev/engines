import type { ExchangeRate, Money } from "@pazos-dev/money";
import {
  ArticleId,
  CostAdjustmentError,
  CostEntryError,
  CostEntryId,
  CostOfSaleRecordError,
  CostOutflowRecordError,
  CostTransferRecordError,
  InstantRules,
  Quantity,
  WarehouseId,
} from "../../domain/index.js";
import type {
  CostAdjustment,
  CostEntry,
  CostOfSaleRecord,
  CostOutflowPurpose,
  CostOutflowRecord,
  CostTransferRecord,
  SourceReference,
} from "../../domain/index.js";
import { IdempotencyError } from "../shared/index.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/fingerprint.js";
import type {
  RecordCostAdjustmentDto,
  RecordCostEntryDto,
  RecordCostIssueDto,
  RecordCostLossDto,
  RecordCostPurchaseReturnDto,
  RecordCostServiceConsumptionDto,
  RecordCostTransferDto,
} from "./dto.js";
import { CostingApplicationError } from "./errors.js";
import { exchangeRateFromDto, moneyFromDto, sourceReferenceFromDto } from "./mappers.js";

export interface ParsedEntryInput {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly source: SourceReference;
  readonly quantity: Quantity;
  readonly documentMoney: Money;
  readonly exchangeRate: ExchangeRate | undefined;
  readonly occurredAt: Date;
  readonly idempotencyKey: string | undefined;
}

export interface ParsedIssueInput {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly source: SourceReference;
  readonly quantity: Quantity;
  readonly occurredAt: Date;
  readonly idempotencyKey: string | undefined;
}

export interface ParsedOutflowInput {
  readonly purpose: CostOutflowPurpose;
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly source: SourceReference;
  readonly quantity: Quantity;
  readonly targetEntryId: CostEntryId | undefined;
  readonly occurredAt: Date;
  readonly idempotencyKey: string | undefined;
}

export interface ParsedTransferInput {
  readonly articleId: ArticleId;
  readonly originWarehouseId: WarehouseId;
  readonly destinationWarehouseId: WarehouseId;
  readonly source: SourceReference;
  readonly quantity: Quantity;
  readonly occurredAt: Date;
  readonly idempotencyKey: string | undefined;
}

export interface ParsedAdjustmentInput {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly source: SourceReference;
  readonly targetEntryId: CostEntryId | undefined;
  readonly amount: Money;
  readonly reason: string;
  readonly occurredAt: Date;
  readonly idempotencyKey: string;
}

export function requireCommandObject(value: unknown): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw CostingApplicationError.invalidCommand("command input must be an object");
  }
}

export function optionalIdempotencyKey(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0) {
    throw IdempotencyError.invalidKey();
  }
  return value;
}

export function requiredIdempotencyKey(value: unknown): string {
  const key = optionalIdempotencyKey(value);
  if (key === undefined) {
    throw IdempotencyError.invalidKey();
  }
  return key;
}

export function parseEntryInput(dto: RecordCostEntryDto): ParsedEntryInput {
  requireCommandObject(dto);
  const exchangeRate =
    dto.exchangeRate === undefined || dto.exchangeRate === null
      ? undefined
      : exchangeRateFromDto(dto.exchangeRate);
  return {
    articleId: ArticleId.from(dto.articleId),
    warehouseId: WarehouseId.from(dto.warehouseId),
    source: sourceReferenceFromDto(dto.source),
    quantity: Quantity.fromDecimal(dto.quantity),
    documentMoney: moneyFromDto(dto.documentMoney),
    exchangeRate,
    occurredAt: InstantRules.parseInstant(dto.occurredAt, () => CostEntryError.invalidOccurredAt()),
    idempotencyKey: optionalIdempotencyKey(dto.idempotencyKey),
  };
}

export function parseIssueInput(dto: RecordCostIssueDto): ParsedIssueInput {
  requireCommandObject(dto);
  return {
    articleId: ArticleId.from(dto.articleId),
    warehouseId: WarehouseId.from(dto.warehouseId),
    source: sourceReferenceFromDto(dto.source),
    quantity: Quantity.fromDecimal(dto.quantity),
    occurredAt: InstantRules.parseInstant(dto.occurredAt, () =>
      CostOfSaleRecordError.invalidOccurredAt(),
    ),
    idempotencyKey: optionalIdempotencyKey(dto.idempotencyKey),
  };
}

export function parseLossInput(dto: RecordCostLossDto): ParsedOutflowInput {
  requireCommandObject(dto);
  return buildOutflowInput(dto, "loss", undefined);
}

export function parseServiceConsumptionInput(
  dto: RecordCostServiceConsumptionDto,
): ParsedOutflowInput {
  requireCommandObject(dto);
  return buildOutflowInput(dto, "service-consumption", undefined);
}

export function parsePurchaseReturnInput(dto: RecordCostPurchaseReturnDto): ParsedOutflowInput {
  requireCommandObject(dto);
  return buildOutflowInput(dto, "purchase-return", dto.targetEntryId);
}

export function parseTransferInput(dto: RecordCostTransferDto): ParsedTransferInput {
  requireCommandObject(dto);
  const originWarehouseId = WarehouseId.from(dto.originWarehouseId);
  const destinationWarehouseId = WarehouseId.from(dto.destinationWarehouseId);
  if (originWarehouseId.equals(destinationWarehouseId)) {
    throw CostTransferRecordError.sameWarehouse();
  }
  return {
    articleId: ArticleId.from(dto.articleId),
    originWarehouseId,
    destinationWarehouseId,
    source: sourceReferenceFromDto(dto.source),
    quantity: Quantity.fromDecimal(dto.quantity),
    occurredAt: InstantRules.parseInstant(dto.occurredAt, () =>
      CostTransferRecordError.invalidOccurredAt(),
    ),
    idempotencyKey: optionalIdempotencyKey(dto.idempotencyKey),
  };
}

function buildOutflowInput(
  dto: {
    readonly articleId: string;
    readonly warehouseId: string;
    readonly source: unknown;
    readonly quantity: string;
    readonly occurredAt: string;
    readonly idempotencyKey?: string | undefined;
  },
  purpose: CostOutflowPurpose,
  rawTargetEntryId: unknown,
): ParsedOutflowInput {
  const targetEntryId =
    rawTargetEntryId === undefined || rawTargetEntryId === null
      ? undefined
      : CostEntryId.from(rawTargetEntryId);
  return {
    purpose,
    articleId: ArticleId.from(dto.articleId),
    warehouseId: WarehouseId.from(dto.warehouseId),
    source: sourceReferenceFromDto(dto.source),
    quantity: Quantity.fromDecimal(dto.quantity),
    targetEntryId,
    occurredAt: InstantRules.parseInstant(dto.occurredAt, () =>
      CostOutflowRecordError.invalidOccurredAt(),
    ),
    idempotencyKey: optionalIdempotencyKey(dto.idempotencyKey),
  };
}

export function sameOutflowInput(record: CostOutflowRecord, input: ParsedOutflowInput): boolean {
  const targetEntryMatches =
    record.targetEntryId === undefined
      ? input.targetEntryId === undefined
      : input.targetEntryId !== undefined && record.targetEntryId.equals(input.targetEntryId);
  return (
    record.purpose === input.purpose &&
    record.articleId.equals(input.articleId) &&
    record.warehouseId.equals(input.warehouseId) &&
    record.source.equals(input.source) &&
    record.quantity.equals(input.quantity) &&
    targetEntryMatches &&
    record.occurredAt.getTime() === input.occurredAt.getTime()
  );
}

export function sameTransferInput(record: CostTransferRecord, input: ParsedTransferInput): boolean {
  return (
    record.articleId.equals(input.articleId) &&
    record.originWarehouseId.equals(input.originWarehouseId) &&
    record.destinationWarehouseId.equals(input.destinationWarehouseId) &&
    record.source.equals(input.source) &&
    record.quantity.equals(input.quantity) &&
    record.occurredAt.getTime() === input.occurredAt.getTime()
  );
}

export function sameEntryInput(entry: CostEntry, input: ParsedEntryInput): boolean {
  const exchangeRateMatches =
    entry.exchangeRate === undefined
      ? input.exchangeRate === undefined
      : input.exchangeRate !== undefined && entry.exchangeRate.equals(input.exchangeRate);
  return (
    entry.articleId.equals(input.articleId) &&
    entry.warehouseId.equals(input.warehouseId) &&
    entry.source.equals(input.source) &&
    entry.quantity.equals(input.quantity) &&
    entry.documentMoney.equals(input.documentMoney) &&
    entry.occurredAt.getTime() === input.occurredAt.getTime() &&
    exchangeRateMatches
  );
}

export function parseAdjustmentInput(dto: RecordCostAdjustmentDto): ParsedAdjustmentInput {
  requireCommandObject(dto);
  const idempotencyKey = requiredIdempotencyKey(dto.idempotencyKey);
  const targetEntryId =
    dto.targetEntryId === undefined || dto.targetEntryId === null
      ? undefined
      : CostEntryId.from(dto.targetEntryId);
  return {
    articleId: ArticleId.from(dto.articleId),
    warehouseId: WarehouseId.from(dto.warehouseId),
    source: sourceReferenceFromDto(dto.source),
    targetEntryId,
    amount: moneyFromDto(dto.amount),
    reason: dto.reason,
    occurredAt: InstantRules.parseInstant(dto.occurredAt, () =>
      CostAdjustmentError.invalidOccurredAt(),
    ),
    idempotencyKey,
  };
}

export function sameIssueInput(record: CostOfSaleRecord, input: ParsedIssueInput): boolean {
  return (
    record.articleId.equals(input.articleId) &&
    record.warehouseId.equals(input.warehouseId) &&
    record.source.equals(input.source) &&
    record.quantity.equals(input.quantity) &&
    record.occurredAt.getTime() === input.occurredAt.getTime()
  );
}

export function sameAdjustmentInput(
  adjustment: CostAdjustment,
  input: ParsedAdjustmentInput,
): boolean {
  const targetEntryMatches =
    adjustment.targetEntryId === undefined
      ? input.targetEntryId === undefined
      : input.targetEntryId !== undefined && adjustment.targetEntryId.equals(input.targetEntryId);
  return (
    adjustment.articleId.equals(input.articleId) &&
    adjustment.warehouseId.equals(input.warehouseId) &&
    adjustment.source.equals(input.source) &&
    targetEntryMatches &&
    adjustment.amount.equals(input.amount) &&
    adjustment.reason === input.reason &&
    adjustment.occurredAt.getTime() === input.occurredAt.getTime()
  );
}

export function entryFingerprint(input: ParsedEntryInput): string {
  return sha256Hex(
    canonicalJson({
      articleId: input.articleId.value,
      warehouseId: input.warehouseId.value,
      source: input.source.toJSON(),
      quantity: input.quantity.toDecimal(),
      documentMoney: input.documentMoney.toJSON(),
      exchangeRate: input.exchangeRate?.toJSON() ?? null,
      occurredAt: input.occurredAt.toISOString(),
    }),
  );
}

export function issueFingerprint(input: ParsedIssueInput): string {
  return sha256Hex(
    canonicalJson({
      articleId: input.articleId.value,
      warehouseId: input.warehouseId.value,
      source: input.source.toJSON(),
      quantity: input.quantity.toDecimal(),
      occurredAt: input.occurredAt.toISOString(),
    }),
  );
}

export function outflowFingerprint(input: ParsedOutflowInput): string {
  return sha256Hex(
    canonicalJson({
      purpose: input.purpose,
      articleId: input.articleId.value,
      warehouseId: input.warehouseId.value,
      source: input.source.toJSON(),
      quantity: input.quantity.toDecimal(),
      targetEntryId: input.targetEntryId?.value ?? null,
      occurredAt: input.occurredAt.toISOString(),
    }),
  );
}

export function transferFingerprint(input: ParsedTransferInput): string {
  return sha256Hex(
    canonicalJson({
      articleId: input.articleId.value,
      originWarehouseId: input.originWarehouseId.value,
      destinationWarehouseId: input.destinationWarehouseId.value,
      source: input.source.toJSON(),
      quantity: input.quantity.toDecimal(),
      occurredAt: input.occurredAt.toISOString(),
    }),
  );
}

export function adjustmentFingerprint(input: ParsedAdjustmentInput): string {
  return sha256Hex(
    canonicalJson({
      articleId: input.articleId.value,
      warehouseId: input.warehouseId.value,
      targetEntryId: input.targetEntryId?.value ?? null,
      amount: input.amount.toJSON(),
      reason: input.reason,
      source: input.source.toJSON(),
      occurredAt: input.occurredAt.toISOString(),
    }),
  );
}
