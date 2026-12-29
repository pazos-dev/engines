import type {
  CoverageReservation,
  GrantActivationFact,
  GrantDateCorrection,
  WarrantyClaim,
  WarrantyExecution,
  WarrantyGrant,
  WarrantyPolicy,
} from "../../domain/index.js";
import { GrantApplicationError } from "../../application/grants/errors.js";
import type { GrantInvoiceSliceFact } from "../../application/grants/ports.js";
import type { ClaimDto } from "../../application/claims/index.js";
import { claimToDto } from "../../application/claims/mappers.js";
import type { ApplicablePolicyDto, PolicyDto } from "../../application/policies/index.js";
import { policyToDto } from "../../application/policies/mappers.js";
import type { GrantCoverageDto, GrantDto } from "../../application/grants/index.js";
import type { CursorPage } from "../../application/shared/pagination/page.js";
import { compareUtf8, cursorPageFromEntries } from "../../application/shared/pagination/cursor.js";
import type { CursorEntry } from "../../application/shared/pagination/cursor.js";
import {
  prepareApplicablePoliciesQuery,
  prepareListClaimsQuery,
  prepareListCoverageQuery,
  prepareListExpiringGrantsQuery,
  prepareListGrantsQuery,
  prepareListPoliciesQuery,
} from "../../application/read-models/input.js";
import type {
  NormalizedGrantSearchFilter,
  NormalizedListClaimsFilter,
} from "../../application/read-models/input.js";
import type {
  ApplicablePoliciesQuery,
  ListClaimsQuery,
  ListCoverageQuery,
  ListExpiringGrantsQuery,
  ListGrantsQuery,
  ListPoliciesQuery,
} from "../../application/read-models/dto.js";
import type { WarrantyReadModel } from "../../application/read-models/ports.js";
import {
  projectGrantCoverageDto,
  projectGrantDto,
  resolveProjectedCoverageState,
} from "../../application/read-models/projection.js";
import type {
  GrantLifecycleProjection,
  GrantProjection,
  ProjectedExecution,
  ProjectedReservation,
  ProjectedSlice,
} from "../../application/read-models/projection.js";
import type { MemoryState } from "./memory-state.js";

export function createMemoryReadModel(
  current: () => MemoryState,
  companyId: string,
): WarrantyReadModel {
  return {
    async listPolicies(filter) {
      return listPolicies(current(), companyId, filter);
    },
    async getApplicablePolicies(input) {
      return getApplicablePolicies(current(), companyId, input);
    },
    async listGrants(filter) {
      return listGrants(current(), companyId, filter);
    },
    async listCoverage(filter) {
      return listCoverage(current(), companyId, filter);
    },
    async listExpiringGrants(input) {
      return listExpiringGrants(current(), companyId, input);
    },
    async listClaims(filter) {
      return listClaims(current(), companyId, filter);
    },
  };
}

function listPolicies(
  state: MemoryState,
  companyId: string,
  filterInput: ListPoliciesQuery | undefined,
): CursorPage<PolicyDto> {
  const prepared = prepareListPoliciesQuery(filterInput, companyId);
  const { filter, window } = prepared;
  let allowedPolicyIds: Set<string> | undefined;
  if (filter.sellableId !== undefined) {
    allowedPolicyIds = new Set<string>();
    for (const assignment of state.assignments.values()) {
      if (assignment.sellableId.value === filter.sellableId) {
        allowedPolicyIds.add(assignment.policyId.value);
      }
    }
  }
  const matched = [...state.policies.values()]
    .filter((policy) => filter.direction === undefined || policy.direction === filter.direction)
    .filter((policy) => filter.activeOnly !== true || policy.active)
    .filter((policy) => allowedPolicyIds === undefined || allowedPolicyIds.has(policy.id.value))
    .map(policyToDto)
    .toSorted((left, right) => compareUtf8(left.id, right.id));
  const after = window.after;
  const { entries, total } = collectEntries(
    matched,
    after === null ? null : (item) => compareUtf8(item.id, after.id) > 0,
    () => [],
    (item) => item.id,
    window,
  );
  return cursorPageFromEntries(window, entries, total);
}

