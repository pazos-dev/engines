// Generador compartido de datos coherentes del catalogo.
//
// Contrato: misma `seed` e `index` producen exactamente el mismo servicio; las
// categorias y articulos base se siembran en orden (atributos -> categorias ->
// articulos) con `seedBaseCatalog`, valido para memoria y Postgres. La UI puede
// reutilizar `makeServiceInputs`, `generateServiceInput`, `seedBaseCatalog`,
// `toService` y los helpers de azar para sembrar y consultar con datos reales.
import { Service, ServiceVariant } from "../../dist/index.js";
import {
  CATEGORY_IDS,
  EQUIPMENT,
  EQUIPMENT_CATEGORY_IDS,
  MARCA_ATTRIBUTE_ID,
  MODELO_ATTRIBUTE_ID,
  createRandom,
} from "./data.mjs";

export {
  BENCH_COMPANY,
  CATEGORY_IDS,
  EQUIPMENT,
  EQUIPMENT_CATEGORY_IDS,
  MARCA_ATTRIBUTE_ID,
  MODELO_ATTRIBUTE_ID,
  SPARE_CATEGORY_IDS,
  createRandom,
  defaultArticleIds,
  mulberry32,
  randomCategoryId,
  randomEquipment,
  randomSearchText,
  spareArticleId,
} from "./data.mjs";
export { seedBaseCatalog } from "./seedCatalog.mjs";

const SERVICE_KINDS = Object.freeze(["pantalla", "bateria", "placa", "pin", "desbloqueo"]);

/** Dos equipos distintos para variantes por marca y por marca+modelo. */
function distinctEquipment(rng) {
  const firstIndex = rng.int(0, EQUIPMENT.length - 1);
  let secondIndex = rng.int(0, EQUIPMENT.length - 2);
  if (secondIndex >= firstIndex) {
    secondIndex += 1;
  }

  return [EQUIPMENT[firstIndex], EQUIPMENT[secondIndex]];
}

function variantTime(rng) {
  return rng.bool(0.4) ? null : rng.int(20, 120);
}

function equipmentVariants(rng, index, label, equipment) {
  const variants = [];
  const brands = [];
  for (const item of equipment) {
    if (!brands.includes(item.brand)) {
      brands.push(item.brand);
    }
  }

  let position = 1;
  const nextId = () => `svc-${index}-v${position++}`;

  for (const brand of brands) {
    variants.push({
      id: nextId(),
      name: `${label} ${brand}`,
      target: [{ attributeId: MARCA_ATTRIBUTE_ID, value: brand }],
      estimatedTimeMin: variantTime(rng),
    });
  }

  for (const { brand, model } of equipment) {
    variants.push({
      id: nextId(),
      name: `${label} ${brand} ${model}`,
      target: [
        { attributeId: MARCA_ATTRIBUTE_ID, value: brand },
        { attributeId: MODELO_ATTRIBUTE_ID, value: model },
      ],
      estimatedTimeMin: variantTime(rng),
    });
  }

  return variants;
}

function pickSparePartIds(rng, articleIds) {
  return articleIds.length > 0 && rng.bool(0.4) ? [rng.pick(articleIds)] : [];
}

/**
 * Datos de un servicio valido y coherente para `CreateServiceInput`.
 * `articleIds` debe traer ids de articulos ya sembrados (repuestos extra).
 */
