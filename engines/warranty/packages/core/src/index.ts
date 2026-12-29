// Superficie publica de @pazos-dev/warranty-core: fachada, DTO, puertos publicos, eventos y
// errores. Las entidades, reglas, comandos, queries, mappers y adaptadores internos no se exportan.

// --- Fachada ---
export { Warranty, createWarrantyEngine } from "./application/engine/index.js";
export type {
  WarrantyAssignmentsGroup,
  WarrantyClaimsGroup,
  WarrantyFactsGroup,
  WarrantyGrantsGroup,
  WarrantyOptions,
  WarrantyPoliciesGroup,
} from "./application/engine/index.js";

// --- Ambito autorizado ---
export { CompanyScope } from "./domain/shared/value-objects/company-scope.js";
export type {
  CompanyScopeJSON,
  CompanyScopeProps,
} from "./domain/shared/value-objects/company-scope.js";

// --- Errores ---
export {
  ApplicationError,
  IdempotencyError,
  OutboxError,
  PaginationError,
} from "./application/shared/index.js";
export type {
  IdempotencyErrorCode,
  OutboxErrorCode,
  PaginationErrorCode,
} from "./application/shared/index.js";
export { AssignmentApplicationError } from "./application/assignments/errors.js";
export { ClaimApplicationError } from "./application/claims/errors.js";
export { GrantApplicationError } from "./application/grants/errors.js";
export { PolicyApplicationError } from "./application/policies/errors.js";
export { WarrantyIntegrationError } from "./application/integration/errors.js";
export type { WarrantyIntegrationErrorClassification } from "./application/integration/errors.js";
export {
  CompanyScopeError,
  DirectionError,
  DomainError,
  AssignmentIdError,
  ClaimIdError,
  CounterpartyIdError,
  GrantIdError,
  PolicyIdError,
  PhysicalReferenceError,
  QuantityError,
  SellableIdError,
  TermError,
  UnitIdError,
} from "./domain/shared/errors/index.js";
export { AssignmentError } from "./domain/assignments/errors.js";
export { ClaimError } from "./domain/claims/errors.js";
export { CoverageTransferError } from "./domain/coverage/errors.js";
export { EvidenceError } from "./domain/evidence/errors.js";
export { ExecutionError } from "./domain/executions/errors.js";
export { GrantError } from "./domain/grants/errors.js";
export { PolicyError } from "./domain/policies/errors.js";
export { CoverageError } from "./domain/reservations/errors.js";
export { ResolutionError } from "./domain/resolutions/errors.js";

// --- Vocabulario de DTOs (solo catalogos y tipos literales) ---
export { DIRECTIONS } from "./domain/shared/value-objects/direction.js";
export type { Direction } from "./domain/shared/value-objects/direction.js";
export { GRANT_ORIGINS, GRANT_STATUSES, HISTORICAL_GRANT_STATES } from "./domain/grants/rules.js";
export type { GrantOrigin, GrantStatus, HistoricalGrantState } from "./domain/grants/rules.js";
export { POLICY_SNAPSHOT_SCHEMA_VERSION, POLICY_STARTS_ON } from "./domain/policies/rules.js";
export { REPLACEMENT_POLICIES, TRACKING_MODES } from "./domain/policies/rules.js";
export type { PolicyStartsOn, ReplacementPolicy, TrackingMode } from "./domain/policies/rules.js";
export type { TermUnit } from "./domain/shared/value-objects/term.js";
export {
  CLAIM_STATUSES,
  CLAIM_TERMINAL_STATUSES,
  CLAIM_TRANSITIONS,
} from "./domain/claims/rules.js";
export type { ClaimStatus, ClaimTerminalStatus } from "./domain/claims/rules.js";
export { RESOLUTION_EFFECTS, RESOLUTION_LINE_KINDS } from "./domain/resolutions/rules.js";
export type { ResolutionEffect, ResolutionLineKind } from "./domain/resolutions/rules.js";
export { EVIDENCE_KINDS } from "./domain/evidence/rules.js";
export type { EvidenceKind } from "./domain/evidence/rules.js";
export { EXECUTION_REFERENCE_CONTRACTS } from "./domain/executions/execution-reference-contract.js";
export type {
  ExecutableExecutionKind,
  ExecutionReferenceContract,
} from "./domain/executions/execution-reference-contract.js";
export { RESERVATION_STATUSES } from "./domain/reservations/rules.js";
export type { ReservationStatus } from "./domain/reservations/rules.js";