function getApplicablePolicies(
  state: MemoryState,
  companyId: string,
  input: ApplicablePoliciesQuery,
): CursorPage<ApplicablePolicyDto> {
  const prepared = prepareApplicablePoliciesQuery(input, companyId);
  const { filter, window } = prepared;
  const resolved = new Map<string, WarrantyPolicy>();
  const grouped = new Map<
    string,
    { policy: WarrantyPolicy; assignments: ApplicablePolicyDto["assignments"][number][] }
  >();
  for (const assignment of state.assignments.values()) {
    if (assignment.sellableId.value !== filter.sellableId) continue;
    if (!assignment.active) continue;
    if (!matchesAssignmentCounterparty(assignment.counterpartyId?.value, filter.counterpartyId)) {
      continue;
    }
    let policy = resolved.get(assignment.policyId.value);
    if (policy === undefined) {
      policy = state.policies.get(assignment.policyId.value);
      if (policy !== undefined) resolved.set(policy.id.value, policy);
    }
    if (policy === undefined || !policy.active || policy.direction !== filter.direction) continue;
    let group = grouped.get(policy.id.value);
    if (group === undefined) {
      group = { policy, assignments: [] };
      grouped.set(policy.id.value, group);
    }
    group.assignments.push({
      assignmentId: assignment.id.value,
      specificity: assignment.counterpartyId === undefined ? "general" : "counterparty",
    });
  }
  const items = [...grouped.values()]
    .map((group): ApplicablePolicyDto => ({
      policy: policyToDto(group.policy),
      assignments: group.assignments.toSorted((left, right) =>
        compareUtf8(left.assignmentId, right.assignmentId),
      ),
    }))
    .toSorted((left, right) => compareUtf8(left.policy.id, right.policy.id));
  const after = window.after;
  const { entries, total } = collectEntries(
    items,
    after === null ? null : (item) => compareUtf8(item.policy.id, after.id) > 0,
    () => [],
    (item) => item.policy.id,
    window,
  );
  return cursorPageFromEntries(window, entries, total);
}

function listGrants(
  state: MemoryState,
  companyId: string,
  filterInput: ListGrantsQuery | undefined,
): CursorPage<GrantDto> {
  const prepared = prepareListGrantsQuery(filterInput, companyId);
  const { filter, window } = prepared;
  const sorted = sortedGrantProjections(state).filter((grant) => matchesGrantSearch(grant, filter));
  return paginateGrantItems(
    window,
    sorted,
    (grant) => {
      if (filter.status !== undefined) {
        if (filter.at === undefined) {
          throw GrantApplicationError.invalidQuery(
            "listGrants status filter requires an at instant",
          );
        }
        const lifecycle = lifecycleFor(state, grant.id);
        const slices = slicesFor(state, grant.id);
        const executions = executionsFor(state, grant.id);
        const at = new Date(filter.at);
        const status = resolveProjectedCoverageState(
          grant,
          lifecycle,
          at,
          slices,
          executions,
        ).status;
        return status === filter.status;
      }
      return true;
    },
    (grant) => projectGrantDto(grant),
  );
}

function listCoverage(
  state: MemoryState,
  companyId: string,
  filterInput: ListCoverageQuery,
): CursorPage<GrantCoverageDto> {
  const prepared = prepareListCoverageQuery(filterInput, companyId);
  const { filter, window } = prepared;
  const at = new Date(filter.at);
  const sorted = sortedGrantProjections(state).filter((grant) => matchesGrantSearch(grant, filter));
  return paginateGrantItems(
    window,
    sorted,
    (grant) => {
      if (filter.status === undefined) return true;
      return (
        resolveProjectedCoverageState(
          grant,
          lifecycleFor(state, grant.id),
          at,
          slicesFor(state, grant.id),
          executionsFor(state, grant.id),
        ).status === filter.status
      );
    },
    (grant) =>
      projectGrantCoverageDto(
        grant,
        lifecycleFor(state, grant.id),
        at,
        slicesFor(state, grant.id),
        reservationsFor(state, grant.id),
        executionsFor(state, grant.id),
      ),
  );
}

