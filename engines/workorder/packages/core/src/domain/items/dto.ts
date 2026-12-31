export interface ItemIdentifier {
  readonly type: string;
  readonly value: string;
}

export interface CreateItemDto {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly identifiers?: readonly ItemIdentifier[];
  readonly attributes?: Readonly<Record<string, string>>;
}