// --- Paginacion y read models ---
export { PAGE_DEFAULT_LIMIT, PAGE_MAX_LIMIT } from "./application/shared/pagination/page.js";
export type { CursorPage, PageRequest } from "./application/shared/pagination/page.js";
export type * from "./application/read-models/dto.js";
export type { WarrantyReadModel } from "./application/read-models/ports.js";
export type { WarrantyEngineStore } from "./application/read-models/queries.js";

// --- Puertos publicos ---
export type { Clock, IdGenerator, UnitOfWork } from "./application/shared/ports.js";
export type * from "./application/policies/ports.js";
export type * from "./application/assignments/ports.js";
export type * from "./application/grants/ports.js";
export type * from "./application/claims/ports.js";
export type * from "./application/inbox/ports.js";
export type * from "./application/shared/idempotency/ports.js";
export type * from "./application/shared/outbox/ports.js";

// --- DTOs de entrada y salida ---
export type * from "./application/policies/dto.js";
export type * from "./application/assignments/dto.js";
export type * from "./application/grants/dto.js";
export type * from "./application/claims/dto.js";
export type * from "./application/inbox/dto.js";

// --- Eventos de garantias, coberturas, reclamos y ejecuciones ---
export {
  COVERAGE_TRANSFERRED_TOPIC,
  GRANT_ACTIVATED_TOPIC,
  GRANT_CANCELLED_TOPIC,
  GRANT_REGISTERED_TOPIC,
  buildCoverageTransferredEvent,
  buildGrantActivatedEvent,
  buildGrantActivatedSliceEvent,
  buildGrantCancelledEvent,
  buildGrantRegisteredEvent,
} from "./application/grants/grant-events.js";
export {
  CLAIM_APPROVED_TOPIC,
  CLAIM_CANCELLED_TOPIC,
  CLAIM_OPENED_TOPIC,
  CLAIM_REJECTED_TOPIC,
  CLAIM_RESOLVED_TOPIC,
  COVERAGE_TERMINATED_TOPIC,
  EXECUTION_CONFIRMED_TOPIC,
  RESOLUTION_REVISED_TOPIC,
  buildClaimApprovedEvent,
  buildClaimCancelledEvent,
  buildClaimOpenedEvent,
  buildClaimRejectedEvent,
  buildClaimResolvedEvent,
  buildCoverageTerminatedEvent,
  buildExecutionConfirmedEvent,
  buildResolutionRevisedEvent,
  claimApprovedPayload,
  claimCancelledPayload,
  claimOpenedPayload,
  claimRejectedPayload,
  claimResolvedPayload,
  coverageTerminatedPayload,
  executionConfirmedPayload,
  resolutionRevisedPayload,
} from "./application/claims/claim-events.js";
export type {
  ClaimResolvedCause,
  ReplacementExecutionEventLink,
} from "./application/claims/claim-events.js";

// --- Contrato de hechos de Billing ---
export {
  BILLING_WARRANTY_EVENT_KINDS,
  BILLING_WARRANTY_GRANT_REQUESTED_TOPIC,
  BILLING_WARRANTY_PAYLOAD_VERSION,
  decodeBillingWarrantyGrantRequested,
} from "./application/integration/billing-warranty-fact.js";
export type {
  BillingWarrantyEventKind,
  BillingWarrantyFactEnvelope,
  BillingWarrantyFactKey,
  DecodedBillingWarrantyFact,
} from "./application/integration/billing-warranty-fact.js";
