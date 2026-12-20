import test from "node:test";
import assert from "node:assert/strict";

test("API: the package root exposes the pricing domain surface", async () => {
  const root = await import("../dist/index.js");

  assert.deepEqual(Object.keys(root).toSorted(), [
    "ApplicationError",
    "DomainError",
    "InMemoryPricingRepository",
    "Offer",
    "OfferError",
    "PriceEntry",
    "PriceEntryError",
    "PriceList",
    "PriceListError",
    "PricingApplicationError",
    "PricingCommands",
    "PricingError",
    "PricingQueries",
    "SellableId",
    "SellableIdError",
    "assertEntrySupersedes",
    "assertNoEntryOverlap",
    "assertNoOfferOverlap",
    "assertOfferSupersedes",
    "pricingFingerprint",
  ]);
});
