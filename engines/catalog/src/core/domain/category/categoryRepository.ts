import type Category from "./category.js";
import type { CategoryFilter, CategoryPage } from "./categoryQuery.js";

/**
 * Puerto de persistencia de categorías: el motor no sabe dónde viven.
 *
 * Todo devuelve una promesa: un adaptador real (SQL, archivo, HTTP) no responde
 * en el acto.
 */
export default interface CategoryRepository {
  findById(id: string): Promise<Category | null>;

  /**
   * Devuelve todas las categorías guardadas, resueltas como en `findById`.
   *
   * El adaptador las lee en bloque, sin una lectura por categoría ni una
   * cadena por categoría, y no asume una profundidad fija del árbol.
   */
  findAll(): Promise<readonly Category[]>;

  save(category: Category): Promise<void>;

  /** El motor deja de encontrarla; borrar o marcar la fila es del repositorio. */
  remove(id: string): Promise<void>;

  /**
   * Devuelve la categoría y todos sus descendientes, sin tope de profundidad.
   *
   * El orden es la categoría pedida primero y después cada nivel del árbol; el
   * adaptador decide el desempate entre hermanos, pero dos lecturas iguales
   * devuelven el mismo orden. Las categorías vuelven resueltas, con su lista
   * efectiva de atributos, igual que en `findById`. Un id que no existe no es un
   * error: devuelve una lista vacía.
   */
  findSubtree(categoryId: string): Promise<readonly Category[]>;

  /**
   * Devuelve la ventana pedida más el total del mismo filtro.
   *
   * El adaptador debe: filtrar por `text` sobre el nombre sin distinguir
   * mayúsculas ni acentos; ordenar por nombre con la misma regla de plegado y
   * desempatar por `id` para que las páginas sean estables; devolver `limit`
   * categorías desde `offset` y, aparte, el total del filtro completo —no el de
   * la ventana—. Una ventana más allá del total devuelve `items` vacío con el
   * `total` intacto; no es un error. El filtro y la ventana los resuelve el
   * adaptador: no se lee todo para filtrar en memoria.
   */
  search(filter: CategoryFilter): Promise<CategoryPage>;
}
