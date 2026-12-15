import CategoryGuard from "./categoryGuard.js";
import { mergeAttributeIds } from "./categoryHierarchy.js";

/** Opciones de la categoría: de quién cuelga y qué hereda de él. */
export interface CategoryOptions {
  /** Categoría padre; ausente o `null` significa que es raíz. */
  readonly parentId?: string | null;
  /** Atributos efectivos del padre, de la raíz al padre inmediato. */
  readonly inheritedAttributeIds?: readonly string[];
}

/**
 * Agrupa artículos y declara qué atributos los describen.
 *
 * El constructor es la única puerta: cualquier categoría válida pasó por acá.
 * No tiene mutadores: para cambiarla se construye otra. Una categoría cuelga de
 * un único padre y hereda sus atributos: `attributeIds` es la lista efectiva
 * (heredados primero, propios después) y `ownAttributeIds` es lo que se persiste.
 */
export default class Category {
  private readonly _id: string;
  private readonly _name: string;
  private readonly _parentId: string | null;
  private readonly _ownAttributeIds: readonly string[];
  private readonly _inheritedAttributeIds: readonly string[];
  private readonly _attributeIds: readonly string[];

  constructor(
    id: string,
    name: string,
    attributeIds: readonly string[] = [],
    options: CategoryOptions = {},
  ) {
    CategoryGuard.validId(id);
    CategoryGuard.validName(name);
    CategoryGuard.validAttributeIds(attributeIds);
    const parentId = options.parentId ?? null;
    const inheritedAttributeIds = options.inheritedAttributeIds ?? [];
    CategoryGuard.validParentId(parentId);
    CategoryGuard.validAttributeIds(inheritedAttributeIds);

    this._id = id;
    this._name = name;
    this._parentId = parentId;
    // Copia congelada: quien construye ya no puede romper el invariante por atrás.
    this._ownAttributeIds = Object.freeze([...attributeIds]);
    this._inheritedAttributeIds = Object.freeze([...inheritedAttributeIds]);
    this._attributeIds = Object.freeze(
      mergeAttributeIds(id, inheritedAttributeIds, attributeIds),
    );
  }

  get id(): string {
    return this._id;
  }

  get name(): string {
    return this._name;
  }

  /** Categoría de la que cuelga, o `null` si es raíz. */
  get parentId(): string | null {
    return this._parentId;
  }

  /** Lista efectiva: atributos heredados de la raíz y después los propios. */
  get attributeIds(): readonly string[] {
    return this._attributeIds;
  }

  /** Solo los atributos declarados por esta categoría: lo que se persiste. */
  get ownAttributeIds(): readonly string[] {
    return this._ownAttributeIds;
  }

  /**
   * Atributos efectivos que hereda del padre, de la raíz al padre inmediato.
   *
   * Se guardan porque quien actualiza la categoría sin moverla conserva lo
   * heredado sin volver a leer el árbol.
   */
  get inheritedAttributeIds(): readonly string[] {
    return this._inheritedAttributeIds;
  }

  /** Indica si esta categoría declara ese atributo como propio, no heredado. */
  declaresAttribute(attributeId: string): boolean {
    return this._ownAttributeIds.includes(attributeId);
  }
}
