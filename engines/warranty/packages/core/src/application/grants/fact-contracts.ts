import {
  GrantError,
  GrantId,
  InstantRules,
  Quantity,
  SellableId,
  UnitId,
} from "../../domain/index.js";
import { TextRules } from "../../domain/shared/rules/text.js";
import { WarrantyIntegrationError } from "../integration/index.js";
import { GrantApplicationError } from "./errors.js";
import type { GrantLifecycleCommandOptions } from "./lifecycle-commands.js";
import { runActivateGrant } from "./lifecycle-commands.js";
import type { GrantInvoiceSliceFact, WarrantyGrantStore } from "./ports.js";
import { GrantQueries } from "./queries.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/fingerprint.js";
import { IdempotencyError } from "../shared/index.js";
import type { GrantActivationFact } from "../../domain/index.js";
import { buildGrantActivatedSliceEvent } from "./grant-events.js";
import type { ActivationGrantFactInput, GrantCoverageDto, InvoiceGrantFactInput } from "./dto.js";

/**
 * Contrato de hecho de factura: activa una garantia con `startsOn: invoice` usando la fecha real
 * de la factura, un slice explicito (cantidad parcial o unidad) y una clave idempotente estable.
 * Los slices parciales se acumulan por grant sin exceder la cobertura otorgada; si la garantia
 * aun no existe devuelve un error pendiente para que el host reintente.
 */
export async function runActivateFromInvoiceFact(
  store: WarrantyGrantStore,
  options: GrantLifecycleCommandOptions,
  input: InvoiceGrantFactInput,
): Promise<GrantCoverageDto> {
  requireContractObject(input, "activateFromInvoiceFact");
  const grantId = GrantId.from(input.grantId);
  const factId = requireContractText(input.factId, "factId");
  const sourceDocumentId = requireContractText(input.sourceDocumentId, "sourceDocumentId");
  const sourceLineId = optionalContractText(input.sourceLineId, "sourceLineId");
  const occurredAt = parseContractInstant(input.occurredAt, "occurredAt");
  const idempotencyKey = requireContractText(input.idempotencyKey, "idempotencyKey");
  const recordedAt = optionalContractText(input.recordedAt, "recordedAt");
  const recordedInstant =
    recordedAt === undefined
      ? new Date(options.clock.now().getTime())
      : parseContractInstant(recordedAt, "recordedAt");

  return store.run(store.scope, async () => {
    const grant = await store.grants.findById(grantId);
    if (grant === null) {
      throw WarrantyIntegrationError.pendingGrant(grantId.value);
    }
    const lifecycle = await store.lifecycle.loadForUpdate(grantId);
    const slice = assertGrantFactSlice(grant.subject, input.slice, true);
    const fingerprint = sha256Hex(
      canonicalJson({
        grantId: grantId.value,
        factId,
        sourceDocumentId,
        sourceLineId: sourceLineId ?? null,
        occurredAt: occurredAt.toISOString(),
        slice: {
          kind: slice.kind,
          sellableId: slice.sellableId.value,
          ...(slice.kind === "quantity"
            ? { quantity: slice.quantity.toDecimal() }
            : { unitId: slice.unitId.value }),
        },
      }),
    );
    const claim = await store.idempotency.claim({
      scope: store.scope.companyId,
      operation: "activate-invoice-fact",
      key: idempotencyKey,
      fingerprint,
    });
    if (claim.status === "replayed") {
      return storedCoverageResult(claim.result, "activate-invoice-fact");
    }

    const existingSlices = await store.lifecycle.listInvoiceSlices(grantId);
    const sameFact = existingSlices.find((existing) => existing.factId === factId);
    if (sameFact !== undefined) {
      if (!sliceMatchesFact(sameFact, slice, sourceDocumentId, sourceLineId, occurredAt)) {
        throw IdempotencyError.keyConflict("activate-invoice-fact");
      }
      const coverage = await coverageAt(store, grantId, recordedInstant);
      return completeInvoiceFact(store, idempotencyKey, claim.claimId, grantId, coverage);
    }
    if (lifecycle.cancellation !== null || grant.historicalState === "annulled") {
      throw GrantError.cancelledGrant();
    }
    if (existingSlices.some((existing) => occurredAt.getTime() < existing.occurredAt.getTime())) {
      throw GrantError.activationConflict(
        "invoice slice start is earlier than a recorded invoice fact",
      );
    }
    assertSliceCoverage(grant.subject, existingSlices, slice);
    const sliceFact: GrantInvoiceSliceFact = {
      grantId,
      factId,
      sourceDocumentId,
      ...(sourceLineId !== undefined ? { sourceLineId } : {}),
      ...(slice.kind === "quantity" ? { quantity: slice.quantity } : { unitId: slice.unitId }),
      occurredAt,
      recordedAt: recordedInstant,
    };
    const insertedSlice = await store.lifecycle.insertInvoiceSlice(sliceFact);
    if (insertedSlice === "existing") {
      const existingCoverage = await coverageAt(store, grantId, recordedInstant);
      return completeInvoiceFact(store, idempotencyKey, claim.claimId, grantId, existingCoverage);
    }

    let coverage: GrantCoverageDto;
    if (lifecycle.activations.length === 0) {
      coverage = await runActivateGrant(store, options, {
        grantId: grantId.value,
        startsAt: occurredAt.toISOString(),
        trigger: "invoice",
        fact: {
          producer: "billing",
          factKind: "invoice",
          factId,
          sourceDocumentId,
          ...(sourceLineId !== undefined ? { sourceLineId } : {}),
          ...(slice.kind === "unit" ? { unitId: slice.unitId.value } : {}),
        },
        idempotencyKey,
        ...(recordedAt !== undefined ? { recordedAt } : {}),
      });
    } else {
      coverage = await coverageAt(store, grantId, recordedInstant);
    }
    const updatedLifecycle = await store.lifecycle.load(grantId);
    const activation = latestActivationFact(updatedLifecycle.activations);
    if (activation === undefined) {
      throw new Error("invariant: invoice slice activation fact is missing");
    }
    await store.outbox.enqueue(buildGrantActivatedSliceEvent(grant, activation, sliceFact));
    return completeInvoiceFact(store, idempotencyKey, claim.claimId, grantId, coverage);
  });
}

