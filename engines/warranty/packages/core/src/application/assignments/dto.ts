export interface AssignmentDto {
  readonly id: string;
  readonly policyId: string;
  readonly sellableId: string;
  readonly counterpartyId?: string;
  readonly active: boolean;
}

export interface AssignPolicyInput {
  readonly id?: string;
  readonly policyId: string;
  readonly sellableId: string;
  readonly counterpartyId?: string | null;
  readonly active?: boolean;
}

export interface AssignPoliciesBulkInput {
  readonly policyId: string;
  readonly sellableIds: readonly string[];
  readonly counterpartyId?: string | null;
  readonly active?: boolean;
}

export interface BulkAssignmentItemDto {
  readonly sellableId: string;
  readonly status: "created" | "existing";
  readonly assignment: AssignmentDto;
}

export interface AssignPoliciesBulkResultDto {
  readonly policyId: string;
  readonly created: readonly AssignmentDto[];
  readonly existing: readonly AssignmentDto[];
  readonly items: readonly BulkAssignmentItemDto[];
}
