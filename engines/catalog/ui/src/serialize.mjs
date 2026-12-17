// Serializadores explicitos: el dominio expone getters y campos privados que no
// tienen que salir en la respuesta HTTP.

export function targetJson(pair) {
  return { attributeId: pair.attributeId, value: pair.value };
}

export function variantJson(variant) {
  return {
    id: variant.id,
    name: variant.name,
    target: variant.target.map(targetJson),
    estimatedTimeMin: variant.estimatedTimeMin,
    specificity: variant.specificity,
  };
}

export function serviceJson(service) {
  return {
    id: service.id,
    name: service.name,
    categoryId: service.categoryId,
    estimatedTimeMin: service.estimatedTimeMin,
    variants: service.variants.map(variantJson),
    spareCategoryIds: [...service.spareCategoryIds],
    sparePartIds: [...service.sparePartIds],
  };
}

export function pageJson(page) {
  return {
    items: page.items.map(serviceJson),
    total: page.total,
    nextCursor: page.nextCursor,
  };
}

export function resolutionJson(resolution) {
  return {
    service: serviceJson(resolution.service),
    variant: resolution.variant === null ? null : variantJson(resolution.variant),
    estimatedTimeMin: resolution.estimatedTimeMin,
  };
}

export function categoryJson(category) {
  return { id: category.id, name: category.name, parentId: category.parentId };
}

export function attributeJson(attribute) {
  return { id: attribute.id, name: attribute.name, createsVariant: attribute.createsVariant };
}

export function articleJson(article) {
  return { id: article.id, name: article.name, categoryId: article.categoryId };
}