/**
 * Contrato de hecho de activacion: activa una garantia con `startsOn: activation` usando la fecha
 * real, el slice explicito y actor/motivo auditados. Si la garantia aun no existe queda pendiente.
 */
export async function runActivateFromActivationFact(
  store: WarrantyGrantStore,
  options: GrantLifecycleCommandOptions,
  input: ActivationGrantFactInput,
): Promise<GrantCoverageDto> {
  requireContractObject(input, "activateFromActivationFact");
  const grantId = GrantId.from(input.grantId);
  const factId = requireContractText(input.factId, "factId");
  const sourceDocumentId = optionalContractText(input.sourceDocumentId, "sourceDocumentId");
  const sourceLineId = optionalContractText(input.sourceLineId, "sourceLineId");
  const occurredAt = parseContractInstant(input.occurredAt, "occurredAt");
  const idempotencyKey = requireContractText(input.idempotencyKey, "idempotencyKey");
  const recordedAt = optionalContractText(input.recordedAt, "recordedAt");

  return store.run(store.scope, async () => {
    const grant = await store.grants.findById(grantId);
    if (grant === null) {
      throw WarrantyIntegrationError.pendingGrant(grantId.value);
    }
    const slice = assertGrantFactSlice(grant.subject, input.slice, false);
    return runActivateGrant(store, options, {
      grantId: grantId.value,
      startsAt: occurredAt.toISOString(),
      trigger: "activation",
      fact: {
        producer: "host",
        factKind: "activation",
        factId,
        ...(sourceDocumentId !== undefined ? { sourceDocumentId } : {}),
        ...(sourceLineId !== undefined ? { sourceLineId } : {}),
        ...(slice.kind === "unit" ? { unitId: slice.unitId.value } : {}),
      },
      actorId: input.actorId,
      reason: input.reason,
      idempotencyKey,
      ...(recordedAt !== undefined ? { recordedAt } : {}),
    });
  });
}

function requireContractObject(value: unknown, command: string): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw GrantApplicationError.invalidCommand(`${command} input must be an object`);
  }
}

function requireContractText(value: unknown, field: string): string {
  if (!TextRules.isNonEmptyText(value)) {
    throw WarrantyIntegrationError.invalidPayload(`${field} must be a non-empty string`);
  }
  return value;
}

