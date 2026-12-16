import type Category from "../../domain/category/category.js";
import type CategoryRepository from "../../domain/category/categoryRepository.js";
import type Service from "../../domain/service/service.js";
import { decodeServiceCursor, type ServiceCursor } from "../../domain/service/serviceCursor.js";
import type { ServicePage } from "../../domain/service/serviceQuery.js";
import type ServiceRepository from "../../domain/service/serviceRepository.js";
import {
  resolveServiceVariant,
  type ServiceTargetValue,
} from "../../domain/service/serviceVariant.js";
import type ServiceVariant from "../../domain/service/serviceVariant.js";
import { CategoryNotFoundError } from "../category/categoryErrors.js";
import { InvalidCursorError } from "../shared/invalidCursorError.js";
import { resolvePage } from "../shared/searchPage.js";
import { ServiceNotFoundError } from "./serviceErrors.js";

/** Pedido de búsqueda general de servicios. */
export interface ServiceSearchInput {
  readonly text?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

/** Pedido de servicios ofrecidos a una categoría. */
export interface ServiceOfferedToInput {
  readonly cursor?: string;
  readonly limit?: number;
}

/** Resultado de resolver una variante para un equipo. */
export interface ServiceResolution {
  readonly service: Service;
  readonly variant: ServiceVariant | null;
  readonly estimatedTimeMin: number | null;
}

/**
 * El alcance de una categoría: la propia más todos sus ancestros.
 *
 * Un padre ausente corta la cadena; un conjunto de visitados evita quedarse
 * colgado ante un ciclo en los datos guardados.
 */
const categoryScopeOf = (
  categoryId: string,
  categories: readonly Category[],
): readonly string[] | null => {
  const byId = new Map(categories.map((category) => [category.id, category]));
  const root = byId.get(categoryId);

  if (root === undefined) {
    return null;
  }

  const scope: string[] = [categoryId];
  const seen = new Set<string>([categoryId]);
  let parentId = root.parentId;

  while (parentId !== null && !seen.has(parentId)) {
    const parent = byId.get(parentId);

    if (parent === undefined) {
      break;
    }

    scope.push(parentId);
    seen.add(parentId);
    parentId = parent.parentId;
  }

  return scope;
};

/**
 * Consultas de servicio: solo lectura, sin mutar nada.
 *
 * `search` y `offeredTo` validan página y cursor antes de leer el puerto y
 * delegan la ventana al `ServiceRepository`; `resolveFor` elige la variante con
 * la regla pura del dominio y calcula el tiempo efectivo.
 */
export default class ServiceQueries {
  private readonly _serviceRepository: ServiceRepository;
  private readonly _categoryRepository: CategoryRepository;

  constructor(serviceRepository: ServiceRepository, categoryRepository: CategoryRepository) {
    this._serviceRepository = serviceRepository;
    this._categoryRepository = categoryRepository;
  }

  async search(input: ServiceSearchInput = {}): Promise<ServicePage> {
    const limit = this.limitOf(input.limit);
    const cursor = this.cursorOf(input.cursor);

    return await this._serviceRepository.search({
      ...(input.text === undefined ? {} : { text: input.text }),
      ...(cursor === undefined ? {} : { cursor }),
      limit,
    });
  }

  async offeredTo(categoryId: string, input: ServiceOfferedToInput = {}): Promise<ServicePage> {
    const limit = this.limitOf(input.limit);
    const cursor = this.cursorOf(input.cursor);
    const categories = await this._categoryRepository.findAll();
    const scope = categoryScopeOf(categoryId, categories);

    if (scope === null) {
      throw new CategoryNotFoundError(categoryId);
    }

    return await this._serviceRepository.search({
      categoryIds: scope,
      includeGlobal: true,
      limit,
      ...(cursor === undefined ? {} : { cursor }),
    });
  }

  async resolveFor(
    serviceId: string,
    values: readonly ServiceTargetValue[],
  ): Promise<ServiceResolution> {
    const service = await this._serviceRepository.findById(serviceId);

    if (service === null) {
      throw new ServiceNotFoundError(serviceId);
    }

    const variant = resolveServiceVariant(service, values);
    const estimatedTimeMin = variant?.estimatedTimeMin ?? service.estimatedTimeMin ?? null;

    return { service, variant, estimatedTimeMin };
  }

  /** Resuelve el límite con la regla compartida de página. */
  private limitOf(limit: number | undefined): number {
    return resolvePage(limit === undefined ? {} : { limit }).limit;
  }

  /** Decodifica el cursor antes de leer: uno inválido no llega al puerto. */
  private cursorOf(text: string | undefined): ServiceCursor | undefined {
    if (text === undefined) {
      return undefined;
    }

    const cursor = decodeServiceCursor(text);

    if (cursor === null) {
      throw new InvalidCursorError(`"${text}" no se puede decodificar`);
    }

    return cursor;
  }
}
