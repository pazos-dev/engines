import type { Money } from "@pazos-dev/money";

import { IntegrationError } from "./errors.js";

export const POSTING_ROLES = [
  "accounts-receivable",
  "sales-revenue",
  "output-tax",
  "accounts-payable",
  "purchase-cost",
  "input-tax",
] as const;

export type PostingRole = (typeof POSTING_ROLES)[number];
export type PostingSide = "debit" | "credit";

export interface PostingJobLineProps {
  readonly role: PostingRole;
  readonly side: PostingSide;
  readonly amount: Money;
  readonly description?: string | null | undefined;
}

/** Linea inmutable de un hecho contable: rol comercial, lado y importe exacto positivo. */
export class PostingJobLine {
  readonly role: PostingRole;
  readonly side: PostingSide;
  readonly amount: Money;
  readonly description: string | null;

  constructor(props: PostingJobLineProps) {
    if (typeof props !== "object" || props === null) {
      throw IntegrationError.invalidLine("expected an object");
    }
    if (typeof props.role !== "string" || !POSTING_ROLES.includes(props.role as PostingRole)) {
      throw IntegrationError.invalidLine(`unsupported role ${String(props.role)}`);
    }
    this.role = props.role as PostingRole;
    if (props.side !== "debit" && props.side !== "credit") {
      throw IntegrationError.invalidLine(`unsupported side ${String(props.side)}`);
    }
    this.side = props.side;
    if (
      typeof props.amount !== "object" ||
      props.amount === null ||
      typeof props.amount.minorUnits !== "bigint"
    ) {
      throw IntegrationError.invalidLine("amount must be a Money");
    }
    if (props.amount.minorUnits <= 0n) {
      throw IntegrationError.invalidLine("amount must be strictly positive");
    }
    this.amount = props.amount;
    this.description = normalizeDescription(props.description);
    Object.freeze(this);
  }
}

function normalizeDescription(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw IntegrationError.invalidLine("description must be a non-empty string when present");
  }
  return value.trim();
}
