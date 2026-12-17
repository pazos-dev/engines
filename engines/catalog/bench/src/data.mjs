// Constantes y azar determinista del catalogo de servicios. Modulo interno que
// comparten `dataset.mjs` (generador) y `seedCatalog.mjs` (siembra base).

export const BENCH_COMPANY = "bench";

export const MARCA_ATTRIBUTE_ID = "a-marca";
export const MODELO_ATTRIBUTE_ID = "a-modelo";

export const CATEGORY_IDS = Object.freeze({
  dispositivos: "cat-dispositivos",
  celulares: "cat-celulares",
  tablets: "cat-tablets",
  notebooks: "cat-notebooks",
  repuestos: "cat-repuestos",
  repPantallas: "cat-rep-pantallas",
  repBaterias: "cat-rep-baterias",
  repPlacas: "cat-rep-placas",
});

export const EQUIPMENT_CATEGORY_IDS = Object.freeze([
  CATEGORY_IDS.celulares,
  CATEGORY_IDS.tablets,
  CATEGORY_IDS.notebooks,
]);

export const SPARE_CATEGORY_IDS = Object.freeze([
  CATEGORY_IDS.repPantallas,
  CATEGORY_IDS.repBaterias,
  CATEGORY_IDS.repPlacas,
]);

export const EQUIPMENT = Object.freeze([
  Object.freeze({ brand: "Samsung", model: "A02" }),
  Object.freeze({ brand: "Samsung", model: "A15" }),
  Object.freeze({ brand: "Motorola", model: "G8" }),
  Object.freeze({ brand: "Xiaomi", model: "Redmi 9" }),
  Object.freeze({ brand: "Samsung", model: "A32" }),
  Object.freeze({ brand: "Motorola", model: "E20" }),
  Object.freeze({ brand: "Xiaomi", model: "Redmi 10" }),
  Object.freeze({ brand: "Nokia", model: "C21" }),
]);

export const SPARE_TYPES = Object.freeze([
  Object.freeze({
    slug: "pantalla",
    label: "Pantalla",
    categoryId: CATEGORY_IDS.repPantallas,
  }),
  Object.freeze({
    slug: "bateria",
    label: "Bateria",
    categoryId: CATEGORY_IDS.repBaterias,
  }),
  Object.freeze({
    slug: "placa",
    label: "Placa",
    categoryId: CATEGORY_IDS.repPlacas,
  }),
]);

const SEARCH_TEXTS = Object.freeze([
  "cambio",
  "pantalla",
  "placa",
  "bateria",
  "pin de carga",
  "desbloqueo",
  "samsung",
  "motorola",
  "xiaomi",
  "a15",
  "redmi",
  "zzz",
  "xyz",
  "no existe",
]);

/** PRNG determinista (mulberry32): misma semilla, misma secuencia. */
export function mulberry32(seed) {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function createRandom(seed = 42) {
  const next = mulberry32(seed);

  return {
    next,
    int(min, max) {
      return min + Math.floor(next() * (max - min + 1));
    },
    pick(list) {
      return list[Math.floor(next() * list.length)];
    },
    bool(probability = 0.5) {
      return next() < probability;
    },
  };
}

export function randomEquipment(rng) {
  const { brand, model } = rng.pick(EQUIPMENT);

  return [
    { attributeId: MARCA_ATTRIBUTE_ID, value: brand },
    { attributeId: MODELO_ATTRIBUTE_ID, value: model },
  ];
}

export function randomCategoryId(rng) {
  return rng.pick(Object.values(CATEGORY_IDS));
}

export function randomSearchText(rng) {
  return rng.pick(SEARCH_TEXTS);
}

export function spareArticleId(index) {
  const type = SPARE_TYPES[index % SPARE_TYPES.length];
  const number = Math.floor(index / SPARE_TYPES.length) + 1;

  return `art-${type.slug}-${number}`;
}

export function defaultArticleIds(articlesCount = 12) {
  return Array.from({ length: articlesCount }, (_, index) => spareArticleId(index));
}
