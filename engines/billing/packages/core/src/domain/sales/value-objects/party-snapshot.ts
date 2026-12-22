import { PartySnapshotError } from "../errors.js";

export interface PartySnapshotProps {
  readonly partyId: string;
  readonly name: string;
  readonly taxId?: string | null | undefined;
  readonly taxCondition?: string | null | undefined;
  readonly address?: string | null | undefined;
}

/** Snapshot inmutable de la contraparte comercial con los datos neutrales que expone el host. */
export class PartySnapshot {
  readonly partyId: string;
  readonly name: string;
  readonly taxId: string | null;
  readonly taxCondition: string | null;
  readonly address: string | null;

  constructor(props: PartySnapshotProps) {
    if (typeof props !== "object" || props === null) {
      throw PartySnapshotError.invalidPartyId();
    }
    const partyId = requireText(props.partyId, PartySnapshotError.invalidPartyId);
    const name = requireText(props.name, PartySnapshotError.invalidName);
    this.partyId = partyId;
    this.name = name;
    this.taxId = optionalText(props.taxId, "taxId");
    this.taxCondition = optionalText(props.taxCondition, "taxCondition");
    this.address = optionalText(props.address, "address");
    Object.freeze(this);
  }
}

function requireText(value: unknown, create: () => PartySnapshotError): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw create();
  }
  return value.trim();
}

function optionalText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw PartySnapshotError.invalidField(field);
  }
  return value.trim();
}
