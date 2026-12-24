import type {
  Direction,
  PolicyStartsOn,
  ReplacementPolicy,
  TermUnit,
  TrackingMode,
} from "../../domain/index.js";

export interface PolicyTermDto {
  readonly length: number;
  readonly unit: TermUnit;
}

export interface PolicyCoverageInput {
  readonly description: string;
  readonly inclusions?: readonly string[] | undefined;
  readonly exclusions?: readonly string[] | undefined;
}

export interface PolicyCoverageDto {
  readonly description: string;
  readonly inclusions: readonly string[];
  readonly exclusions: readonly string[];
}

export interface PolicyDto {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly direction: Direction;
  readonly startsOn: PolicyStartsOn;
  readonly term: PolicyTermDto;
  readonly coverage: PolicyCoverageDto;
  readonly replacementPolicy: ReplacementPolicy;
  readonly active: boolean;
  readonly version: number;
}

export interface CreatePolicyInput {
  readonly id?: string;
  readonly name: string;
  readonly description?: string | null;
  readonly direction: Direction;
  readonly startsOn: PolicyStartsOn;
  readonly term: PolicyTermDto;
  readonly coverage: PolicyCoverageInput;
  readonly replacementPolicy: ReplacementPolicy;
  readonly active?: boolean;
}

export interface RevisePolicyInput {
  readonly policyId: string;
  readonly expectedVersion?: number;
  readonly name?: string;
  readonly description?: string | null;
  readonly direction?: Direction;
  readonly startsOn?: PolicyStartsOn;
  readonly term?: PolicyTermDto;
  readonly coverage?: PolicyCoverageInput;
  readonly replacementPolicy?: ReplacementPolicy;
}

export interface PolicySnapshotDto {
  readonly policyId: string;
  readonly policyVersion: number;
  readonly schemaVersion: number;
  readonly name: string;
  readonly description?: string;
  readonly direction: Direction;
  readonly startsOn: PolicyStartsOn;
  readonly term: PolicyTermDto;
  readonly coverage: PolicyCoverageDto;
  readonly replacementPolicy: ReplacementPolicy;
  readonly tracking: TrackingMode;
}

export interface CreatePolicySnapshotInput {
  readonly policyId: string;
  readonly tracking: TrackingMode;
}

export interface GetPolicySnapshotInput {
  readonly policyId: string;
  readonly policyVersion: number;
  readonly tracking: TrackingMode;
}

export interface ListPoliciesFilter {
  readonly direction?: Direction;
  readonly activeOnly?: boolean;
  readonly sellableId?: string;
}

export interface GetApplicablePoliciesInput {
  readonly direction: Direction;
  readonly sellableId: string;
  readonly counterpartyId?: string | null;
}

export interface ApplicableAssignmentDto {
  readonly assignmentId: string;
  readonly specificity: "general" | "counterparty";
}

export interface ApplicablePolicyDto {
  readonly policy: PolicyDto;
  readonly assignments: readonly ApplicableAssignmentDto[];
}
