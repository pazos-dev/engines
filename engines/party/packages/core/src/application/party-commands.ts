import {
  FiscalAddress,
  FiscalIdentification,
  Party,
  PartyError,
  PartyId,
  type FiscalIdType,
  type PartyKind,
  type PartyPatch,
  type PartyRole,
} from "../domain/index.js";
import { PartyApplicationError } from "./errors.js";
import type { PartyRepository } from "./ports.js";

export interface FiscalIdentificationInput {
  readonly type: FiscalIdType | string;
  readonly value: string;
}

export interface FiscalAddressInput {
  readonly line1: string;
  readonly line2?: string;
  readonly city: string;
  readonly region?: string;
  readonly postalCode?: string;
  readonly country: string;
  readonly isPrimary: boolean;
}

export interface CreatePartyInput {
  readonly kind: PartyKind;
  readonly name: string;
  readonly taxId: FiscalIdentificationInput;
  readonly addresses: readonly FiscalAddressInput[];
  readonly taxCondition?: string | null;
  readonly contactEmail?: string | null;
  readonly contactPhone?: string | null;
  readonly roles: readonly PartyRole[];
  readonly defaultPriceListId?: string | null;
}

export interface UpdatePartyInput {
  readonly kind?: PartyKind;
  readonly name?: string;
  readonly taxId?: FiscalIdentificationInput;
  readonly addresses?: readonly FiscalAddressInput[];
  readonly taxCondition?: string | null;
  readonly contactEmail?: string | null;
  readonly contactPhone?: string | null;
  readonly defaultPriceListId?: string | null;
}

export interface PartyCommandsOptions {
  readonly generateId: () => string;
}

/** Alta, edicion, cambio de roles y baja logica de terceros. */
export class PartyCommands {
  readonly #repository: PartyRepository;
  readonly #generateId: () => string;

  constructor(repository: PartyRepository, options: PartyCommandsOptions) {
    this.#repository = repository;
    this.#generateId = options.generateId;
  }

  async create(input: CreatePartyInput): Promise<Party> {
    if (typeof input !== "object" || input === null) {
      throw PartyError.invalidParty("create party input must be an object");
    }

    const party = Party.create({
      id: PartyId.from(this.#generateId()),
      kind: input.kind,
      name: input.name,
      taxId: FiscalIdentification.create(input.taxId),
      addresses: toAddresses(input.addresses),
      taxCondition: input.taxCondition ?? undefined,
      contactEmail: input.contactEmail ?? undefined,
      contactPhone: input.contactPhone ?? undefined,
      roles: input.roles,
      defaultPriceListId: input.defaultPriceListId ?? undefined,
      active: true,
    });

    await this.#repository.save(party);
    return party;
  }

  async update(id: PartyId | string, input: UpdatePartyInput): Promise<Party> {
    if (typeof input !== "object" || input === null) {
      throw PartyError.invalidParty("update party input must be an object");
    }

    const current = await this.#require(id);
    const patch: PartyPatch = {
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.taxId !== undefined ? { taxId: FiscalIdentification.create(input.taxId) } : {}),
      ...(input.addresses !== undefined ? { addresses: toAddresses(input.addresses) } : {}),
      ...(input.taxCondition !== undefined ? { taxCondition: input.taxCondition } : {}),
      ...(input.contactEmail !== undefined ? { contactEmail: input.contactEmail } : {}),
      ...(input.contactPhone !== undefined ? { contactPhone: input.contactPhone } : {}),
      ...(input.defaultPriceListId !== undefined
        ? { defaultPriceListId: input.defaultPriceListId }
        : {}),
    };

    const updated = current.update(patch);
    await this.#repository.save(updated);
    return updated;
  }

  async changeRoles(id: PartyId | string, roles: readonly PartyRole[]): Promise<Party> {
    const current = await this.#require(id);
    const updated = current.withRoles(roles);
    await this.#repository.save(updated);
    return updated;
  }

  async activate(id: PartyId | string): Promise<Party> {
    return this.#setActive(id, true);
  }

  async deactivate(id: PartyId | string): Promise<Party> {
    return this.#setActive(id, false);
  }

  async #setActive(id: PartyId | string, active: boolean): Promise<Party> {
    const current = await this.#require(id);
    const updated = current.withActive(active);
    await this.#repository.save(updated);
    return updated;
  }

  async #require(id: PartyId | string): Promise<Party> {
    const partyId = toId(id);
    const found = await this.#repository.findById(partyId);
    if (found === null) throw PartyApplicationError.notFound(partyId.value);
    return found;
  }
}

function toId(value: PartyId | string): PartyId {
  return value instanceof PartyId ? value : PartyId.from(value);
}

function toAddresses(value: unknown): readonly FiscalAddress[] {
  if (!Array.isArray(value)) {
    throw PartyError.invalidAddress("party addresses must be a non-empty list");
  }
  return value.map((address) => FiscalAddress.create(address));
}
