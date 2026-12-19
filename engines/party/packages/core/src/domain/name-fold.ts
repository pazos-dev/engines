/**
 * Normaliza un nombre para busqueda: minusculas, sin diacriticos y sin espacios en los extremos.
 *
 * Los dos adaptadores guardan/buscan con esta misma funcion (Postgres en `name_folded`), asi la
 * busqueda no depende de la colacion ni de `lower()` de la base.
 */
export function foldPartyName(name: string): string {
  return name
    .trim()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}
