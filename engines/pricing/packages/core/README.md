# @pazos-dev/pricing-core

Núcleo embebible del motor de precios: dominio, comandos, consultas, puertos y adaptador en memoria.
Todo importe usa `@pazos-dev/money`.

Exporta desde la raíz:

- **Dominio**: `SellableId` (id opaco), `PriceList`, `PriceEntry` (vigencia UTC `[validFrom,
  validTo)`, append-only, `close` único), `Offer` (entidad separada de las listas), helpers de no
  solape y coherencia de `supersedesId` (`assertEntrySupersedes`, `assertOfferSupersedes`,
  `assertNoEntryOverlap`, `assertNoOfferOverlap`).
- **Errores**: `DomainError`, `PricingError` (`code`), `SellableIdError`, `PriceListError`,
  `PriceEntryError`, `OfferError`, `ApplicationError`, `PricingApplicationError` (`code`) y los
  tipos `PricingErrorCode` y `PricingApplicationErrorCode`.
- **Aplicación**: `PricingCommands` (`createPriceList`, `renamePriceList`, `activatePriceList`,
  `deactivatePriceList`, `addPrice`, `changePrice`, `closePrice`, `addOffer`, `closeOffer`) y
  `PricingQueries` (`resolve`, `resolveMany`, `resolveOffer`, `resolveOffers`, `getPriceList`,
  `listPriceLists`, `priceHistory`, `offerHistory`). `PricingConfig` declara `defaultCurrency` por
  empresa (mapa, registro o resolvedor); sin moneda explícita, las consultas usan ese default y
  fallan con `DEFAULT_CURRENCY_NOT_CONFIGURED` si falta.
- **Puertos y unidad de trabajo**: `PriceListRepository`, `PriceEntryRepository`,
  `OfferRepository`, `IdempotencyRepository`, `PricingRepositories`, `PricingUnitOfWork`,
  `PricingStore` y `PricingCompanyScope`. `PriceListRepository.findById(id, { forUpdate: true })`
  pide bloquear la fila para que renombrar/activar/desactivar conserven cambios concurrentes;
  `PriceEntryRepository` y `OfferRepository` exponen `closeOpen(id, validTo)` (cierre condicional
  que solo toca la vigencia y devuelve `false` si falta o ya estaba cerrada) y `findOverlapping`
  (consulta acotada por ámbito, moneda y vigencia semiabierta para validar solapes sin cargar el
  historial). El registro idempotente usa la clave compuesta `(companyId, scope, operation, key)` y
  `pricingFingerprint` (JSON canónico + SHA-256 hexadecimal).
- **Adaptador en memoria**: `InMemoryPricingRepository(scope)` implementa `PricingStore`, aísla cada
  empresa, serializa escrituras y revierte la copia de estado ante cualquier fallo; replica el
  cierre condicional por id/`validTo` sin reemplazar campos inmutables y la consulta de solapes
  acotada.

El modelo completo, el catálogo de errores, el comportamiento de los comandos/consultas y el
contrato de idempotencia están en la [README del motor](../../README.md) y en el
[plan](../../odd/tasks/pricing.md).