function listExpiringGrants(
  state: MemoryState,
  companyId: string,
  input: ListExpiringGrantsQuery,
): CursorPage<GrantCoverageDto> {
  const prepared = prepareListExpiringGrantsQuery(input, companyId);
  const { filter, window } = prepared;
  const fromMs = new Date(filter.from).getTime();
  const toMs = new Date(filter.to).getTime();
  const at = new Date(filter.at);
  const sorted = sortedGrantProjections(state).filter((grant) => matchesGrantSearch(grant, filter));
  return paginateGrantItems(
    window,
    sorted,
    (grant) => {
      const lifecycle = lifecycleFor(state, grant.id);
      const slices = slicesFor(state, grant.id);
      const executions = executionsFor(state, grant.id);
      const resolved = resolveProjectedCoverageState(grant, lifecycle, at, slices, executions);
      if (
        resolved.status === "cancelled" ||
        resolved.status === "terminated" ||
        resolved.status === "replaced" ||
        resolved.endsAt === undefined
      ) {
        return false;
      }
      const endsAt = resolved.endsAt.getTime();
      return endsAt >= fromMs && endsAt <= toMs;
    },
    (grant) => {
      const lifecycle = lifecycleFor(state, grant.id);
      const slices = slicesFor(state, grant.id);
      const executions = executionsFor(state, grant.id);
      return projectGrantCoverageDto(
        grant,
        lifecycle,
        at,
        slices,
        reservationsFor(state, grant.id),
        executions,
      );
    },
  );
}

function listClaims(
  state: MemoryState,
  companyId: string,
  filterInput: ListClaimsQuery | undefined,
): CursorPage<ClaimDto> {
  const prepared = prepareListClaimsQuery(filterInput, companyId);
  const { filter, window } = prepared;
  const matched = [...state.claims.values()]
    .filter((claim) => matchesClaimFilter(claim, filter))
    .map((claim) => ({
      claim,
      dto: claimToDto(claim, state.claimResolutionCurrent.get(claim.id.value)),
    }))
    .toSorted((left, right) => compareClaimOrder(left.claim, right.claim));
  const after = window.after;
  const { entries, total } = collectEntries(
    matched,
    after === null
      ? null
      : ({ claim }) =>
          compareOrderTuple(
            claim.openedAt.toISOString(),
            claim.id.value,
            after.keys[0] ?? "",
            after.id,
          ) > 0,
    ({ claim }) => [claim.openedAt.toISOString()],
    ({ claim }) => claim.id.value,
    window,
  );
  return cursorPageFromEntries(
    window,
    entries.map((entry) => ({ ...entry, item: entry.item.dto })),
    total,
  );
}

function sortedGrantProjections(state: MemoryState): readonly GrantProjection[] {
  return [...state.grants.values()]
    .map(grantProjection)
    .toSorted((left, right) => compareOrder(left.recordedAt, left.id, right.recordedAt, right.id));
}

function paginateGrantItems<TItem>(
  window: ReturnType<typeof prepareListGrantsQuery>["window"],
  rows: readonly GrantProjection[],
  matches: (row: GrantProjection) => boolean,
  project: (row: GrantProjection) => TItem,
): CursorPage<TItem> {
  const entries: CursorEntry<TItem>[] = [];
  const after = window.after;
  let total = 0;
  for (const row of rows) {
    if (!matches(row)) continue;
    total += 1;
    if (
      after !== null &&
      compareOrderTuple(row.recordedAt.toISOString(), row.id, after.keys[0] ?? "", after.id) <= 0
    ) {
      continue;
    }
    entries.push({
      item: project(row),
      keys: [row.recordedAt.toISOString()],
      id: row.id,
    });
    if (!window.includeTotal && entries.length > window.limit) break;
  }
  return cursorPageFromEntries(window, entries, window.includeTotal ? total : undefined);
}

