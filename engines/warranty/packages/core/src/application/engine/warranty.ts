import { CompanyScope } from "../../domain/index.js";
import type {
  AssignmentCommandsOptions,
  AssignmentDto,
  AssignPoliciesBulkInput,
  AssignPoliciesBulkResultDto,
  AssignPolicyInput,
} from "../assignments/index.js";
import { AssignmentCommands } from "../assignments/index.js";
import type {
  AddClaimEvidenceInput,
  CancelClaimInput,
  ClaimDto,
  ClaimExecutionDto,
  ClaimHistoryDto,
  ClaimResolutionDto,
  ClaimTransitionCommandInput,
  ConfirmExecutionInput,
  ConfirmReplacementInput,
  CoverageTransferDto,
  ListClaimsFilter,
  OpenClaimInput,
  RemoveClaimEvidenceInput,
  ReplacementResultDto,
  ReviseResolutionInput,
  StartExecutionInput,
} from "../claims/index.js";
import { ClaimCommands, ClaimQueries } from "../claims/index.js";
import type {
  ActivateGrantInput,
  ActivationGrantFactInput,
  AddGrantEvidenceInput,
  CancelGrantInput,
  CorrectGrantDatesInput,
  GetCoverageInput,
  GrantCoverageDto,
  GrantDto,
  ImportGrantInput,
  InvoiceGrantFactInput,
  RegisterCustomGrantInput,
  RegisterGrantInput,
  RegisterManualGrantInput,
  RemoveGrantEvidenceInput,
} from "../grants/index.js";
import { GrantCommands, GrantQueries } from "../grants/index.js";
import type {
  GrantFactOutcomeDto,
  ReturnFactOutcomeDto,
  WarrantyFactConsumeResult,
} from "../inbox/index.js";
import { WarrantyFactCommands } from "../inbox/index.js";
import type { BillingWarrantyFactEnvelope } from "../integration/index.js";
import type {
  ApplicablePolicyDto,
  CreatePolicyInput,
  CreatePolicySnapshotInput,
  GetApplicablePoliciesInput,
  GetPolicySnapshotInput,
  ListPoliciesFilter,
  PolicyCommandsOptions,
  PolicyDto,
  PolicySnapshotDto,
  RevisePolicyInput,
} from "../policies/index.js";
import { PolicyCommands, PolicyQueries } from "../policies/index.js";
import type {
  ApplicablePoliciesQuery,
  ListClaimsQuery,
  ListCoverageQuery,
  ListExpiringGrantsQuery,
  ListGrantsQuery,
  ListPoliciesQuery,
  ReplacementHistoryQuery,
  WarrantyEngineStore,
} from "../read-models/index.js";
import { ReadModelQueries } from "../read-models/index.js";
import type { Clock, IdGenerator } from "../shared/index.js";
import { runWithReadSnapshot } from "../shared/ports.js";
import type { CursorPage } from "../shared/pagination/page.js";

/** Opciones de instanciacion de la fachada: store acotado, reloj e ids inyectados por el host. */
export interface WarrantyOptions {
  readonly store: WarrantyEngineStore;
  readonly clock: Clock;
  readonly idGenerator: IdGenerator;
}

export interface WarrantyPoliciesGroup {
  createPolicy(input: CreatePolicyInput): Promise<PolicyDto>;
  revisePolicy(input: RevisePolicyInput): Promise<PolicyDto>;
  activatePolicy(policyId: string, expectedVersion?: number): Promise<PolicyDto>;
  deactivatePolicy(policyId: string, expectedVersion?: number): Promise<PolicyDto>;
  createPolicySnapshot(input: CreatePolicySnapshotInput): Promise<PolicySnapshotDto>;
  getPolicy(policyId: string): Promise<PolicyDto | null>;
  listPolicies(filter?: ListPoliciesQuery | ListPoliciesFilter): Promise<CursorPage<PolicyDto>>;
  getApplicablePolicies(
    input: ApplicablePoliciesQuery | GetApplicablePoliciesInput,
  ): Promise<CursorPage<ApplicablePolicyDto>>;
  getPolicySnapshot(input: GetPolicySnapshotInput): Promise<PolicySnapshotDto | null>;
}

export interface WarrantyAssignmentsGroup {
  assignPolicy(input: AssignPolicyInput): Promise<AssignmentDto>;
  assignPoliciesBulk(input: AssignPoliciesBulkInput): Promise<AssignPoliciesBulkResultDto>;
  activateAssignment(assignmentId: string): Promise<AssignmentDto>;
  deactivateAssignment(assignmentId: string): Promise<AssignmentDto>;
}

