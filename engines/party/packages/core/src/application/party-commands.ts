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
import type { PartyRepository, PartyState } from "./ports.js";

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

    await this.#repository.insert(party);
    return party;
  }

  async update(
    id: PartyId | string,
    input: UpdatePartyInput,
    expectedRevision: number,
  ): Promise<Party> {
    if (typeof input !== "object" || input === null) {
      throw PartyError.invalidParty("update party input must be an object");
    }

    const state = await this.#stateFor(id, expectedRevision);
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

    const updated = state.party.update(patch);
    await this.#repository.update(updated, state.revision);
    return updated;
  }

  async changeRoles(
    id: PartyId | string,
    roles: readonly PartyRole[],
    expectedRevision: number,
  ): Promise<Party> {
    const state = await this.#stateFor(id, expectedRevision);
    const updated = state.party.withRoles(roles);
    await this.#repository.update(updated, state.revision);
    return updated;
  }

  async activate(id: PartyId | string, expectedRevision: number): Promise<Party> {
    return this.#setActive(id, true, expectedRevision);
  }

  async deactivate(id: PartyId | string, expectedRevision: number): Promise<Party> {
    return this.#setActive(id, false, expectedRevision);
  }

  async #setActive(
    id: PartyId | string,
    active: boolean,
    expectedRevision: number,
  ): Promise<Party> {
    const state = await this.#stateFor(id, expectedRevision);
    const updated = state.party.withActive(active);
    await this.#repository.update(updated, state.revision);
    return updated;
  }

  async #stateFor(id: PartyId | string, expectedRevision: number): Promise<PartyState> {
    const revision = requireRevision(expectedRevision);
    const state = await this.#stateOf(id);
    if (state.revision !== revision) {
      throw PartyApplicationError.staleRevision(state.party.id.value, revision);
    }
    return state;
  }

  async #stateOf(id: PartyId | string): Promise<PartyState> {
    const partyId = toId(id);
    const state = await this.#repository.stateOf(partyId);
    if (state === null) throw PartyApplicationError.notFound(partyId.value);
    return state;
  }
}

function toId(value: PartyId | string): PartyId {
  return value instanceof PartyId ? value : PartyId.from(value);
}

function requireRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw PartyApplicationError.invalidRevision(
      `expectedRevision must be a positive integer, received ${String(value)}`,
    );
  }
  return value;
}

function toAddresses(value: unknown): readonly FiscalAddress[] {
  if (!Array.isArray(value)) {
    throw PartyError.invalidAddress("party addresses must be a non-empty list");
  }
  return value.map((address) => FiscalAddress.create(address));
}
