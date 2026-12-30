import type { Currency } from "@pazos-dev/money";
import type { CreateAccountDto } from "./dto.js";
import { AccountRules, type AccountKind, type AccountState } from "./rules.js";
import { AccountId } from "./value-objects/account-id.js";

/** Cuenta inmutable de caja o banco con moneda, estado y referencia contable opaca (DT1). */
export class Account {
  readonly id: AccountId;
  readonly kind: AccountKind;
  readonly currency: Currency;
  readonly state: AccountState;
  readonly accountingReference: string | null;

  constructor(dto: CreateAccountDto) {
    this.id = new AccountId(dto.id);
    this.kind = AccountRules.kind(dto.kind);
    this.currency = AccountRules.currency(dto.currency);
    this.state = AccountRules.state(dto.state);
    this.accountingReference = AccountRules.accountingReference(dto.accountingReference);
    Object.freeze(this);
  }

  close(): Account {
    AccountRules.assertOpen(this.state, this.id.value);
    return new Account({
      id: this.id.value,
      kind: this.kind,
      currency: this.currency,
      state: "closed",
      accountingReference: this.accountingReference,
    });
  }

  equals(other: Account): boolean {
    return other instanceof Account && this.id.equals(other.id);
  }
}
