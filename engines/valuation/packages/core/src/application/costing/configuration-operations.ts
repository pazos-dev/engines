import { Currency } from "@pazos-dev/money";
import type { CurrencyJSON } from "@pazos-dev/money";
import {
  CompanyScope,
  CostMethodConfig,
  CostMethodConfigError,
  CostMethodConfigId,
  CostMethodResolver,
  WarehouseId,
} from "../../domain/index.js";
import type { CostMethod } from "../../domain/index.js";
import { requireCommandObject } from "./command-inputs.js";
import { stateCurrency, stateHasStock, stateMethod } from "./cost-state.js";
import type { CostMethodConfigDto, SetFunctionalCurrencyDto, SetMethodConfigDto } from "./dto.js";
import { CostingApplicationError } from "./errors.js";
import { costMethodConfigToDto, freezeCurrencyDto } from "./mappers.js";
import type { CostingUnitOfWork, CostState } from "./ports.js";

export async function setMethodConfigOperation(
  unitOfWork: CostingUnitOfWork,
  scope: CompanyScope,
  dto: SetMethodConfigDto,
): Promise<CostMethodConfigDto> {
  const authorized = CompanyScope.from(scope);
  requireCommandObject(dto);
  return unitOfWork.run(authorized, async (tx) => {
    const warehouseId =
      dto.warehouseId === undefined || dto.warehouseId === null
        ? undefined
        : WarehouseId.from(dto.warehouseId);
    const config = CostMethodConfig.create({
      id: CostMethodConfigId.from(tx.idGenerator.newId()),
      method: dto.method,
      ...(warehouseId === undefined ? {} : { warehouseId }),
      recordedAt: tx.clock.now(),
    });
    const existingConfigs = await tx.methodConfigs.list();
    const nextConfigs = [config, ...existingConfigs];
    const states = await tx.costStates.list();
    for (const state of states) {
      if (!stateHasStock(state)) continue;
      const currentMethod = resolveStateMethod(existingConfigs, state);
      const nextMethod = resolveStateMethod(nextConfigs, state);
      if (currentMethod !== nextMethod) {
        throw CostingApplicationError.costMethodConflict(
          state.warehouseId.value,
          currentMethod,
          nextMethod,
        );
      }
    }
    await tx.methodConfigs.save(config);
    return costMethodConfigToDto(config);
  });
}

export async function setFunctionalCurrencyOperation(
  unitOfWork: CostingUnitOfWork,
  scope: CompanyScope,
  dto: SetFunctionalCurrencyDto,
): Promise<CurrencyJSON> {
  const authorized = CompanyScope.from(scope);
  requireCommandObject(dto);
  return unitOfWork.run(authorized, async (tx) => {
    const currency = Currency.fromJSON(dto.currency);
    const states = await tx.costStates.list();
    for (const state of states) {
      const current = stateCurrency(state);
      if (current !== undefined && !current.equals(currency)) {
        throw CostingApplicationError.functionalCurrencyConflict(current.code, currency.code);
      }
    }
    await tx.settings.saveFunctionalCurrency(currency);
    return freezeCurrencyDto(currency.toJSON());
  });
}

function resolveStateMethod(configs: readonly CostMethodConfig[], state: CostState): CostMethod {
  try {
    return CostMethodResolver.resolve(configs, state.warehouseId);
  } catch (error) {
    if (error instanceof CostMethodConfigError && error.name === "MissingCostMethodConfigError") {
      return stateMethod(state);
    }
    throw error;
  }
}
