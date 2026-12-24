import { Billing } from "@pazos-dev/billing-core";
import type {
  BillingOptions,
  AccountingMappingReader,
  AccountingMappingWriter,
  DeliveryReader,
  DeliveryWriter,
  DocumentSeriesNumberingStore,
  DocumentSeriesReader,
  DocumentSeriesWriter,
  FiscalDocumentNumberStore,
  FiscalOperationReader,
  FiscalOperationWriter,
  FiscalSettingReader,
  FiscalSettingWriter,
  GoodsReceiptReader,
  GoodsReceiptWriter,
  CreditAccumulatorStore,
  IdempotencyStore,
  InvoiceReader,
  InvoiceWriter,
  NoteReader,
  NoteWriter,
  ObligationReader,
  ObligationWriter,
  PostingJobReader,
  PostingJobWriter,
  SourceUsageStore,
  InboxStore,
  OutboxStore,
  PurchaseReader,
  PurchaseWriter,
  QuoteReader,
  QuoteWriter,
  RoundingPolicyStore,
  ReturnReader,
  ReturnWriter,
  SaleReader,
  SaleWriter,
  TaxDefinitionStore,
} from "@pazos-dev/billing-core";
import { Pool } from "pg";
import type { PoolConfig } from "pg";

import { PgRoundingPolicyStore, PgTaxDefinitionStore } from "./configuration/index.js";
import { PgFiscalDocumentStore, PgFiscalSettingStore, PgFiscalStore } from "./fiscal/index.js";
import { PgDeliveryStore, PgGoodsReceiptStore, PgReturnStore } from "./fulfillment/index.js";
import { PgIdempotencyStore } from "./idempotency/index.js";
import { PgInboxStore } from "./inbox/index.js";
import { PgAccountingMappingStore, PgPostingJobStore } from "./integration/index.js";
import { PgObligationStore } from "./obligations/index.js";
import { PgOutboxStore } from "./outbox/index.js";
import { PgPurchaseStore } from "./purchases/index.js";
import { PgQuoteStore, PgSaleStore } from "./sales/index.js";
import {
  PgCreditAccumulatorStore,
  PgDocumentSeriesStore,
  PgInvoiceStore,
  PgNoteStore,
  PgSourceUsageStore,
} from "./invoicing/index.js";
import { PgSession } from "./pg/index.js";
import { PgUnitOfWork } from "./pg/index.js";

/**
 * Fachada del adaptador PostgreSQL de Billing sobre un pool y una sesion.
 *
 * `connect` abre un pool propio que `close` cierra; `fromSession` comparte una sesion ya creada con
 * el host para unir transacciones anidadas. Cada unidad de trabajo fija `app.company_id` de forma
 * transaccion-local a partir del `CompanyScope`; no hay operaciones de negocio fuera de una UoW.
 */
export class BillingDb {
  readonly session: PgSession;
  readonly unitOfWork: PgUnitOfWork;
  readonly idempotency: IdempotencyStore;
  readonly outbox: OutboxStore;
  readonly inbox: InboxStore;
  readonly taxDefinitions: TaxDefinitionStore;
  readonly roundingPolicies: RoundingPolicyStore;
  readonly quoteReader: QuoteReader;
  readonly quoteWriter: QuoteWriter;
  readonly saleReader: SaleReader;
  readonly saleWriter: SaleWriter;
  readonly purchaseReader: PurchaseReader;
  readonly purchaseWriter: PurchaseWriter;
  readonly invoiceReader: InvoiceReader;
  readonly invoiceWriter: InvoiceWriter;
  readonly documentSeriesReader: DocumentSeriesReader;
  readonly documentSeriesWriter: DocumentSeriesWriter;
  readonly documentSeriesNumbering: DocumentSeriesNumberingStore;
  readonly sourceUsageStore: SourceUsageStore;
  readonly obligationReader: ObligationReader;
  readonly obligationWriter: ObligationWriter;
  readonly deliveryReader: DeliveryReader;
  readonly deliveryWriter: DeliveryWriter;
  readonly goodsReceiptReader: GoodsReceiptReader;
  readonly goodsReceiptWriter: GoodsReceiptWriter;
  readonly returnReader: ReturnReader;
  readonly returnWriter: ReturnWriter;
  readonly noteReader: NoteReader;
  readonly noteWriter: NoteWriter;
  readonly creditAccumulatorStore: CreditAccumulatorStore;
  readonly postingJobReader: PostingJobReader;
  readonly postingJobWriter: PostingJobWriter;
  readonly accountingMappingReader: AccountingMappingReader;
  readonly accountingMappingWriter: AccountingMappingWriter;
  readonly fiscalOperationReader: FiscalOperationReader;
  readonly fiscalOperationWriter: FiscalOperationWriter;
  readonly fiscalSettingReader: FiscalSettingReader;
  readonly fiscalSettingWriter: FiscalSettingWriter;
  readonly fiscalDocumentNumbers: FiscalDocumentNumberStore;
  #owned: Pool | null;

