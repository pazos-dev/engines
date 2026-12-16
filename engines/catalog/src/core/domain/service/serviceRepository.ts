import type Service from "./service.js";
import type { ServiceFilter, ServicePage } from "./serviceQuery.js";

/**
 * Puerto de persistencia de servicios: el motor no sabe dónde viven.
 *
 * Todo devuelve una promesa: un adaptador real (SQL, archivo, HTTP) no responde
 * en el acto.
 */
export default interface ServiceRepository {
  /** El servicio guardado o `null` si no existe. */
  findById(id: string): Promise<Service | null>;

  /** Devuelve todos los servicios guardados, ordenados por `id` ascendente. */
  findAll(): Promise<readonly Service[]>;

  /**
   * Alta o reemplazo del servicio que ya tiene ese id (upsert).
   *
   * No hay control de revisión optimista.
   */
  save(service: Service): Promise<void>;

  /** El motor deja de encontrarlo; un id inexistente no falla. */
  remove(id: string): Promise<void>;

  /**
   * Devuelve la ventana pedida más el total del mismo filtro.
   *
   * El adaptador debe: filtrar por `text` sobre el nombre plegado como substring;
   * filtrar por `categoryIds` incluyendo los globales sólo con `includeGlobal`;
   * ordenar por `(nameFolded, id)` para que las páginas sean estables; devolver
   * `limit` servicios desde la posición del cursor —o desde el principio sin
   * cursor— y, aparte, el total del filtro completo —no el de la ventana—. Una
   * ventana más allá del total devuelve `items` vacío con el `total` intacto; no es
   * un error. El filtro y la ventana los resuelve el adaptador: no se lee todo para
   * filtrar en memoria.
   */
  search(filter: ServiceFilter): Promise<ServicePage>;
}
