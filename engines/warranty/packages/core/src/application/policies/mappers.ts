import type { WarrantyPolicy, WarrantyPolicySnapshot } from "../../domain/index.js";
import type { PolicyCoverageDto, PolicyDto, PolicySnapshotDto, PolicyTermDto } from "./dto.js";

export function policyToDto(policy: WarrantyPolicy): PolicyDto {
  return {
    id: policy.id.value,
    name: policy.name,
    ...(policy.description !== undefined ? { description: policy.description } : {}),
    direction: policy.direction,
    startsOn: policy.startsOn,
    term: termToDto(policy.term.length, policy.term.unit),
    coverage: coverageToDto(
      policy.coverage.description,
      policy.coverage.inclusions,
      policy.coverage.exclusions,
    ),
    replacementPolicy: policy.replacementPolicy,
    active: policy.active,
    version: policy.version,
  };
}

export function policySnapshotToDto(snapshot: WarrantyPolicySnapshot): PolicySnapshotDto {
  if (snapshot.policyId === undefined || snapshot.policyVersion === undefined) {
    throw new Error("policy snapshot DTO requires a policy id and version");
  }
  return {
    policyId: snapshot.policyId.value,
    policyVersion: snapshot.policyVersion,
    schemaVersion: snapshot.schemaVersion,
    name: snapshot.name,
    ...(snapshot.description !== undefined ? { description: snapshot.description } : {}),
    direction: snapshot.direction,
    startsOn: snapshot.startsOn,
    term: termToDto(snapshot.term.length, snapshot.term.unit),
    coverage: coverageToDto(
      snapshot.coverage.description,
      snapshot.coverage.inclusions,
      snapshot.coverage.exclusions,
    ),
    replacementPolicy: snapshot.replacementPolicy,
    tracking: snapshot.tracking,
  };
}

function termToDto(length: number, unit: PolicyTermDto["unit"]): PolicyTermDto {
  return { length, unit };
}

function coverageToDto(
  description: string,
  inclusions: readonly string[],
  exclusions: readonly string[],
): PolicyCoverageDto {
  return {
    description,
    inclusions: [...inclusions],
    exclusions: [...exclusions],
  };
}
