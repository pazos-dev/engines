import {
  AssignmentId,
  CounterpartyId,
  PolicyCoverage,
  PolicyId,
  SellableId,
  Term,
  WarrantyPolicy,
  WarrantyPolicyAssignment,
  WarrantyPolicySnapshot,
} from "@pazos-dev/warranty-core/internal";

import { WarrantyPostgresError } from "./errors.js";

export interface PolicyRow {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly direction: string;
  readonly starts_on: string;
  readonly term_length: string;
  readonly term_unit: string;
  readonly coverage: unknown;
  readonly replacement_policy: string;
  readonly active: boolean;
  readonly version: number;
}

export interface AssignmentRow {
  readonly id: string;
  readonly policy_id: string;
  readonly sellable_id: string;
  readonly counterparty_id: string | null;
  readonly active: boolean;
}

export interface SnapshotRow {
  readonly policy_id: string;
  readonly policy_version: number;
  readonly schema_version: number;
  readonly name: string;
  readonly description: string | null;
  readonly direction: string;
  readonly starts_on: string;
  readonly term_length: string;
  readonly term_unit: string;
  readonly coverage: unknown;
  readonly replacement_policy: string;
  readonly tracking: string;
}

export function policyFromRow(row: PolicyRow): WarrantyPolicy {
  try {
    return WarrantyPolicy.rehydrate({
      id: PolicyId.from(row.id),
      name: row.name,
      ...(row.description !== null ? { description: row.description } : {}),
      direction: row.direction,
      startsOn: row.starts_on,
      term: new Term(termLengthFromRow(row.term_length), row.term_unit),
      coverage: coverageFromRow(row.coverage),
      replacementPolicy: row.replacement_policy,
      active: row.active,
      version: row.version,
    });
  } catch (error) {
    throw invalidRow("policy", row.id, error);
  }
}

export function assignmentFromRow(row: AssignmentRow): WarrantyPolicyAssignment {
  try {
    return WarrantyPolicyAssignment.create({
      id: AssignmentId.from(row.id),
      policyId: PolicyId.from(row.policy_id),
      sellableId: SellableId.from(row.sellable_id),
      ...(row.counterparty_id !== null
        ? { counterpartyId: CounterpartyId.from(row.counterparty_id) }
        : {}),
      active: row.active,
    });
  } catch (error) {
    throw invalidRow("policy assignment", row.id, error);
  }
}

export function snapshotFromRow(row: SnapshotRow): WarrantyPolicySnapshot {
  try {
    return WarrantyPolicySnapshot.rehydrate({
      policyId: PolicyId.from(row.policy_id),
      policyVersion: row.policy_version,
      schemaVersion: row.schema_version,
      name: row.name,
      ...(row.description !== null ? { description: row.description } : {}),
      direction: row.direction,
      startsOn: row.starts_on,
      term: new Term(termLengthFromRow(row.term_length), row.term_unit),
      coverage: coverageFromRow(row.coverage),
      replacementPolicy: row.replacement_policy,
      tracking: row.tracking,
    });
  } catch (error) {
    throw invalidRow("policy snapshot", row.policy_id, error);
  }
}

function coverageFromRow(value: unknown): PolicyCoverage {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("coverage must be an object");
  }
  const candidate = value as {
    readonly description?: unknown;
    readonly inclusions?: unknown;
    readonly exclusions?: unknown;
  };
  if (typeof candidate.description !== "string") {
    throw new Error("coverage description must be a string");
  }
  return new PolicyCoverage({
    description: candidate.description,
    inclusions: textListFromRow(candidate.inclusions, "inclusions"),
    exclusions: textListFromRow(candidate.exclusions, "exclusions"),
  });
}

function textListFromRow(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) {
    throw new Error(`coverage ${field} must be a list`);
  }
  const items: readonly unknown[] = value;
  return items.map((item) => {
    if (typeof item !== "string") {
      throw new Error(`coverage ${field} must contain strings`);
    }
    return item;
  });
}

function termLengthFromRow(value: string): number {
  if (!/^[0-9]+$/.test(value)) {
    throw new Error("term_length must be a positive integer");
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error("term_length is outside the supported integer range");
  }
  return parsed;
}

function invalidRow(label: string, id: string, error: unknown): WarrantyPostgresError {
  return WarrantyPostgresError.invalidRow(
    `could not rebuild ${label} ${id} from its row: ${error instanceof Error ? error.message : String(error)}`,
    { cause: error },
  );
}
