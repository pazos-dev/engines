import { TextRules } from "../shared/rules/text.js";
import { LineId } from "../lines/value-objects/line-id.js";
import type { AuthorizedLine, AuthorizedLineDto } from "./dto.js";
import { AuthorizationError } from "./errors.js";

export const AUTHORIZATION_DECISIONS = Object.freeze(["approved", "rejected"] as const);
export type AuthorizationDecision = (typeof AUTHORIZATION_DECISIONS)[number];

/** Quien origina la decision: el cliente, o el propio taller en una orden interna (R2). */
export type AuthorizationSource = "customer" | "internal";

export class AuthorizationRules {
  private constructor() {}

  static requireText(value: unknown): string {
    return TextRules.requireText(value, () => AuthorizationError.invalid());
  }

  static requireLines(lines: readonly AuthorizedLineDto[]): readonly AuthorizedLine[] {
    const invalid = () => AuthorizationError.invalidLines();
    if (!Array.isArray(lines) || lines.length === 0) throw invalid();
    // Array.from convierte los huecos en undefined, que map saltearia.
    const parsed = Array.from(lines as readonly AuthorizedLineDto[]).map((entry) => {
      const revision = entry?.revision;
      if (!Number.isSafeInteger(revision) || revision < 1) throw invalid();
      return Object.freeze({ lineId: new LineId(entry.lineId), revision });
    });
    if (new Set(parsed.map((entry) => entry.lineId.value)).size !== parsed.length) {
      throw invalid();
    }
    return Object.freeze(parsed);
  }
}
