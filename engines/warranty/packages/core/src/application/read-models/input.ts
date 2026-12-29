import {
  ClaimId,
  ClaimRules,
  CounterpartyId,
  DirectionRules,
  GrantId,
  GrantRules,
  PhysicalReference,
  SellableId,
  UnitId,
} from "../../domain/index.js";
import type { ClaimStatus, Direction, GrantOrigin, GrantStatus } from "../../domain/index.js";
import { ClaimApplicationError } from "../claims/errors.js";
import { GrantApplicationError } from "../grants/errors.js";
import { PolicyApplicationError } from "../policies/errors.js";
import { createPageWindow } from "../shared/pagination/cursor.js";
import type { PageWindow } from "../shared/pagination/cursor.js";

export interface NormalizedPoliciesFilter {
  readonly direction?: Direction;
  readonly activeOnly?: boolean;
  readonly sellableId?: string;
}

export interface NormalizedApplicablePoliciesFilter {
  readonly direction: Direction;
  readonly sellableId: string;
  readonly counterpartyId?: string;
}

export interface NormalizedGrantSearchFilter {
  readonly direction?: Direction;
  readonly sellableId?: string;
  readonly counterpartyId?: string;
  readonly unitId?: string;
  readonly origin?: GrantOrigin;
  readonly sourceDocumentId?: string;
  readonly physicalReference?: { readonly type: string; readonly value: string };
}

export interface NormalizedListGrantsFilter extends NormalizedGrantSearchFilter {
  readonly status?: GrantStatus;
  readonly at?: string;
}

export interface NormalizedListCoverageFilter extends NormalizedGrantSearchFilter {
  readonly at: string;
  readonly status?: GrantStatus;
}

export interface NormalizedListExpiringGrantsFilter extends NormalizedGrantSearchFilter {
  readonly from: string;
  readonly to: string;
  readonly at: string;
}

export interface NormalizedListClaimsFilter {
  readonly grantId?: string;
  readonly status?: ClaimStatus;
  readonly counterpartyId?: string;
  readonly openedAtFrom?: string;
  readonly openedAtTo?: string;
  readonly relatedClaimId?: string;
}

export interface PreparedReadQuery<TFilter> {
  readonly filter: TFilter;
  readonly window: PageWindow;
}

export function prepareListPoliciesQuery(
  filterInput: unknown,
  companyId: string,
): PreparedReadQuery<NormalizedPoliciesFilter> {
  const filter = isObject(filterInput)
    ? filterInput
    : filterInput === undefined
      ? {}
      : invalidObject("listPolicies filter must be an object", PolicyApplicationError.invalidQuery);
  const direction =
    filter.direction === undefined ? undefined : DirectionRules.parse(filter.direction);
  if (filter.activeOnly !== undefined && typeof filter.activeOnly !== "boolean") {
    throw PolicyApplicationError.invalidQuery("activeOnly must be a boolean");
  }
  const sellableId =
    filter.sellableId === undefined ? undefined : SellableId.from(filter.sellableId).value;
  const normalized: NormalizedPoliciesFilter = {
    ...(direction !== undefined ? { direction } : {}),
    ...(filter.activeOnly !== undefined ? { activeOnly: filter.activeOnly } : {}),
    ...(sellableId !== undefined ? { sellableId } : {}),
  };
  const window = createPageWindow({
    page: filter.page,
    companyId,
    collection: "policies:v1",
    filter: normalized,
    keyKind: "none",
  });
  return { filter: normalized, window };
}

export function prepareApplicablePoliciesQuery(
  input: unknown,
  companyId: string,
): PreparedReadQuery<NormalizedApplicablePoliciesFilter> {
  const record = requireObject(
    input,
    "getApplicablePolicies input must be an object",
    PolicyApplicationError.invalidQuery,
  );
  const direction = DirectionRules.parse(record.direction);
  const sellableId = SellableId.from(record.sellableId).value;
  const counterpartyId =
    record.counterpartyId === undefined || record.counterpartyId === null
      ? undefined
      : CounterpartyId.from(record.counterpartyId).value;
  const normalized: NormalizedApplicablePoliciesFilter = {
    direction,
    sellableId,
    ...(counterpartyId !== undefined ? { counterpartyId } : {}),
  };
  const window = createPageWindow({
    page: record.page,
    companyId,
    collection: "applicable-policies:v1",
    filter: normalized,
    keyKind: "none",
  });
  return { filter: normalized, window };
}