function collectEntries<TItem>(
  sorted: readonly TItem[],
  afterPredicate: ((item: TItem) => boolean) | null,
  keysOf: (item: TItem) => readonly string[],
  idOf: (item: TItem) => string,
  window: ReturnType<typeof prepareListPoliciesQuery>["window"],
): { readonly entries: CursorEntry<TItem>[]; readonly total: number } {
  const entries: CursorEntry<TItem>[] = [];
  let total = 0;
  for (const item of sorted) {
    total += 1;
    if (afterPredicate !== null && !afterPredicate(item)) continue;
    entries.push({ item, keys: keysOf(item), id: idOf(item) });
    if (!window.includeTotal && entries.length > window.limit) break;
  }
  return { entries, total };
}

function matchesGrantSearch(grant: GrantProjection, filter: NormalizedGrantSearchFilter): boolean {
  if (filter.direction !== undefined && grant.direction !== filter.direction) return false;
  if (filter.sellableId !== undefined && grant.subject.sellableId !== filter.sellableId) {
    return false;
  }
  if (filter.counterpartyId !== undefined && grant.counterpartyId !== filter.counterpartyId) {
    return false;
  }
  if (filter.unitId !== undefined && grant.subject.unitId !== filter.unitId) return false;
  if (filter.origin !== undefined && grant.origin !== filter.origin) return false;
  if (
    filter.sourceDocumentId !== undefined &&
    grant.sourceFact?.sourceDocumentId !== filter.sourceDocumentId
  ) {
    return false;
  }
  if (filter.physicalReference !== undefined) {
    const wanted = filter.physicalReference;
    if (
      !grant.subject.physicalReferences.some(
        (reference) => reference.type === wanted.type && reference.value === wanted.value,
      )
    ) {
      return false;
    }
  }
  return true;
}

function matchesAssignmentCounterparty(
  assignmentCounterparty: string | undefined,
  queriedCounterparty: string | undefined,
): boolean {
  if (queriedCounterparty === undefined) {
    return assignmentCounterparty === undefined;
  }
  return assignmentCounterparty === undefined || assignmentCounterparty === queriedCounterparty;
}

function matchesClaimFilter(claim: WarrantyClaim, filter: NormalizedListClaimsFilter): boolean {
  if (filter.grantId !== undefined && claim.grantId.value !== filter.grantId) return false;
  if (filter.status !== undefined && claim.status !== filter.status) return false;
  if (filter.counterpartyId !== undefined && claim.counterpartyId.value !== filter.counterpartyId) {
    return false;
  }
  if (filter.relatedClaimId !== undefined) {
    if (
      claim.relatedClaimId === undefined ||
      claim.relatedClaimId.value !== filter.relatedClaimId
    ) {
      return false;
    }
  }
  if (
    filter.openedAtFrom !== undefined &&
    claim.openedAt.getTime() < new Date(filter.openedAtFrom).getTime()
  ) {
    return false;
  }
  if (
    filter.openedAtTo !== undefined &&
    claim.openedAt.getTime() > new Date(filter.openedAtTo).getTime()
  ) {
    return false;
  }
  return true;
}

function compareClaimOrder(left: WarrantyClaim, right: WarrantyClaim): number {
  return compareOrder(left.openedAt, left.id.value, right.openedAt, right.id.value);
}

function compareOrder(leftDate: Date, leftId: string, rightDate: Date, rightId: string): number {
  const difference = leftDate.getTime() - rightDate.getTime();
  if (difference !== 0) return difference;
  return compareUtf8(leftId, rightId);
}

function compareOrderTuple(
  leftDateIso: string,
  leftId: string,
  rightDateIso: string,
  rightId: string,
): number {
  return compareOrder(new Date(leftDateIso), leftId, new Date(rightDateIso), rightId);
}

