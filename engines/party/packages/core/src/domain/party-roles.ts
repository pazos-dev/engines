import { describeValue } from "./describe-value.js";
import { PartyError } from "./errors.js";

export type PartyRole = "customer" | "supplier";

const ROLES: readonly PartyRole[] = ["customer", "supplier"];

/** Normaliza los roles a la lista canonica sin duplicados y con al menos un rol. */
export function normalizeRoles(input: unknown): readonly PartyRole[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw PartyError.invalidRoles(
      `party roles must be a non-empty list, received ${describeValue(input)}`,
    );
  }

  const present = new Set<PartyRole>();
  for (const raw of input) {
    if (typeof raw !== "string" || !ROLES.includes(raw as PartyRole)) {
      throw PartyError.invalidRoles(
        `role must be one of ${ROLES.join(", ")}, received ${describeValue(raw)}`,
      );
    }
    if (present.has(raw as PartyRole)) {
      throw PartyError.invalidRoles(`role ${raw} is duplicated`);
    }
    present.add(raw as PartyRole);
  }

  return Object.freeze(ROLES.filter((role) => present.has(role)));
}
