import type { CursorPage } from "../shared/pagination/page.js";
import type { ApplicablePolicyDto, PolicyDto } from "../policies/dto.js";
import type { GrantCoverageDto, GrantDto } from "../grants/dto.js";
import type { ClaimDto } from "../claims/dto.js";
import type {
  ApplicablePoliciesQuery,
  ListClaimsQuery,
  ListCoverageQuery,
  ListExpiringGrantsQuery,
  ListGrantsQuery,
  ListPoliciesQuery,
} from "./dto.js";

/** Read models paginados por cursor opaco; las implementaciones proyectan DTO sin rehidratar agregados. */
export interface WarrantyReadModel {
  listPolicies(filter?: ListPoliciesQuery): Promise<CursorPage<PolicyDto>>;
  getApplicablePolicies(input: ApplicablePoliciesQuery): Promise<CursorPage<ApplicablePolicyDto>>;
  listGrants(filter?: ListGrantsQuery): Promise<CursorPage<GrantDto>>;
  listCoverage(filter: ListCoverageQuery): Promise<CursorPage<GrantCoverageDto>>;
  listExpiringGrants(input: ListExpiringGrantsQuery): Promise<CursorPage<GrantCoverageDto>>;
  listClaims(filter?: ListClaimsQuery): Promise<CursorPage<ClaimDto>>;
}