function grantProjection(grant: WarrantyGrant): GrantProjection {
  const snapshot = grant.snapshot;
  return {
    id: grant.id.value,
    direction: grant.direction,
    subject: {
      kind: grant.subject.kind,
      sellableId: grant.subject.sellableId.value,
      quantity: grant.subject.quantity.toDecimal(),
      ...(grant.subject.unitId !== undefined ? { unitId: grant.subject.unitId.value } : {}),
      physicalReferences: grant.subject.physicalReferences.map((reference) => reference.toJSON()),
    },
    counterpartyId: grant.counterpartyId.value,
    snapshot: {
      ...(snapshot.policyId !== undefined ? { policyId: snapshot.policyId.value } : {}),
      ...(snapshot.policyVersion !== undefined ? { policyVersion: snapshot.policyVersion } : {}),
      schemaVersion: snapshot.schemaVersion,
      name: snapshot.name,
      ...(snapshot.description !== undefined ? { description: snapshot.description } : {}),
      direction: snapshot.direction,
      startsOn: snapshot.startsOn,
      term: { length: snapshot.term.length, unit: snapshot.term.unit },
      coverage: {
        description: snapshot.coverage.description,
        inclusions: [...snapshot.coverage.inclusions],
        exclusions: [...snapshot.coverage.exclusions],
      },
      replacementPolicy: snapshot.replacementPolicy,
      tracking: snapshot.tracking,
      ...(snapshot.customActorId !== undefined ? { customActorId: snapshot.customActorId } : {}),
      ...(snapshot.customReason !== undefined ? { customReason: snapshot.customReason } : {}),
    },
    origin: grant.origin,
    recordedAt: grant.recordedAt,
    ...(grant.occurredAt !== undefined ? { occurredAt: grant.occurredAt } : {}),
    ...(grant.startsAt !== undefined ? { startsAt: grant.startsAt } : {}),
    ...(grant.endsAt !== undefined ? { endsAt: grant.endsAt } : {}),
    startsOn: grant.startsOn,
    ...(grant.sourceFact !== undefined
      ? {
          sourceFact: {
            producer: grant.sourceFact.producer,
            factKind: grant.sourceFact.factKind,
            factId: grant.sourceFact.factId,
            ...(grant.sourceFact.sourceDocumentId !== undefined
              ? { sourceDocumentId: grant.sourceFact.sourceDocumentId }
              : {}),
            ...(grant.sourceFact.sourceLineId !== undefined
              ? { sourceLineId: grant.sourceFact.sourceLineId }
              : {}),
            ...(grant.sourceFact.unitId !== undefined
              ? { unitId: grant.sourceFact.unitId.value }
              : {}),
          },
        }
      : {}),
    ...(grant.actorId !== undefined ? { actorId: grant.actorId } : {}),
    ...(grant.reason !== undefined ? { reason: grant.reason } : {}),
    ...(grant.historicalState !== undefined ? { historicalState: grant.historicalState } : {}),
    historicalFactVerified: grant.historicalFactVerified,
    evidence: grant.evidence.map((evidence) => ({
      documentId: evidence.documentId,
      kind: evidence.kind,
      ...(evidence.description !== undefined ? { description: evidence.description } : {}),
      addedAt: evidence.addedAt,
      actorId: evidence.actorId,
    })),
    ...(grant.replacementProvenance !== undefined
      ? {
          replacementProvenance: {
            previousGrantId: grant.replacementProvenance.previousGrantId.value,
            claimId: grant.replacementProvenance.claimId.value,
            resolutionRevision: grant.replacementProvenance.resolutionRevision,
            lineId: grant.replacementProvenance.lineId,
            executionId: grant.replacementProvenance.executionId,
            transferId: grant.replacementProvenance.transferId,
            effectiveAt: grant.replacementProvenance.effectiveAt,
            reference: grant.replacementProvenance.reference.toJSON(),
          },
        }
      : {}),
  };
}