  private constructor(session: PgSession, owned: Pool | null) {
    this.session = session;
    this.unitOfWork = new PgUnitOfWork(session);
    this.idempotency = new PgIdempotencyStore(session);
    this.outbox = new PgOutboxStore(session);
    this.inbox = new PgInboxStore(session);
    this.taxDefinitions = new PgTaxDefinitionStore(session);
    this.roundingPolicies = new PgRoundingPolicyStore(session);
    const quotes = new PgQuoteStore(session);
    const sales = new PgSaleStore(session);
    const purchases = new PgPurchaseStore(session);
    const invoices = new PgInvoiceStore(session);
    const series = new PgDocumentSeriesStore(session);
    const sourceUsage = new PgSourceUsageStore(session);
    const obligations = new PgObligationStore(session);
    const deliveries = new PgDeliveryStore(session);
    const goodsReceipts = new PgGoodsReceiptStore(session);
    const returns = new PgReturnStore(session);
    const notes = new PgNoteStore(session);
    const creditAccumulator = new PgCreditAccumulatorStore(session);
    const postingJobs = new PgPostingJobStore(session);
    const accountingMappings = new PgAccountingMappingStore(session);
    const fiscal = new PgFiscalStore(session);
    const fiscalSettings = new PgFiscalSettingStore(session);
    const fiscalDocuments = new PgFiscalDocumentStore(session);
    this.quoteReader = quotes;
    this.quoteWriter = quotes;
    this.saleReader = sales;
    this.saleWriter = sales;
    this.purchaseReader = purchases;
    this.purchaseWriter = purchases;
    this.invoiceReader = invoices;
    this.invoiceWriter = invoices;
    this.documentSeriesReader = series;
    this.documentSeriesWriter = series;
    this.documentSeriesNumbering = series;
    this.sourceUsageStore = sourceUsage;
    this.obligationReader = obligations;
    this.obligationWriter = obligations;
    this.deliveryReader = deliveries;
    this.deliveryWriter = deliveries;
    this.goodsReceiptReader = goodsReceipts;
    this.goodsReceiptWriter = goodsReceipts;
    this.returnReader = returns;
    this.returnWriter = returns;
    this.noteReader = notes;
    this.noteWriter = notes;
    this.creditAccumulatorStore = creditAccumulator;
    this.postingJobReader = postingJobs;
    this.postingJobWriter = postingJobs;
    this.accountingMappingReader = accountingMappings;
    this.accountingMappingWriter = accountingMappings;
    this.fiscalOperationReader = fiscal;
    this.fiscalOperationWriter = fiscal;
    this.fiscalSettingReader = fiscalSettings;
    this.fiscalSettingWriter = fiscalSettings;
    this.fiscalDocumentNumbers = fiscalDocuments;
    this.#owned = owned;

    Object.freeze(this);
  }

  static connect(config: PoolConfig | string): BillingDb {
    const options: PoolConfig = typeof config === "string" ? { connectionString: config } : config;
    const pool = new Pool(options);

    return new BillingDb(new PgSession(pool), pool);
  }

  static fromSession(session: PgSession): BillingDb {
    return new BillingDb(session, null);
  }

  /** Arma la clase de invocacion del motor sobre esta sesion y sus stores. */
  billing(options: BillingOptions): Billing {
    return new Billing(this, options);
  }

  async close(): Promise<void> {
    const owned = this.#owned;
    this.#owned = null;

    await owned?.end();
  }
}