function optionalContractText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (!TextRules.isNonEmptyText(value)) {
    throw WarrantyIntegrationError.invalidPayload(
      `${field} must be a non-empty string when present`,
    );
  }
  return value;
}

function parseContractInstant(value: unknown, field: string): Date {
  if (typeof value !== "string") {
    throw WarrantyIntegrationError.invalidPayload(`${field} must be an ISO UTC instant`);
  }
  try {
    return InstantRules.parseInstant(value, () =>
      WarrantyIntegrationError.invalidPayload(`${field} must be an ISO UTC instant`),
    );
  } catch (error) {
    if (error instanceof WarrantyIntegrationError) throw error;
    throw WarrantyIntegrationError.invalidPayload(`${field} must be an ISO UTC instant`);
  }
}

type ParsedGrantFactSlice =
  | {
      readonly kind: "quantity";
      readonly sellableId: SellableId;
      readonly quantity: Quantity;
    }
  | {
      readonly kind: "unit";
      readonly sellableId: SellableId;
      readonly unitId: UnitId;
    };

function assertGrantFactSlice(
  subject: {
    readonly kind: "quantity" | "unit";
    readonly sellableId: SellableId;
    readonly quantity: Quantity;
    readonly unitId?: UnitId;
  },
  slice: unknown,
  allowPartialQuantity: boolean,
): ParsedGrantFactSlice {
  if (typeof slice !== "object" || slice === null || Array.isArray(slice)) {
    throw WarrantyIntegrationError.invalidPayload("slice must be an object");
  }
  const record = slice as Record<string, unknown>;
  if (!TextRules.isNonEmptyText(record.sellableId)) {
    throw WarrantyIntegrationError.invalidPayload("slice sellableId must be a non-empty string");
  }
  const sellableId = SellableId.from(record.sellableId);
  if (!subject.sellableId.equals(sellableId)) {
    throw WarrantyIntegrationError.invalidPayload(
      "slice sellableId does not match the grant subject",
    );
  }
  if (record.kind === "quantity") {
    if (typeof record.quantity !== "string") {
      throw WarrantyIntegrationError.invalidPayload("quantity slice requires a decimal quantity");
    }
    let quantity: Quantity;
    try {
      quantity = Quantity.fromDecimal(record.quantity);
    } catch (error) {
      throw WarrantyIntegrationError.invalidPayload(
        `slice quantity must be a positive exact decimal: ${errorMessage(error)}`,
      );
    }
    if (subject.kind !== "quantity") {
      throw WarrantyIntegrationError.invalidPayload(
        "quantity slice does not match the grant subject",
      );
    }
    if (quantity.compare(subject.quantity) > 0) {
      throw WarrantyIntegrationError.invalidPayload(
        "quantity slice exceeds the grant subject quantity",
      );
    }
    if (!allowPartialQuantity && !subject.quantity.equals(quantity)) {
      throw WarrantyIntegrationError.invalidPayload(
        "quantity slice does not match the grant subject",
      );
    }
    return { kind: "quantity", sellableId, quantity };
  }
  if (record.kind === "unit") {
    if (!TextRules.isNonEmptyText(record.unitId)) {
      throw WarrantyIntegrationError.invalidPayload("unit slice requires a non-empty unitId");
    }
    const unitId = UnitId.from(record.unitId);
    if (subject.kind !== "unit" || subject.unitId === undefined || !subject.unitId.equals(unitId)) {
      throw WarrantyIntegrationError.invalidPayload("unit slice does not match the grant subject");
    }
    return { kind: "unit", sellableId, unitId };
  }
  throw WarrantyIntegrationError.invalidPayload("slice kind must be quantity or unit");
}

function assertSliceCoverage(
  subject: {
    readonly kind: "quantity" | "unit";
    readonly quantity: Quantity;
  },
  existingSlices: readonly GrantInvoiceSliceFact[],
  slice: ParsedGrantFactSlice,
): void {
  if (slice.kind === "unit") {
    if (existingSlices.length > 0) {
      throw GrantError.activationConflict("invoice slice exceeds the grant coverage");
    }
    return;
  }
  if (subject.kind !== "quantity") {
    throw WarrantyIntegrationError.invalidPayload(
      "quantity slice does not match the grant subject",
    );
  }
  if (slice.quantity.equals(subject.quantity) && existingSlices.length > 0) {
    throw GrantError.activationConflict("invoice slice conflicts with existing grant coverage");
  }
  const total = addDecimals([
    slice.quantity.toDecimal(),
    ...existingSlices.map((existing) => {
      if (existing.quantity === undefined) {
        throw GrantError.activationConflict("invoice slices conflict with the grant coverage");
      }
      return existing.quantity.toDecimal();
    }),
  ]);
  if (compareDecimals(total, subject.quantity.toDecimal()) > 0) {
    throw WarrantyIntegrationError.invalidPayload(
      "invoice slice exceeds the remaining grant coverage",
    );
  }
}