export interface WarrantyGrantsGroup {
  registerGrant(input: RegisterGrantInput): Promise<GrantDto>;
  registerManualGrant(input: RegisterManualGrantInput): Promise<GrantDto>;
  registerCustomGrant(input: RegisterCustomGrantInput): Promise<GrantDto>;
  importGrant(input: ImportGrantInput): Promise<GrantDto>;
  addEvidence(input: AddGrantEvidenceInput): Promise<GrantDto>;
  removeEvidence(input: RemoveGrantEvidenceInput): Promise<GrantDto>;
  activateGrant(input: ActivateGrantInput): Promise<GrantCoverageDto>;
  activateFromInvoiceFact(input: InvoiceGrantFactInput): Promise<GrantCoverageDto>;
  activateFromActivationFact(input: ActivationGrantFactInput): Promise<GrantCoverageDto>;
  correctGrantDates(input: CorrectGrantDatesInput): Promise<GrantCoverageDto>;
  cancelGrant(input: CancelGrantInput): Promise<GrantCoverageDto>;
  getGrant(grantId: string): Promise<GrantDto | null>;
  getCoverage(input: GetCoverageInput): Promise<GrantCoverageDto | null>;
  listGrants(filter?: ListGrantsQuery): Promise<CursorPage<GrantDto>>;
  listCoverage(filter: ListCoverageQuery): Promise<CursorPage<GrantCoverageDto>>;
  listExpiringGrants(input: ListExpiringGrantsQuery): Promise<CursorPage<GrantCoverageDto>>;
  findGrantsByUnit(unitId: string): Promise<readonly GrantDto[]>;
  findGrantsByPhysicalReference(type: string, value: string): Promise<readonly GrantDto[]>;
}

export interface WarrantyClaimsGroup {
  openClaim(input: OpenClaimInput): Promise<ClaimDto>;
  startClaimReview(input: ClaimTransitionCommandInput): Promise<ClaimDto>;
  approveClaim(input: ClaimTransitionCommandInput): Promise<ClaimDto>;
  rejectClaim(input: ClaimTransitionCommandInput): Promise<ClaimDto>;
  startExecution(input: StartExecutionInput): Promise<ClaimDto>;
  cancelClaim(input: CancelClaimInput): Promise<ClaimDto>;
  confirmExecution(input: ConfirmExecutionInput): Promise<ClaimDto>;
  confirmReplacement(input: ConfirmReplacementInput): Promise<ReplacementResultDto>;
  reviseResolution(input: ReviseResolutionInput): Promise<ClaimResolutionDto>;
  addClaimEvidence(input: AddClaimEvidenceInput): Promise<ClaimDto>;
  removeClaimEvidence(input: RemoveClaimEvidenceInput): Promise<ClaimDto>;
  addEvidence(input: AddClaimEvidenceInput): Promise<ClaimDto>;
  removeEvidence(input: RemoveClaimEvidenceInput): Promise<ClaimDto>;
  getClaim(claimId: string): Promise<ClaimDto | null>;
  listClaims(
    filter?: ListClaimsQuery | Omit<ListClaimsFilter, "limit" | "offset">,
  ): Promise<CursorPage<ClaimDto>>;
  getResolution(claimId: string): Promise<ClaimResolutionDto | null>;
  listResolutionRevisions(claimId: string): Promise<readonly ClaimResolutionDto[]>;
  getClaimExecutions(claimId: string): Promise<readonly ClaimExecutionDto[]>;
  getCoverageTransfer(transferId: string): Promise<CoverageTransferDto | null>;
  listCoverageTransfersByGrant(grantId: string): Promise<readonly CoverageTransferDto[]>;
  listTransfersByGrant(grantId: string): Promise<readonly CoverageTransferDto[]>;
  getCoverageTransfers(grantId: string): Promise<readonly CoverageTransferDto[]>;
  listCoverageTransfersByClaim(claimId: string): Promise<readonly CoverageTransferDto[]>;
  listTransfersByClaim(claimId: string): Promise<readonly CoverageTransferDto[]>;
  getClaimHistory(claimId: string): Promise<ClaimHistoryDto | null>;
  getReplacementHistory(input: ReplacementHistoryQuery): Promise<readonly CoverageTransferDto[]>;
}

export interface WarrantyFactsGroup {
  consumeBillingFact(envelope: BillingWarrantyFactEnvelope): Promise<WarrantyFactConsumeResult>;
}

/**
 * Fachada unica del motor Warranty: agrupa comandos y consultas explicitos por responsabilidad.
 * El host la instancia por ambito autorizado (`CompanyScope`); el scope y el actor viven en el
 * store/UoW y nunca en los DTO de negocio.
 */
export class Warranty {
  readonly policies: WarrantyPoliciesGroup;
  readonly assignments: WarrantyAssignmentsGroup;
  readonly grants: WarrantyGrantsGroup;
  readonly claims: WarrantyClaimsGroup;
  readonly facts: WarrantyFactsGroup;

