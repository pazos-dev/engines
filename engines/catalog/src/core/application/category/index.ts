export {
  default as CategoryCommands,
  type CreateCategoryInput,
  type UpdateCategoryInput,
} from "./categoryCommands.js";
export {
  CategoryAlreadyExistsError,
  CategoryNotFoundError,
  InvalidPageError,
} from "./categoryErrors.js";
// La baja con subcategorías es una regla de dominio: la lanza el motor y el adaptador la repite.
export { CategoryHasChildrenError } from "../../domain/category/categoryErrors.js";
export {
  default as CategoryQueries,
  type CategorySearchInput,
  type CategorySearchPage,
  type CategorySearchResult,
  type CategoryTreeInput,
  type CategoryTreeNode,
} from "./categoryQueries.js";
