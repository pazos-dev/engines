import { describeValue } from "./describe-value.js";
import { PartyError } from "./errors.js";
import { FiscalAddress } from "./fiscal-address.js";
import { FiscalIdentification } from "./fiscal-identification.js";
import { PartyId } from "./party-id.js";
import { normalizeRoles, type PartyRole } from "./party-roles.js";
import type { PartyKind, PartySnapshot } from "./party-snapshot.js";

export interface PartyProps {
  readonly id: PartyId;
  readonly kind: PartyKind;
  readonly name: string;
  readonly taxId: FiscalIdentification;
  readonly addresses: readonly FiscalAddress[];
  readonly taxCondition?: string | undefined;
  readonly contactEmail?: string | undefined;
  readonly contactPhone?: string | undefined;
  readonly roles: readonly PartyRole[];
  readonly defaultPriceListId?: string | undefined;
  readonly active: boolean;
}

export interface PartyPatch {
  readonly kind?: PartyKind;
  readonly name?: string;
  readonly taxId?: FiscalIdentification;
  readonly addresses?: readonly FiscalAddress[];
  readonly taxCondition?: string | null;
  readonly contactEmail?: string | null;
  readonly contactPhone?: string | null;
  readonly defaultPriceListId?: string | null;
}

const KINDS: readonly PartyKind[] = ["person", "company"];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_PATTERN = /^[0-9+()\-\s]{5,30}$/;

/**
 * Tercero inmutable: persona o empresa que puede ser cliente y proveedor a la vez.
 * Valida todo al construir y devuelve copias nuevas en cada cambio.
 */
export class Party {
  readonly #id: PartyId;
  readonly #kind: PartyKind;
  readonly #name: string;
  readonly #taxId: FiscalIdentification;
  readonly #addresses: readonly FiscalAddress[];
  readonly #taxCondition: string | undefined;
  readonly #contactEmail: string | undefined;
  readonly #contactPhone: string | undefined;
  readonly #roles: readonly PartyRole[];
  readonly #defaultPriceListId: string | undefined;
  readonly #active: boolean;

  private constructor(
    id: PartyId,
    kind: PartyKind,
    name: string,
    taxId: FiscalIdentification,
    addresses: readonly FiscalAddress[],
    taxCondition: string | undefined,
    contactEmail: string | undefined,
    contactPhone: string | undefined,
    roles: readonly PartyRole[],
    defaultPriceListId: string | undefined,
    active: boolean,
  ) {
    this.#id = id;
    this.#kind = kind;
    this.#name = name;
    this.#taxId = taxId;
    this.#addresses = addresses;
    this.#taxCondition = taxCondition;
    this.#contactEmail = contactEmail;
    this.#contactPhone = contactPhone;
    this.#roles = roles;
    this.#defaultPriceListId = defaultPriceListId;
    this.#active = active;
    Object.freeze(this);
  }

  static create(props: PartyProps): Party {
    if (typeof props !== "object" || props === null) {
      throw PartyError.invalidParty(
        `party props must be an object, received ${describeValue(props)}`,
      );
    }

    return new Party(
      requireId(props.id),
      requireKind(props.kind),
      requireName(props.name),
      requireTaxId(props.taxId),
      requireAddresses(props.addresses),
      optionalCondition(props.taxCondition, "taxCondition"),
      requireOptionalEmail(props.contactEmail),
      requireOptionalPhone(props.contactPhone),
      normalizeRoles(props.roles),
      optionalCondition(props.defaultPriceListId, "defaultPriceListId"),
      requireActive(props.active),
    );
  }

  get id(): PartyId {
    return this.#id;
  }

  get kind(): PartyKind {
    return this.#kind;
  }

  get name(): string {
    return this.#name;
  }

  get taxId(): FiscalIdentification {
    return this.#taxId;
  }

  get addresses(): readonly FiscalAddress[] {
    return this.#addresses;
  }

  get taxCondition(): string | undefined {
    return this.#taxCondition;
  }

  get contactEmail(): string | undefined {
    return this.#contactEmail;
  }

  get contactPhone(): string | undefined {
    return this.#contactPhone;
  }

  get roles(): readonly PartyRole[] {
    return this.#roles;
  }

  get defaultPriceListId(): string | undefined {
    return this.#defaultPriceListId;
  }

  get active(): boolean {
    return this.#active;
  }

  hasRole(role: PartyRole): boolean {
    return this.#roles.includes(role);
  }

  withRoles(roles: unknown): Party {
    return new Party(
      this.#id,
      this.#kind,
      this.#name,
      this.#taxId,
      this.#addresses,
      this.#taxCondition,
      this.#contactEmail,
      this.#contactPhone,
      normalizeRoles(roles),
      this.#defaultPriceListId,
      this.#active,
    );
  }

