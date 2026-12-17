import type Service from "../../domain/service/service.js";
import type { ServiceFilter, ServicePage } from "./serviceQuery.js";

/** Puerto de persistencia de servicios. */
export default interface ServiceRepository {
  findById(id: string): Promise<Service | null>;
  findAll(): Promise<readonly Service[]>;
  /** Alta o reemplazo por id. */
  save(service: Service): Promise<void>;
  remove(id: string): Promise<void>;
  /** Ventana pedida más el total del filtro completo, ordenada por `(nameFolded, id)`. */
  search(filter: ServiceFilter): Promise<ServicePage>;
}