export function generateServiceInput(index, options = {}) {
  const { articleIds = [], seed = 42, idPrefix = "svc" } = options;
  const rng = createRandom((seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0);
  const kind = SERVICE_KINDS[index % SERVICE_KINDS.length];
  const id = `${idPrefix}-${index}`;
  const first = rng.pick(EQUIPMENT);

  if (kind === "desbloqueo") {
    return {
      id,
      name: `Desbloqueo #${index}`,
      categoryId: null,
      estimatedTimeMin: rng.bool(0.5) ? null : rng.int(20, 30),
      variants: [],
      spareCategoryIds: [],
      sparePartIds: [],
    };
  }

  if (kind === "pin") {
    const variants = rng.bool(0.5)
      ? [
          {
            id: `svc-${index}-v1`,
            name: `Cambio de pin de carga ${first.brand}`,
            target: [{ attributeId: MARCA_ATTRIBUTE_ID, value: first.brand }],
            estimatedTimeMin: rng.bool(0.5) ? null : rng.int(20, 40),
          },
        ]
      : [];

    return {
      id,
      name: `Cambio de pin de carga #${index}`,
      categoryId: null,
      estimatedTimeMin: rng.bool(0.5) ? rng.int(20, 40) : null,
      variants,
      spareCategoryIds: [],
      sparePartIds: pickSparePartIds(rng, articleIds),
    };
  }

  const equipment = distinctEquipment(rng);
  const labelByKind = {
    pantalla: `Cambio de pantalla ${first.model}`,
    bateria: `Cambio de bateria ${first.model}`,
    placa: `Reparacion de placa ${first.brand}`,
  };
  const categoryByKind = {
    pantalla: rng.pick([CATEGORY_IDS.celulares, CATEGORY_IDS.tablets]),
    bateria: rng.pick([CATEGORY_IDS.celulares, CATEGORY_IDS.tablets]),
    placa: rng.pick([...EQUIPMENT_CATEGORY_IDS]),
  };
  const spareByKind = {
    pantalla: [CATEGORY_IDS.repPantallas],
    bateria: [CATEGORY_IDS.repBaterias],
    placa: [CATEGORY_IDS.repPlacas],
  };

  return {
    id,
    name: `${labelByKind[kind]} #${index}`,
    categoryId: categoryByKind[kind],
    estimatedTimeMin: rng.int(30, 120),
    variants: equipmentVariants(rng, index, `Servicio ${kind} #${index}`, equipment),
    spareCategoryIds: spareByKind[kind],
    sparePartIds: kind === "placa" ? pickSparePartIds(rng, articleIds) : [],
  };
}

export function makeServiceInputs(count, options = {}) {
  const { startIndex = 1, seed = 42, articleIds = [], idPrefix = "svc" } = options;

  return Array.from({ length: count }, (_, offset) =>
    generateServiceInput(startIndex + offset, { seed, articleIds, idPrefix }),
  );
}

/** Servicio completo con variantes sin id informado, tiempo, categoria y repuestos. */
export function fullServiceInput({ id, name, articleIds = [] }) {
  return {
    id,
    name,
    categoryId: CATEGORY_IDS.celulares,
    estimatedTimeMin: 45,
    variants: [
      {
        name: `${name} Samsung`,
        target: [{ attributeId: MARCA_ATTRIBUTE_ID, value: "Samsung" }],
      },
      {
        name: `${name} Samsung A15`,
        target: [
          { attributeId: MARCA_ATTRIBUTE_ID, value: "Samsung" },
          { attributeId: MODELO_ATTRIBUTE_ID, value: "A15" },
        ],
        estimatedTimeMin: 60,
      },
    ],
    spareCategoryIds: [CATEGORY_IDS.repPantallas],
    sparePartIds: articleIds.length > 0 ? [articleIds[0]] : [],
  };
}

export function toService(input) {
  return new Service({
    id: input.id,
    name: input.name,
    categoryId: input.categoryId ?? null,
    estimatedTimeMin: input.estimatedTimeMin ?? null,
    variants: (input.variants ?? []).map(
      (variant, position) =>
        new ServiceVariant({
          id: variant.id ?? `${input.id}-v${position + 1}`,
          name: variant.name,
          target: variant.target,
          estimatedTimeMin: variant.estimatedTimeMin ?? null,
        }),
    ),
    spareCategoryIds: input.spareCategoryIds ?? [],
    sparePartIds: input.sparePartIds ?? [],
  });
}