  withActive(active: boolean): Party {
    return new Party(
      this.#id,
      this.#kind,
      this.#name,
      this.#taxId,
      this.#addresses,
      this.#taxCondition,
      this.#contactEmail,
      this.#contactPhone,
      this.#roles,
      this.#defaultPriceListId,
      requireActive(active),
    );
  }

  update(patch: PartyPatch): Party {
    if (typeof patch !== "object" || patch === null) {
      throw PartyError.invalidParty(
        `party patch must be an object, received ${describeValue(patch)}`,
      );
    }

    return new Party(
      this.#id,
      patch.kind === undefined ? this.#kind : requireKind(patch.kind),
      patch.name === undefined ? this.#name : requireName(patch.name),
      patch.taxId === undefined ? this.#taxId : requireTaxId(patch.taxId),
      patch.addresses === undefined ? this.#addresses : requireAddresses(patch.addresses),
      patch.taxCondition === undefined
        ? this.#taxCondition
        : optionalCondition(patch.taxCondition, "taxCondition"),
      patch.contactEmail === undefined
        ? this.#contactEmail
        : requireOptionalEmail(patch.contactEmail ?? undefined),
      patch.contactPhone === undefined
        ? this.#contactPhone
        : requireOptionalPhone(patch.contactPhone ?? undefined),
      this.#roles,
      patch.defaultPriceListId === undefined
        ? this.#defaultPriceListId
        : optionalCondition(patch.defaultPriceListId, "defaultPriceListId"),
      this.#active,
    );
  }

  snapshot(): PartySnapshot {
    const primary = this.#addresses.find((address) => address.isPrimary);
    if (primary === undefined) {
      throw PartyError.invalidAddress("party has no primary address to snapshot");
    }

    return Object.freeze({
      partyId: this.#id,
      kind: this.#kind,
      name: this.#name,
      taxId: this.#taxId,
      fiscalAddress: primary,
      ...(this.#taxCondition !== undefined ? { taxCondition: this.#taxCondition } : {}),
    });
  }
}

function requireId(value: unknown): PartyId {
  if (!(value instanceof PartyId)) {
    throw PartyError.invalidParty(`party id must be a PartyId, received ${describeValue(value)}`);
  }
  return value;
}

function requireKind(value: unknown): PartyKind {
  if (typeof value !== "string" || !KINDS.includes(value as PartyKind)) {
    throw PartyError.invalidParty(
      `party kind must be person or company, received ${describeValue(value)}`,
    );
  }
  return value as PartyKind;
}

function requireName(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw PartyError.invalidParty(
      `party name must be a non-empty string, received ${describeValue(value)}`,
    );
  }
  return value.trim();
}

function requireTaxId(value: unknown): FiscalIdentification {
  if (!(value instanceof FiscalIdentification)) {
    throw PartyError.invalidParty(
      `party taxId must be a FiscalIdentification, received ${describeValue(value)}`,
    );
  }
  return value;
}

function requireAddresses(value: unknown): readonly FiscalAddress[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw PartyError.invalidAddress(
      `party addresses must be a non-empty list, received ${describeValue(value)}`,
    );
  }
  for (const address of value) {
    if (!(address instanceof FiscalAddress)) {
      throw PartyError.invalidAddress(
        `every address must be a FiscalAddress, received ${describeValue(address)}`,
      );
    }
  }
  const primaryCount = value.filter((address) => address.isPrimary).length;
  if (primaryCount !== 1) {
    throw PartyError.invalidAddress(
      `party must have exactly one primary address, found ${primaryCount}`,
    );
  }
  return Object.freeze([...value]);
}

function requireActive(value: unknown): boolean {
  if (typeof value !== "boolean") {
    throw PartyError.invalidParty(`active must be a boolean, received ${describeValue(value)}`);
  }
  return value;
}

function requireOptionalEmail(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !EMAIL_PATTERN.test(value.trim())) {
    throw PartyError.invalidParty(
      `contactEmail must be an email, received ${describeValue(value)}`,
    );
  }
  return value.trim();
}

function requireOptionalPhone(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const phone = typeof value === "string" ? value.trim() : "";
  if (!PHONE_PATTERN.test(phone)) {
    throw PartyError.invalidParty(
      `contactPhone must be a phone number, received ${describeValue(value)}`,
    );
  }
  return phone;
}

function optionalCondition(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw PartyError.invalidParty(
      `${field} must be a non-empty string when present, received ${describeValue(value)}`,
    );
  }
  return value.trim();
}