  constructor(options: WarrantyOptions) {
    if (typeof options !== "object" || options === null || Array.isArray(options)) {
      throw new TypeError("Warranty requires an options object");
    }
    const store = requireStore(options.store);
    requireClock(options.clock);
    requireIdGenerator(options.idGenerator);

    const policyCommands = new PolicyCommands(store, {
      idGenerator: options.idGenerator,
    } satisfies PolicyCommandsOptions);
    const assignmentCommands = new AssignmentCommands(store, {
      idGenerator: options.idGenerator,
    } satisfies AssignmentCommandsOptions);
    const policyQueries = new PolicyQueries(store);
    const grantCommands = new GrantCommands(store, {
      idGenerator: options.idGenerator,
      clock: options.clock,
    });
    const grantQueries = new GrantQueries(store);
    const claimCommands = new ClaimCommands(store, {
      idGenerator: options.idGenerator,
      clock: options.clock,
    });
    const claimQueries = new ClaimQueries(store);
    const factCommands = new WarrantyFactCommands(store, {
      idGenerator: options.idGenerator,
      clock: options.clock,
    });
    const readModels = new ReadModelQueries(store);
    const readSnapshot = <T>(work: () => Promise<T>): Promise<T> =>
      runWithReadSnapshot(store, work);

    this.policies = Object.freeze<WarrantyPoliciesGroup>({
      createPolicy: (input) => policyCommands.createPolicy(input),
      revisePolicy: (input) => policyCommands.revisePolicy(input),
      activatePolicy: (policyId, expectedVersion) =>
        expectedVersion === undefined
          ? policyCommands.activatePolicy(policyId)
          : policyCommands.activatePolicy(policyId, expectedVersion),
      deactivatePolicy: (policyId, expectedVersion) =>
        expectedVersion === undefined
          ? policyCommands.deactivatePolicy(policyId)
          : policyCommands.deactivatePolicy(policyId, expectedVersion),
      createPolicySnapshot: (input) => policyCommands.createPolicySnapshot(input),
      getPolicy: (policyId) => readSnapshot(() => policyQueries.getPolicy(policyId)),
      listPolicies: (filter) => readSnapshot(() => readModels.listPolicies(filter)),
      getApplicablePolicies: (input) => readSnapshot(() => readModels.getApplicablePolicies(input)),
      getPolicySnapshot: (input) => readSnapshot(() => policyQueries.getPolicySnapshot(input)),
    });

    this.assignments = Object.freeze<WarrantyAssignmentsGroup>({
      assignPolicy: (input) => assignmentCommands.assignPolicy(input),
      assignPoliciesBulk: (input) => assignmentCommands.assignPoliciesBulk(input),
      activateAssignment: (assignmentId) => assignmentCommands.activateAssignment(assignmentId),
      deactivateAssignment: (assignmentId) => assignmentCommands.deactivateAssignment(assignmentId),
    });

    this.grants = Object.freeze<WarrantyGrantsGroup>({
      registerGrant: (input) => grantCommands.registerGrant(input),
      registerManualGrant: (input) => grantCommands.registerManualGrant(input),
      registerCustomGrant: (input) => grantCommands.registerCustomGrant(input),
      importGrant: (input) => grantCommands.importGrant(input),
      addEvidence: (input) => grantCommands.addEvidence(input),
      removeEvidence: (input) => grantCommands.removeEvidence(input),
      activateGrant: (input) => grantCommands.activateGrant(input),
      activateFromInvoiceFact: (input) => grantCommands.activateFromInvoiceFact(input),
      activateFromActivationFact: (input) => grantCommands.activateFromActivationFact(input),
      correctGrantDates: (input) => grantCommands.correctGrantDates(input),
      cancelGrant: (input) => grantCommands.cancelGrant(input),
      getGrant: (grantId) => readSnapshot(() => grantQueries.getGrant(grantId)),
      getCoverage: (input) => readSnapshot(() => grantQueries.getCoverage(input)),
      listGrants: (filter) => readSnapshot(() => readModels.listGrants(filter)),
      listCoverage: (filter) => readSnapshot(() => readModels.listCoverage(filter)),
      listExpiringGrants: (input) => readSnapshot(() => readModels.listExpiringGrants(input)),
      findGrantsByUnit: (unitId) => readSnapshot(() => grantQueries.findGrantsByUnit(unitId)),
      findGrantsByPhysicalReference: (type, value) =>
        readSnapshot(() => grantQueries.findGrantsByPhysicalReference(type, value)),
    });

    this.claims = Object.freeze<WarrantyClaimsGroup>({
      openClaim: (input) => claimCommands.openClaim(input),
      startClaimReview: (input) => claimCommands.startClaimReview(input),
      approveClaim: (input) => claimCommands.approveClaim(input),
      rejectClaim: (input) => claimCommands.rejectClaim(input),
      startExecution: (input) => claimCommands.startExecution(input),
      cancelClaim: (input) => claimCommands.cancelClaim(input),
      confirmExecution: (input) => claimCommands.confirmExecution(input),
      confirmReplacement: (input) => claimCommands.confirmReplacement(input),
      reviseResolution: (input) => claimCommands.reviseResolution(input),
      addClaimEvidence: (input) => claimCommands.addClaimEvidence(input),
      removeClaimEvidence: (input) => claimCommands.removeClaimEvidence(input),
      addEvidence: (input) => claimCommands.addClaimEvidence(input),
      removeEvidence: (input) => claimCommands.removeClaimEvidence(input),
      getClaim: (claimId) => readSnapshot(() => claimQueries.getClaim(claimId)),
      listClaims: (filter) => readSnapshot(() => readModels.listClaims(filter)),
      getResolution: (claimId) => readSnapshot(() => claimQueries.getResolution(claimId)),
      listResolutionRevisions: (claimId) =>
        readSnapshot(() => claimQueries.listResolutionRevisions(claimId)),
      getClaimExecutions: (claimId) => readSnapshot(() => claimQueries.getClaimExecutions(claimId)),
      getCoverageTransfer: (transferId) =>
        readSnapshot(() => claimQueries.getCoverageTransfer(transferId)),
      listCoverageTransfersByGrant: (grantId) =>
        readSnapshot(() => claimQueries.listCoverageTransfersByGrant(grantId)),
      listTransfersByGrant: (grantId) =>
        readSnapshot(() => claimQueries.listTransfersByGrant(grantId)),
      getCoverageTransfers: (grantId) =>
        readSnapshot(() => claimQueries.getCoverageTransfers(grantId)),
      listCoverageTransfersByClaim: (claimId) =>
        readSnapshot(() => claimQueries.listCoverageTransfersByClaim(claimId)),
      listTransfersByClaim: (claimId) =>
        readSnapshot(() => claimQueries.listTransfersByClaim(claimId)),
      getClaimHistory: (claimId) => readSnapshot(() => claimQueries.getClaimHistory(claimId)),
      getReplacementHistory: (input) =>
        readSnapshot(() => claimQueries.getReplacementHistory(input)),
    });

    this.facts = Object.freeze<WarrantyFactsGroup>({
      consumeBillingFact: (envelope) => factCommands.consumeBillingFact(envelope),
    });
  }
}

