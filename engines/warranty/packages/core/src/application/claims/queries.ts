import { ClaimId, ClaimRules, CounterpartyId, GrantId } from "../../domain/index.js";
import type { WarrantyGrantStore } from "../grants/index.js";
import { runWithReadSnapshot } from "../shared/ports.js";
import { ClaimApplicationError } from "./errors.js";
import type {
  ClaimDto,
  ClaimExecutionDto,
  ClaimHistoryDto,
  ClaimHistoryEntryDto,
  ClaimResolutionDto,
  CoverageTransferDto,
  ListClaimsFilter,
} from "./dto.js";
import type { ReplacementHistoryQuery } from "../read-models/dto.js";
import {
  claimToDto,
  coverageTransferToDto,
  evidenceToDto,
  executionToDto,
  resolutionToDto,
  transitionToDto,
} from "./mappers.js";
import type { ClaimListCriteria } from "./ports.js";

/** Consultas de reclamos: ficha plana, filtros estables e historial de transiciones y evidencia. */
export class ClaimQueries {
  readonly #store: WarrantyGrantStore;

  constructor(store: WarrantyGrantStore) {
    this.#store = store;
  }

  async getClaim(claimIdInput: string): Promise<ClaimDto | null> {
    const claimId = ClaimId.from(claimIdInput);
    return runWithReadSnapshot(this.#store, async () => {
      const snapshot = await this.#store.claims.findByIdWithResolution(claimId);
      if (snapshot === null) return null;
      return claimToDto(snapshot.claim, snapshot.currentResolution?.revision);
    });
  }

  async listClaims(filter: ListClaimsFilter = {}): Promise<readonly ClaimDto[]> {
    if (!isObject(filter)) {
      throw ClaimApplicationError.invalidQuery("listClaims filter must be an object");
    }
    const criteria = toCriteria(filter);
    return runWithReadSnapshot(this.#store, async () => {
      const snapshots = await this.#store.claims.listWithResolution(criteria);
      return snapshots.map((snapshot) =>
        claimToDto(snapshot.claim, snapshot.currentResolution?.revision),
      );
    });
  }

  async getResolution(claimIdInput: string): Promise<ClaimResolutionDto | null> {
    const claimId = ClaimId.from(claimIdInput);
    return runWithReadSnapshot(this.#store, async () => {
      const resolution = await this.#store.claims.findCurrentResolution(claimId);
      return resolution === null ? null : resolutionToDto(resolution);
    });
  }

  async listResolutionRevisions(claimIdInput: string): Promise<readonly ClaimResolutionDto[]> {
    const claimId = ClaimId.from(claimIdInput);
    return runWithReadSnapshot(this.#store, async () => {
      const revisions = await this.#store.claims.listResolutionRevisions(claimId);
      return revisions.map(resolutionToDto);
    });
  }

  async getClaimExecutions(claimIdInput: string): Promise<readonly ClaimExecutionDto[]> {
    const claimId = ClaimId.from(claimIdInput);
    return runWithReadSnapshot(this.#store, async () => {
      const executions = await this.#store.claims.listExecutionsByClaim(claimId);
      return executions.map(executionToDto);
    });
  }

  async getCoverageTransfer(transferIdInput: string): Promise<CoverageTransferDto | null> {
    if (typeof transferIdInput !== "string" || transferIdInput.trim().length === 0) {
      throw ClaimApplicationError.invalidQuery("transferId must be a non-empty string");
    }
    const transferId = transferIdInput;
    return runWithReadSnapshot(this.#store, async () => {
      const transfer = await this.#store.claims.findCoverageTransferById(transferId);
      return transfer === null ? null : coverageTransferToDto(transfer);
    });
  }

  async listCoverageTransfersByGrant(
    grantIdInput: string,
  ): Promise<readonly CoverageTransferDto[]> {
    const grantId = GrantId.from(grantIdInput);
    return runWithReadSnapshot(this.#store, async () => {
      const transfers = await this.#store.claims.listCoverageTransfersBySourceGrant(grantId);
      return transfers.map(coverageTransferToDto);
    });
  }

  async listTransfersByGrant(grantIdInput: string): Promise<readonly CoverageTransferDto[]> {
    return this.listCoverageTransfersByGrant(grantIdInput);
  }

  async getCoverageTransfers(grantIdInput: string): Promise<readonly CoverageTransferDto[]> {
    return this.listCoverageTransfersByGrant(grantIdInput);
  }

  async listCoverageTransfersByClaim(
    claimIdInput: string,
  ): Promise<readonly CoverageTransferDto[]> {
    const claimId = ClaimId.from(claimIdInput);
    return runWithReadSnapshot(this.#store, async () => {
      const transfers = await this.#store.claims.listCoverageTransfersByClaim(claimId);
      return transfers.map(coverageTransferToDto);
    });
  }

  async listTransfersByClaim(claimIdInput: string): Promise<readonly CoverageTransferDto[]> {
    return this.listCoverageTransfersByClaim(claimIdInput);
  }

  async getReplacementHistory(
    input: ReplacementHistoryQuery,
  ): Promise<readonly CoverageTransferDto[]> {
    if (!isObject(input)) {
      throw ClaimApplicationError.invalidQuery("getReplacementHistory input must be an object");
    }
    const grantId = input.grantId;
    const claimId = input.claimId;
    const hasGrant = grantId !== undefined;
    const hasClaim = claimId !== undefined;
    if (hasGrant === hasClaim) {
      throw ClaimApplicationError.invalidQuery(
        "getReplacementHistory requires exactly one of grantId or claimId",
      );
    }
    if (hasGrant) {
      if (typeof grantId !== "string" || grantId.trim().length === 0) {
        throw ClaimApplicationError.invalidQuery("grantId must be a non-empty string");
      }
      return this.listCoverageTransfersByGrant(grantId);
    }
    if (typeof claimId !== "string" || claimId.trim().length === 0) {
      throw ClaimApplicationError.invalidQuery("claimId must be a non-empty string");
    }
    return this.listCoverageTransfersByClaim(claimId);
  }

  async getClaimHistory(claimIdInput: string): Promise<ClaimHistoryDto | null> {
    const claimId = ClaimId.from(claimIdInput);
    return runWithReadSnapshot(this.#store, async () => {
      const snapshot = await this.#store.claims.readHistory(claimId);
      if (snapshot === null) {
        return null;
      }
      const claim = snapshot.claim;
      const evidenceHistory = snapshot.evidenceHistory;
      const ordered: OrderedEntry[] = [];
      let index = 0;
      for (const transition of claim.history) {
        ordered.push({
          atMs: transition.at.getTime(),
          order: 1,
          key: `${transition.previousStatus}>${transition.newStatus}:${transition.actorId}`,
          index,
          entry: { kind: "transition", ...transitionToDto(transition) },
        });
        index += 1;
      }
      for (const record of evidenceHistory) {
        const evidence = record.evidence;
        ordered.push({
          atMs: evidence.addedAt.getTime(),
          order: 0,
          key: evidence.documentId,
          index,
          entry: {
            kind: "evidence-added",
            documentId: evidence.documentId,
            evidence: evidenceToDto(evidence),
            at: evidence.addedAt.toISOString(),
            actorId: evidence.actorId,
          },
        });
        index += 1;
        if (record.removedAt !== undefined) {
          ordered.push({
            atMs: record.removedAt.getTime(),
            order: 2,
            key: evidence.documentId,
            index,
            entry: {
              kind: "evidence-removed",
              documentId: evidence.documentId,
              at: record.removedAt.toISOString(),
              actorId: record.removedActorId ?? "",
              reason: record.removalReason ?? "",
            },
          });
          index += 1;
        }
      }
      ordered.sort(compareOrderedEntries);
      return {
        claimId: claim.id.value,
        entries: ordered.map((item) => item.entry),
      };
    });
  }
}