function lifecycleFor(state: MemoryState, grantId: string): GrantLifecycleProjection {
  const activations = (state.grantActivations.get(grantId) ?? [])
    .map(projectActivationFact)
    .toSorted((left, right) => compareOrder(left.recordedAt, left.id, right.recordedAt, right.id));
  const dateCorrections = (state.grantDateCorrections.get(grantId) ?? [])
    .map(projectCorrectionFact)
    .toSorted((left, right) => compareOrder(left.recordedAt, left.id, right.recordedAt, right.id));
  const cancellationFact = state.grantCancellations.get(grantId);
  return {
    activations,
    dateCorrections,
    cancellation: cancellationFact === undefined ? null : projectCancellationFact(cancellationFact),
  };
}

function projectActivationFact(
  fact: GrantActivationFact,
): GrantLifecycleProjection["activations"][number] {
  return {
    id: fact.id,
    trigger: fact.trigger,
    ...(fact.startsAt !== undefined ? { startsAt: fact.startsAt } : {}),
    ...(fact.pendingReason !== undefined ? { pendingReason: fact.pendingReason } : {}),
    factKey: fact.factKey,
    ...(fact.actorId !== undefined ? { actorId: fact.actorId } : {}),
    ...(fact.reason !== undefined ? { reason: fact.reason } : {}),
    recordedAt: fact.recordedAt,
  };
}

function projectCorrectionFact(
  fact: GrantDateCorrection,
): GrantLifecycleProjection["dateCorrections"][number] {
  return {
    id: fact.id,
    ...(fact.previousStartsAt !== undefined ? { previousStartsAt: fact.previousStartsAt } : {}),
    ...(fact.previousEndsAt !== undefined ? { previousEndsAt: fact.previousEndsAt } : {}),
    newStartsAt: fact.newStartsAt,
    newEndsAt: fact.newEndsAt,
    actorId: fact.actorId,
    reason: fact.reason,
    factKey: fact.factKey,
    recordedAt: fact.recordedAt,
  };
}

function projectCancellationFact(
  fact: NonNullable<GrantLifecycleProjection["cancellation"]>,
): NonNullable<GrantLifecycleProjection["cancellation"]> {
  return {
    id: fact.id,
    actorId: fact.actorId,
    reason: fact.reason,
    factKey: fact.factKey,
    recordedAt: fact.recordedAt,
  };
}

function slicesFor(state: MemoryState, grantId: string): readonly ProjectedSlice[] {
  const slices: readonly GrantInvoiceSliceFact[] = state.grantInvoiceSlices.get(grantId) ?? [];
  return slices.map((slice) => ({
    factId: slice.factId,
    ...(slice.quantity !== undefined ? { quantity: slice.quantity.toDecimal() } : {}),
    ...(slice.unitId !== undefined ? { unitId: slice.unitId.value } : {}),
    occurredAt: slice.occurredAt,
    recordedAt: slice.recordedAt,
  }));
}

function reservationsFor(state: MemoryState, grantId: string): readonly ProjectedReservation[] {
  return [...state.grantCoverageReservations.values()]
    .filter((reservation) => reservation.grantId.value === grantId)
    .map(projectReservation);
}

function projectReservation(reservation: CoverageReservation): ProjectedReservation {
  return {
    claimId: reservation.claimId.value,
    revision: reservation.revision,
    lineId: reservation.lineId,
    quantity: reservation.quantity.toDecimal(),
    executedBaseline: reservation.executedBaseline,
    status: reservation.status,
    createdAt: reservation.createdAt,
    ...(reservation.releasedAt !== undefined ? { releasedAt: reservation.releasedAt } : {}),
  };
}

function executionsFor(state: MemoryState, grantId: string): readonly ProjectedExecution[] {
  return [...state.claimExecutions.values()]
    .filter((execution) => execution.grantId.value === grantId)
    .map(projectExecution);
}

function projectExecution(execution: WarrantyExecution): ProjectedExecution {
  return {
    grantId: execution.grantId.value,
    claimId: execution.claimId.value,
    lineId: execution.lineId,
    effect: execution.effect,
    quantity: execution.quantity.toDecimal(),
    occurredAt: execution.occurredAt,
    recordedAt: execution.recordedAt,
  };
}