/** Crea la fachada Warranty con dependencias explicitas del host. */
export function createWarrantyEngine(options: WarrantyOptions): Warranty {
  return new Warranty(options);
}

function requireStore(store: unknown): WarrantyEngineStore {
  if (typeof store !== "object" || store === null || Array.isArray(store)) {
    throw new TypeError("Warranty requires a store object");
  }
  const candidate = store as Record<string, unknown>;
  try {
    CompanyScope.from(candidate.scope);
  } catch (error) {
    throw new TypeError("Warranty store requires a valid CompanyScope", { cause: error });
  }
  if (typeof candidate.run !== "function") {
    throw new TypeError("Warranty store requires a run(scope, work) unit of work");
  }
  if (
    candidate.withReadSnapshot !== undefined &&
    typeof candidate.withReadSnapshot !== "function"
  ) {
    throw new TypeError("Warranty store withReadSnapshot must be a function");
  }
  const readModels = candidate.readModels;
  if (typeof readModels !== "object" || readModels === null) {
    throw new TypeError("Warranty store requires readModels");
  }
  for (const method of [
    "listPolicies",
    "getApplicablePolicies",
    "listGrants",
    "listCoverage",
    "listExpiringGrants",
    "listClaims",
  ] as const) {
    if (typeof (readModels as Record<string, unknown>)[method] !== "function") {
      throw new TypeError(`Warranty readModels requires ${method}`);
    }
  }
  return store as WarrantyEngineStore;
}

function requireClock(clock: unknown): asserts clock is Clock {
  if (typeof clock !== "object" || clock === null) {
    throw new TypeError("Warranty requires a clock with now()");
  }
  if (typeof (clock as { readonly now?: unknown }).now !== "function") {
    throw new TypeError("Warranty requires a clock with now()");
  }
}

function requireIdGenerator(idGenerator: unknown): asserts idGenerator is IdGenerator {
  if (typeof idGenerator !== "object" || idGenerator === null) {
    throw new TypeError("Warranty requires an idGenerator with newId()");
  }
  if (typeof (idGenerator as { readonly newId?: unknown }).newId !== "function") {
    throw new TypeError("Warranty requires an idGenerator with newId()");
  }
}

export type { GrantFactOutcomeDto, ReturnFactOutcomeDto };