interface OrderedEntry {
  readonly atMs: number;
  readonly order: number;
  readonly key: string;
  readonly index: number;
  readonly entry: ClaimHistoryEntryDto;
}

function compareOrderedEntries(left: OrderedEntry, right: OrderedEntry): number {
  if (left.atMs !== right.atMs) return left.atMs - right.atMs;
  if (left.order !== right.order) return left.order - right.order;
  if (left.key < right.key) return -1;
  if (left.key > right.key) return 1;
  return left.index - right.index;
}

function toCriteria(filter: ListClaimsFilter): ClaimListCriteria {
  const openedAtFrom =
    filter.openedAtFrom === undefined
      ? undefined
      : parseQueryInstant(filter.openedAtFrom, "openedAtFrom");
  const openedAtTo =
    filter.openedAtTo === undefined
      ? undefined
      : parseQueryInstant(filter.openedAtTo, "openedAtTo");
  if (
    openedAtFrom !== undefined &&
    openedAtTo !== undefined &&
    openedAtFrom.getTime() > openedAtTo.getTime()
  ) {
    throw ClaimApplicationError.invalidQuery("openedAtFrom must not be after openedAtTo");
  }
  const limit =
    filter.limit === undefined ? undefined : requirePositiveInteger(filter.limit, "limit");
  const offset =
    filter.offset === undefined ? undefined : requireNonNegativeInteger(filter.offset, "offset");
  return {
    ...(filter.grantId !== undefined ? { grantId: GrantId.from(filter.grantId) } : {}),
    ...(filter.status !== undefined ? { status: ClaimRules.parseStatus(filter.status) } : {}),
    ...(filter.counterpartyId !== undefined
      ? { counterpartyId: CounterpartyId.from(filter.counterpartyId) }
      : {}),
    ...(openedAtFrom !== undefined ? { openedAtFrom } : {}),
    ...(openedAtTo !== undefined ? { openedAtTo } : {}),
    ...(filter.relatedClaimId !== undefined
      ? { relatedClaimId: ClaimId.from(filter.relatedClaimId) }
      : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(offset !== undefined ? { offset } : {}),
  };
}

function parseQueryInstant(value: unknown, field: string): Date {
  if (typeof value !== "string") {
    throw ClaimApplicationError.invalidQuery(`${field} must be an ISO UTC instant`);
  }
  try {
    return ClaimRules.parseTransitionAt(value);
  } catch {
    throw ClaimApplicationError.invalidQuery(`${field} must be an ISO UTC instant`);
  }
}

function requirePositiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw ClaimApplicationError.invalidQuery(`${field} must be a positive integer`);
  }
  return value;
}

function requireNonNegativeInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw ClaimApplicationError.invalidQuery(`${field} must be a non-negative integer`);
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
