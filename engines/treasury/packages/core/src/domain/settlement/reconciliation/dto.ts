/** Datos crudos de la conciliacion manual de un movimiento con extracto opcional. */
export interface CreateReconciliationDto {
  readonly id: string;
  readonly targetKind: string;
  readonly targetId: string;
  readonly date: string;
  readonly statementReference?: string | null | undefined;
}
