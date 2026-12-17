// Helpers compartidos por los escenarios del bench.

const MAX_FAILURES = 5;

export const elapsedMsSince = (start) => Number(process.hrtime.bigint() - start) / 1e6;

export function rate(count, elapsedMs) {
  return elapsedMs <= 0 ? 0 : count / (elapsedMs / 1000);
}

export function errorCode(error) {
  if (error !== null && typeof error === "object" && "code" in error) {
    return String(error.code);
  }

  return error instanceof Error ? error.message : String(error);
}

export function recordFailure(failures, message) {
  if (failures.length < MAX_FAILURES) {
    failures.push(message);
  }
}

function contentOf(service) {
  return {
    id: service.id,
    name: service.name,
    categoryId: service.categoryId,
    estimatedTimeMin: service.estimatedTimeMin,
    spareCategoryIds: [...service.spareCategoryIds],
    sparePartIds: [...service.sparePartIds],
    variants: service.variants.map((variant) => ({
      name: variant.name,
      target: variant.target.map((pair) => `${pair.attributeId}=${pair.value}`),
      estimatedTimeMin: variant.estimatedTimeMin,
    })),
  };
}

/** Igualdad de contenido del servicio; ignora los ids generados de variante. */
export function sameServiceContent(left, right) {
  return JSON.stringify(contentOf(left)) === JSON.stringify(contentOf(right));
}