export function prepareListGrantsQuery(
  filterInput: unknown,
  companyId: string,
): PreparedReadQuery<NormalizedListGrantsFilter> {
  const filter = isObject(filterInput)
    ? filterInput
    : filterInput === undefined
      ? {}
      : invalidObject("listGrants filter must be an object", GrantApplicationError.invalidQuery);
  const search = normalizeGrantSearch(filter);
  const status = filter.status === undefined ? undefined : GrantRules.parseStatus(filter.status);
  if (status !== undefined && filter.at === undefined) {
    throw GrantApplicationError.invalidQuery("listGrants status filter requires an at instant");
  }
  const at = filter.at === undefined ? undefined : parseGrantInstant(filter.at, "at").toISOString();
  const normalized: NormalizedListGrantsFilter = {
    ...search,
    ...(status !== undefined ? { status } : {}),
    ...(at !== undefined ? { at } : {}),
  };
  const window = createPageWindow({
    page: filter.page,
    companyId,
    collection: "grants:v1",
    filter: normalized,
    keyKind: "instant",
  });
  return { filter: normalized, window };
}

export function prepareListCoverageQuery(
  filterInput: unknown,
  companyId: string,
): PreparedReadQuery<NormalizedListCoverageFilter> {
  const filter = requireObject(
    filterInput,
    "listCoverage filter must be an object",
    GrantApplicationError.invalidQuery,
  );
  const at = parseGrantInstant(filter.at, "at").toISOString();
  const status = filter.status === undefined ? undefined : GrantRules.parseStatus(filter.status);
  const search = normalizeGrantSearch(filter);
  const normalized: NormalizedListCoverageFilter = {
    ...search,
    at,
    ...(status !== undefined ? { status } : {}),
  };
  const window = createPageWindow({
    page: filter.page,
    companyId,
    collection: "coverage:v1",
    filter: normalized,
    keyKind: "instant",
  });
  return { filter: normalized, window };
}

export function prepareListExpiringGrantsQuery(
  input: unknown,
  companyId: string,
): PreparedReadQuery<NormalizedListExpiringGrantsFilter> {
  const filter = requireObject(
    input,
    "listExpiringGrants input must be an object",
    GrantApplicationError.invalidQuery,
  );
  const from = parseGrantInstant(filter.from, "from");
  const to = parseGrantInstant(filter.to, "to");
  if (from.getTime() > to.getTime()) {
    throw GrantApplicationError.invalidQuery("from must not be after to");
  }
  const at = parseGrantInstant(filter.at, "at").toISOString();
  const search = normalizeGrantSearch(filter);
  const normalized: NormalizedListExpiringGrantsFilter = {
    ...search,
    from: from.toISOString(),
    to: to.toISOString(),
    at,
  };
  const window = createPageWindow({
    page: filter.page,
    companyId,
    collection: "expiring-grants:v1",
    filter: normalized,
    keyKind: "instant",
  });
  return { filter: normalized, window };
}

