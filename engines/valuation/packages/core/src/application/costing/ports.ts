import type { Currency } from "@pazos-dev/money";
import type {
  ArticleId,
  ClosedPeriod,
  CompanyScope,
  CostAdjustment,
  CostEntry,
  CostMethodConfig,
  CostOfSaleRecord,
  CostOutflowPurpose,
  CostOutflowRecord,
  CostTransferRecord,
  FifoCostState,
  SourceReference,
  WarehouseId,
  WeightedAverageState,
} from "../../domain/index.js";
import type { Clock, IdGenerator, IdempotencyStore, OutboxStore } from "../shared/index.js";

export type CostState = WeightedAverageState | FifoCostState;

export interface CostStateFilter {
  readonly articleId?: ArticleId | undefined;
  readonly warehouseId?: WarehouseId | undefined;
}

export interface CostMethodConfigRepository {
  save(config: CostMethodConfig): Promise<void>;
  list(): Promise<readonly CostMethodConfig[]>;
}

export interface CostingSettingsRepository {
  findFunctionalCurrency(): Promise<Currency | null>;
  saveFunctionalCurrency(currency: Currency): Promise<void>;
}

export interface CostStateRepository {
  find(articleId: ArticleId, warehouseId: WarehouseId): Promise<CostState | null>;
  save(state: CostState): Promise<void>;
  list(filter?: CostStateFilter): Promise<readonly CostState[]>;
}

export type CostEntryInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "alreadyRecorded"; readonly entry: CostEntry };

/** Entradas de costo por origen opaco: una fuente ya registrada devuelve la entrada guardada. */
export interface CostEntryRepository {
  insert(entry: CostEntry): Promise<CostEntryInsertion>;
  findBySource(source: SourceReference): Promise<CostEntry | null>;
}

export type CostOfSaleInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "alreadyRecorded"; readonly record: CostOfSaleRecord };

export interface CostOfSaleRecordRepository {
  insert(record: CostOfSaleRecord): Promise<CostOfSaleInsertion>;
  findBySource(source: SourceReference): Promise<CostOfSaleRecord | null>;
  listByPeriod(from: Date, to: Date): Promise<readonly CostOfSaleRecord[]>;
}

export interface CostOutflowFilter {
  readonly articleId?: ArticleId | undefined;
  readonly warehouseId?: WarehouseId | undefined;
  readonly purpose?: CostOutflowPurpose | undefined;
  readonly from?: Date | undefined;
  readonly to?: Date | undefined;
}

export type CostOutflowInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "alreadyRecorded"; readonly record: CostOutflowRecord };

export interface CostOutflowRepository {
  insert(record: CostOutflowRecord): Promise<CostOutflowInsertion>;
  findBySource(source: SourceReference): Promise<CostOutflowRecord | null>;
  list(filter?: CostOutflowFilter): Promise<readonly CostOutflowRecord[]>;
}

export interface CostTransferFilter {
  readonly articleId?: ArticleId | undefined;
  readonly warehouseId?: WarehouseId | undefined;
  readonly from?: Date | undefined;
  readonly to?: Date | undefined;
}

export type CostTransferInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "alreadyRecorded"; readonly record: CostTransferRecord };

export interface CostTransferRepository {
  insert(record: CostTransferRecord): Promise<CostTransferInsertion>;
  findBySource(source: SourceReference): Promise<CostTransferRecord | null>;
  list(filter?: CostTransferFilter): Promise<readonly CostTransferRecord[]>;
}

export type CostAdjustmentInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "alreadyRecorded"; readonly adjustment: CostAdjustment };

export interface CostAdjustmentRepository {
  insert(adjustment: CostAdjustment): Promise<CostAdjustmentInsertion>;
  findBySource(source: SourceReference): Promise<CostAdjustment | null>;
  list(filter?: CostStateFilter): Promise<readonly CostAdjustment[]>;
}

/**
 * Repositorios del libro de costos y la ultima fecha de movimiento del par articulo/deposito.
 * `lastMovementAt` considera entradas, ventas, salidas no-venta y transferencias (origen y destino).
 */
export interface CostLedger {
  readonly entries: CostEntryRepository;
  readonly costOfSales: CostOfSaleRecordRepository;
  readonly outflows: CostOutflowRepository;
  readonly transfers: CostTransferRepository;
  readonly adjustments: CostAdjustmentRepository;
  lastMovementAt(articleId: ArticleId, warehouseId: WarehouseId): Promise<Date | null>;
}

export interface ClosedPeriodRepository {
  save(period: ClosedPeriod): Promise<void>;
  list(): Promise<readonly ClosedPeriod[]>;
}

/** Estrategia de bloqueo de configuracion: compartido para registros, exclusivo para cambios. */
export interface ConfigurationLock {
  acquireShared(): Promise<void>;
  acquireExclusive(): Promise<void>;
}

/** Todo lo que una unidad de trabajo de costing expone ya acotado por empresa y transaccion. */
export interface CostingTransaction {
  readonly methodConfigs: CostMethodConfigRepository;
  readonly settings: CostingSettingsRepository;
  readonly costStates: CostStateRepository;
  readonly ledger: CostLedger;
  readonly closedPeriods: ClosedPeriodRepository;
  readonly configurationLock: ConfigurationLock;
  readonly idempotency: IdempotencyStore;
  readonly outbox: OutboxStore;
  readonly clock: Clock;
  readonly idGenerator: IdGenerator;
}

/** Unidad de trabajo que ejecuta hecho, idempotencia y outbox en una sola transaccion. */
export interface CostingUnitOfWork {
  run<T>(scope: CompanyScope, work: (tx: CostingTransaction) => Promise<T>): Promise<T>;
  runReadOnly?<T>(scope: CompanyScope, work: (tx: CostingTransaction) => Promise<T>): Promise<T>;
}
