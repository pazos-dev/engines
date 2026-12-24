import { IntegrationError } from "./errors.js";
import { POSTING_ROLES, type PostingRole } from "./posting-job-line.js";

export type AccountingAccounts = Readonly<Partial<Record<PostingRole, string>>>;

export interface AccountingMappingProps {
  readonly ledgerId: string;
  readonly journalId: string;
  readonly accounts: AccountingAccounts;
}

/** Mapeo contable por empresa: libro, diario e identificadores opacos por rol comercial. */
export class AccountingMapping {
  readonly ledgerId: string;
  readonly journalId: string;
  readonly accounts: AccountingAccounts;

  constructor(props: AccountingMappingProps) {
    if (typeof props !== "object" || props === null) {
      throw IntegrationError.invalidMapping("expected an object");
    }
    this.ledgerId = requireText(props.ledgerId, "ledgerId");
    this.journalId = requireText(props.journalId, "journalId");
    this.accounts = normalizeAccounts(props.accounts);
    Object.freeze(this);
  }

  accountFor(role: PostingRole): string | null {
    return this.accounts[role] ?? null;
  }
}

function normalizeAccounts(value: unknown): AccountingAccounts {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw IntegrationError.invalidMapping("accounts must be an object");
  }
  const result: Partial<Record<PostingRole, string>> = {};
  for (const [role, accountId] of Object.entries(value as Record<string, unknown>)) {
    if (!POSTING_ROLES.includes(role as PostingRole)) {
      throw IntegrationError.invalidMapping(`unsupported role ${role}`);
    }
    if (typeof accountId !== "string" || accountId.trim() === "") {
      throw IntegrationError.invalidMapping(`role ${role} needs a non-empty accountId`);
    }
    result[role as PostingRole] = accountId.trim();
  }
  return Object.freeze(result);
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw IntegrationError.invalidMapping(`${field} must be a non-empty string`);
  }
  return value.trim();
}