export function prepareListClaimsQuery(
  filterInput: unknown,
  companyId: string,
): PreparedReadQuery<NormalizedListClaimsFilter> {
  const filter = isObject(filterInput)
    ? filterInput
    : filterInput === undefined
      ? {}
      : invalidObject("listClaims filter must be an object", ClaimApplicationError.invalidQuery);
  const openedAtFrom =
    filter.openedAtFrom === undefined
      ? undefined
      : parseClaimInstant(filter.openedAtFrom, "openedAtFrom");
  const openedAtTo =
    filter.openedAtTo === undefined
      ? undefined
      : parseClaimInstant(filter.openedAtTo, "openedAtTo");
  if (
    openedAtFrom !== undefined &&
    openedAtTo !== undefined &&
    openedAtFrom.getTime() > openedAtTo.getTime()
  ) {
    throw ClaimApplicationError.invalidQuery("openedAtFrom must not be after openedAtTo");
  }
  const grantId = filter.grantId === undefined ? undefined : GrantId.from(filter.grantId).value;
  const status = filter.status === undefined ? undefined : ClaimRules.parseStatus(filter.status);
  const counterpartyId =
    filter.counterpartyId === undefined
      ? undefined
      : CounterpartyId.from(filter.counterpartyId).value;
  const relatedClaimId =
    filter.relatedClaimId === undefined ? undefined : ClaimId.from(filter.relatedClaimId).value;
  const normalized: NormalizedListClaimsFilter = {
    ...(grantId !== undefined ? { grantId } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(counterpartyId !== undefined ? { counterpartyId } : {}),
    ...(openedAtFrom !== undefined ? { openedAtFrom: openedAtFrom.toISOString() } : {}),
    ...(openedAtTo !== undefined ? { openedAtTo: openedAtTo.toISOString() } : {}),
    ...(relatedClaimId !== undefined ? { relatedClaimId } : {}),
  };
  const window = createPageWindow({
    page: filter.page,
    companyId,
    collection: "claims:v1",
    filter: normalized,
    keyKind: "instant",
  });
  return { filter: normalized, window };
}

export function parseGrantInstant(value: unknown, field: string): Date {
  if (typeof value !== "string") {
    throw GrantApplicationError.invalidQuery(`${field} must be an ISO UTC instant`);
  }
  return GrantRules.requireInstant(value, () =>
    GrantApplicationError.invalidQuery(`${field} must be an ISO UTC instant`),
  );
}

function normalizeGrantSearch(filter: Record<string, unknown>): NormalizedGrantSearchFilter {
  const direction =
    filter.direction === undefined ? undefined : DirectionRules.parse(filter.direction);
  const origin = filter.origin === undefined ? undefined : GrantRules.parseOrigin(filter.origin);
  const sourceDocumentId = optionalText(filter.sourceDocumentId, "sourceDocumentId");
  const physicalReference =
    filter.physicalReference === undefined
      ? undefined
      : PhysicalReference.from(filter.physicalReference).toJSON();
  const sellableId =
    filter.sellableId === undefined ? undefined : SellableId.from(filter.sellableId).value;
  const counterpartyId =
    filter.counterpartyId === undefined
      ? undefined
      : CounterpartyId.from(filter.counterpartyId).value;
  const unitId = filter.unitId === undefined ? undefined : UnitId.from(filter.unitId).value;
  return {
    ...(direction !== undefined ? { direction } : {}),
    ...(sellableId !== undefined ? { sellableId } : {}),
    ...(counterpartyId !== undefined ? { counterpartyId } : {}),
    ...(unitId !== undefined ? { unitId } : {}),
    ...(origin !== undefined ? { origin } : {}),
    ...(sourceDocumentId !== undefined ? { sourceDocumentId } : {}),
    ...(physicalReference !== undefined
      ? { physicalReference: { type: physicalReference.type, value: physicalReference.value } }
      : {}),
  };
}

function parseClaimInstant(value: unknown, field: string): Date {
  if (typeof value !== "string") {
    throw ClaimApplicationError.invalidQuery(`${field} must be an ISO UTC instant`);
  }
  try {
    return ClaimRules.parseTransitionAt(value);
  } catch {
    throw ClaimApplicationError.invalidQuery(`${field} must be an ISO UTC instant`);
  }
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw GrantApplicationError.invalidQuery(`${field} must be a non-empty string`);
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireObject(
  value: unknown,
  message: string,
  create: (message: string) => Error,
): Record<string, unknown> {
  if (!isObject(value)) {
    throw create(message);
  }
  return value;
}

function invalidObject(message: string, create: (message: string) => Error): never {
  throw create(message);
}