function sliceMatchesFact(
  existing: GrantInvoiceSliceFact,
  slice: ParsedGrantFactSlice,
  sourceDocumentId: string,
  sourceLineId: string | undefined,
  occurredAt: Date,
): boolean {
  if (
    existing.sourceDocumentId !== sourceDocumentId ||
    existing.sourceLineId !== sourceLineId ||
    existing.occurredAt.getTime() !== occurredAt.getTime()
  ) {
    return false;
  }
  if (slice.kind === "quantity") {
    return existing.quantity !== undefined && existing.quantity.equals(slice.quantity);
  }
  return existing.unitId !== undefined && existing.unitId.equals(slice.unitId);
}

function storedCoverageResult(result: unknown, operation: string): GrantCoverageDto {
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    throw IdempotencyError.recordIncomplete(operation);
  }
  const record = result as Record<string, unknown>;
  if (
    typeof record.grantId !== "string" ||
    typeof record.status !== "string" ||
    typeof record.at !== "string"
  ) {
    throw IdempotencyError.recordIncomplete(operation);
  }
  return result as GrantCoverageDto;
}

async function completeInvoiceFact(
  store: WarrantyGrantStore,
  key: string,
  claimId: string,
  grantId: GrantId,
  coverage: GrantCoverageDto,
): Promise<GrantCoverageDto> {
  const completed = await store.idempotency.complete({
    scope: store.scope.companyId,
    operation: "activate-invoice-fact",
    key,
    claimId,
    resultRef: grantId.value,
    result: coverage,
  });
  if (!completed) {
    throw IdempotencyError.inProgress("activate-invoice-fact");
  }
  return coverage;
}

async function coverageAt(
  store: WarrantyGrantStore,
  grantId: GrantId,
  at: Date,
): Promise<GrantCoverageDto> {
  const coverage = await new GrantQueries(store).getCoverage({
    grantId: grantId.value,
    at: at.toISOString(),
  });
  if (coverage === null) {
    throw WarrantyIntegrationError.pendingGrant(grantId.value);
  }
  return coverage;
}

function latestActivationFact(
  facts: readonly GrantActivationFact[],
): GrantActivationFact | undefined {
  return [...facts]
    .toSorted((left, right) => {
      const difference = left.recordedAt.getTime() - right.recordedAt.getTime();
      if (difference !== 0) return difference;
      if (left.id < right.id) return -1;
      if (left.id > right.id) return 1;
      return 0;
    })
    .at(-1);
}

function addDecimals(values: readonly string[]): string {
  let scale = 0;
  for (const value of values) {
    const dot = value.indexOf(".");
    if (dot >= 0) scale = Math.max(scale, value.length - dot - 1);
  }
  let total = 0n;
  for (const value of values) {
    const dot = value.indexOf(".");
    const integer = dot >= 0 ? value.slice(0, dot) : value;
    const fraction = dot >= 0 ? value.slice(dot + 1) : "";
    total += BigInt(integer + fraction.padEnd(scale, "0"));
  }
  return scale === 0
    ? total.toString()
    : `${total / 10n ** BigInt(scale)}.${(total % 10n ** BigInt(scale)).toString().padStart(scale, "0")}`;
}

function compareDecimals(left: string, right: string): number {
  const scale = Math.max(decimalScale(left), decimalScale(right));
  const a = BigInt(left.replace(".", "")) * 10n ** BigInt(scale - decimalScale(left));
  const b = BigInt(right.replace(".", "")) * 10n ** BigInt(scale - decimalScale(right));
  return a === b ? 0 : a > b ? 1 : -1;
}

function decimalScale(value: string): number {
  const dot = value.indexOf(".");
  return dot >= 0 ? value.length - dot - 1 : 0;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
