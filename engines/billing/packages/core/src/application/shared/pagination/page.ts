/** Una pagina keyset: elementos y cursor opaco de la ultima fila para continuar. */
export interface KeysetPage<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}
