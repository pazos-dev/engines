import { CompanyScope } from "../../domain/index.js";
import type { CompanyScopeProps } from "../../domain/index.js";
import type { Clock, IdempotencyStore, OutboxStore, UnitOfWork } from "../shared/index.js";
import { QuoteCommands, QuoteQueries, SaleCommands, SaleQueries } from "../sales/index.js";
import type {
  AcceptQuoteDto,
  ConvertQuoteDto,
  CreateQuoteDto,
  CreateSaleDto,
  ListQuotesQuery,
  ListSalesQuery,
  MarkQuoteExpiredDto,
  QuoteReader,
  QuoteRevisionCommandDto,
  QuoteWriter,
  SaleReader,
  SaleRevisionCommandDto,
  SaleWriter,
  UpdateQuoteDto,
  UpdateSaleDto,
} from "../sales/index.js";
import { PurchaseCommands, PurchaseQueries } from "../purchases/index.js";
import type {
  ConvertPurchaseQuoteDto,
  CreatePurchaseDto,
  ListPurchasesQuery,
  PurchaseReader,
  PurchaseRevisionCommandDto,
  PurchaseWriter,
  UpdatePurchaseDto,
} from "../purchases/index.js";
import {
  DocumentSeriesCommands,
  DocumentSeriesQueries,
  InvoiceCommands,
  InvoiceQueries,
  NoteCommands,
  NoteQueries,
} from "../invoicing/index.js";
import type {
  ConsumeSourceRequestDto,
  CreateInvoiceDraftDto,
  CreditAccumulatorStore,
  DocumentSeriesNumberingStore,
  DocumentSeriesReader,
  DocumentSeriesWriter,
  InvoiceReader,
  InvoiceWriter,
  IssueInvoiceOptionsDto,
  IssueNoteDto,
  ListInvoicesQuery,
  ListNotesQuery,
  NoteReader,
  NoteWriter,
  RegisterDocumentSeriesDto,
  RoundingPolicyStore,
  SetDocumentSeriesActiveDto,
  SourceUsageStore,
  TaxDefinitionStore,
  UpdateInvoiceDraftDto,
} from "../invoicing/index.js";
import { FulfillmentCommands, FulfillmentQueries } from "../fulfillment/index.js";
import type {
  ConfirmCounterSaleDto,
  ConfirmSaleDto,
  DeliveryReader,
  DeliveryWriter,
  GoodsReceiptReader,
  GoodsReceiptWriter,
  ListDeliveriesQuery,
  ListGoodsReceiptsQuery,
  ListReturnsQuery,
  RegisterDeliveryInputDto,
  RegisterGoodsReceiptInputDto,
  RegisterReturnInputDto,
  ReturnReader,
  ReturnWriter,
  StockPort,
} from "../fulfillment/index.js";
import { IntegrationCommands, IntegrationQueries } from "../integration/index.js";
import type {
  AccountingMappingReader,
  AccountingMappingWriter,
  ListPostingJobsQuery,
  PostingJobReader,
  PostingJobWriter,
  SetAccountingMappingDto,
} from "../integration/index.js";
import { FiscalCommands, FiscalQueries } from "../fiscal/index.js";
import type {
  FiscalDocumentNumberStore,
  FiscalOperationReader,
  FiscalOperationWriter,
  FiscalPort,
  FiscalSettingReader,
  FiscalSettingWriter,
  ListFiscalOperationsQuery,
  RecordFiscalAuthorizationDto,
  RecordFiscalRejectionDto,
  SetFiscalSettingDto,
} from "../fiscal/index.js";
import { ObligationQueries } from "../obligations/index.js";
import type {
  ListObligationsQuery,
  ObligationReader,
  ObligationWriter,
} from "../obligations/index.js";

/**
 * Puertos durables que el host entrega una vez al construir el motor.
 *
 * Tiene la misma forma que expone `@pazos-dev/billing-postgres` (`BillingDb`), de modo que el
 * adaptador PostgreSQL se puede pasar tal cual; un hosts con adaptadores propios cumple estos
 * puertos sin conocer el motor de persistencia.
 */
export interface BillingDeps {
  readonly unitOfWork: UnitOfWork;
  readonly idempotency: IdempotencyStore;
  readonly outbox: OutboxStore;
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
}

/** Contexto de ejecución que el host aporta al instanciar la fachada. */
export interface BillingOptions {
  /** Empresa (y actor opcional) que acota cada operación del motor. */
  readonly scope: CompanyScope | CompanyScopeProps;
  readonly clock: Clock;
  /** Puerto de existencias que implementa el host; `confirmSale` de servicios no lo usa. */
  readonly stock: StockPort;
  /** Puerto fiscal que implementa el host para `processFiscalOperation`. */
  readonly fiscal: FiscalPort;
}

/**
 * Clase de invocación del motor Billing: se instancia una vez con los puertos y el ámbito, y
 * expone todas las operaciones públicas del motor en una sola superficie. Cada método abre su
 * unidad de trabajo con el ámbito fijado (una transacción anidada con el mismo ámbito se une a la
 * transacción exterior del host) y delega en los comandos y consultas CQRS existentes.
 */
export class Billing {
  readonly #deps: BillingDeps;
  readonly #scope: CompanyScope;
  readonly #clock: Clock;
  readonly #stock: StockPort;
  readonly #fiscal: FiscalPort;

  constructor(deps: BillingDeps, options: BillingOptions) {
    if (typeof deps !== "object" || deps === null) {
      throw new TypeError("Billing requires its dependency bundle");
    }
    if (typeof options !== "object" || options === null) {
      throw new TypeError("Billing requires options");
    }
    this.#deps = deps;
    this.#scope = CompanyScope.from(options.scope);
    this.#clock = options.clock;
    this.#stock = options.stock;
    this.#fiscal = options.fiscal;
  }

  #run<T>(work: () => Promise<T>): Promise<T> {
    return this.#deps.unitOfWork.run(this.#scope, work);
  }

  // --- Presupuestos y ventas ---

  createQuote(dto: CreateQuoteDto) {
    return this.#run(() => QuoteCommands.create(this.#deps.quoteWriter, dto));
  }

  updateQuote(dto: UpdateQuoteDto) {
    return this.#run(() =>
      QuoteCommands.update(this.#deps.quoteReader, this.#deps.quoteWriter, dto),
    );
  }

  sendQuote(dto: QuoteRevisionCommandDto) {
    return this.#run(() => QuoteCommands.send(this.#deps.quoteReader, this.#deps.quoteWriter, dto));
  }

  acceptQuote(dto: AcceptQuoteDto) {
    return this.#run(() =>
      QuoteCommands.accept(this.#deps.quoteReader, this.#deps.quoteWriter, dto),
    );
  }

  rejectQuote(dto: QuoteRevisionCommandDto) {
    return this.#run(() =>
      QuoteCommands.reject(this.#deps.quoteReader, this.#deps.quoteWriter, dto),
    );
  }

  markQuoteExpired(dto: MarkQuoteExpiredDto) {
    return this.#run(() =>
      QuoteCommands.markExpired(this.#deps.quoteReader, this.#deps.quoteWriter, dto),
    );
  }

  cancelQuote(dto: QuoteRevisionCommandDto) {
    return this.#run(() =>
      QuoteCommands.cancel(this.#deps.quoteReader, this.#deps.quoteWriter, dto),
    );
  }

  reviseQuote(dto: QuoteRevisionCommandDto) {
    return this.#run(() =>
      QuoteCommands.revise(this.#deps.quoteReader, this.#deps.quoteWriter, dto),
    );
  }

  convertQuote(dto: ConvertQuoteDto) {
    return this.#run(() =>
      QuoteCommands.convert(
        this.#deps.quoteReader,
        this.#deps.saleReader,
        this.#deps.saleWriter,
        this.#deps.idempotency,
        dto,
      ),
    );
  }

  getQuote(id: string) {
    return this.#run(() => QuoteQueries.get(this.#deps.quoteReader, id));
  }

  listQuotes(query: ListQuotesQuery) {
    return this.#run(() => QuoteQueries.list(this.#deps.quoteReader, query));
  }

  getQuoteRevision(quoteId: string, revision: number) {
    return this.#run(() => QuoteQueries.getRevision(this.#deps.quoteReader, quoteId, revision));
  }

  listQuoteRevisions(quoteId: string) {
    return this.#run(() => QuoteQueries.listRevisions(this.#deps.quoteReader, quoteId));
  }

  createSale(dto: CreateSaleDto) {
    return this.#run(() => SaleCommands.create(this.#deps.saleWriter, dto));
  }

  updateSale(dto: UpdateSaleDto) {
    return this.#run(() => SaleCommands.update(this.#deps.saleReader, this.#deps.saleWriter, dto));
  }

  confirmSale(dto: ConfirmSaleDto) {
    return this.#run(() =>
      FulfillmentCommands.confirmSale(
        {
          sales: this.#deps.saleReader,
          saleWriter: this.#deps.saleWriter,
          roundingPolicies: this.#deps.roundingPolicies,
          stock: this.#stock,
        },
        dto,
      ),
    );
  }

  closeSale(dto: SaleRevisionCommandDto) {
    return this.#run(() => SaleCommands.close(this.#deps.saleReader, this.#deps.saleWriter, dto));
  }

  cancelSale(dto: SaleRevisionCommandDto) {
    return this.#run(() => SaleCommands.cancel(this.#deps.saleReader, this.#deps.saleWriter, dto));
  }

  getSale(id: string) {
    return this.#run(() => SaleQueries.get(this.#deps.saleReader, id));
  }

  listSales(query: ListSalesQuery) {
    return this.#run(() => SaleQueries.list(this.#deps.saleReader, query));
  }

  // --- Compras ---

  createPurchase(dto: CreatePurchaseDto) {
    return this.#run(() => PurchaseCommands.create(this.#deps.purchaseWriter, dto));
  }

  updatePurchase(dto: UpdatePurchaseDto) {
    return this.#run(() =>
      PurchaseCommands.update(this.#deps.purchaseReader, this.#deps.purchaseWriter, dto),
    );
  }

  confirmPurchase(dto: PurchaseRevisionCommandDto) {
    return this.#run(() =>
      PurchaseCommands.confirm(
        this.#deps.purchaseReader,
        this.#deps.purchaseWriter,
        this.#deps.roundingPolicies,
        dto,
      ),
    );
  }

  closePurchase(dto: PurchaseRevisionCommandDto) {
    return this.#run(() =>
      PurchaseCommands.close(this.#deps.purchaseReader, this.#deps.purchaseWriter, dto),
    );
  }

  cancelPurchase(dto: PurchaseRevisionCommandDto) {
    return this.#run(() =>
      PurchaseCommands.cancel(this.#deps.purchaseReader, this.#deps.purchaseWriter, dto),
    );
  }

  convertPurchaseQuote(dto: ConvertPurchaseQuoteDto) {
    return this.#run(() =>
      PurchaseCommands.convertQuote(
        this.#deps.quoteReader,
        this.#deps.purchaseReader,
        this.#deps.purchaseWriter,
        this.#deps.idempotency,
        dto,
      ),
    );
  }

  getPurchase(id: string) {
    return this.#run(() => PurchaseQueries.get(this.#deps.purchaseReader, id));
  }

  listPurchases(query: ListPurchasesQuery) {
    return this.#run(() => PurchaseQueries.list(this.#deps.purchaseReader, query));
  }

  // --- Facturación, series y notas ---

  #issuanceContext() {
    return {
      invoices: this.#deps.invoiceReader,
      invoiceWriter: this.#deps.invoiceWriter,
      sales: this.#deps.saleReader,
      purchases: this.#deps.purchaseReader,
      series: this.#deps.documentSeriesReader,
      numbering: this.#deps.documentSeriesNumbering,
      usage: this.#deps.sourceUsageStore,
      obligations: this.#deps.obligationWriter,
      idempotency: this.#deps.idempotency,
      outbox: this.#deps.outbox,
      postingJobs: this.#deps.postingJobWriter,
      fiscalSettings: this.#deps.fiscalSettingReader,
      fiscalOperations: this.#deps.fiscalOperationWriter,
      clock: this.#clock,
    };
  }

  #noteContext() {
    return {
      invoices: this.#deps.invoiceReader,
      notes: this.#deps.noteReader,
      noteWriter: this.#deps.noteWriter,
      series: this.#deps.documentSeriesReader,
      numbering: this.#deps.documentSeriesNumbering,
      creditAccumulator: this.#deps.creditAccumulatorStore,
      obligations: this.#deps.obligationWriter,
      outbox: this.#deps.outbox,
      idempotency: this.#deps.idempotency,
      clock: this.#clock,
      returns: this.#deps.returnReader,
      postingJobs: this.#deps.postingJobWriter,
      fiscalSettings: this.#deps.fiscalSettingReader,
      fiscalOperations: this.#deps.fiscalOperationWriter,
    };
  }

  createInvoiceDraft(dto: CreateInvoiceDraftDto) {
    return this.#run(() =>
      InvoiceCommands.createDraft(
        this.#deps.invoiceWriter,
        this.#deps.saleReader,
        this.#deps.purchaseReader,
        this.#deps.documentSeriesReader,
        this.#deps.sourceUsageStore,
        dto,
      ),
    );
  }

  updateInvoiceDraft(dto: UpdateInvoiceDraftDto) {
    return this.#run(() =>
      InvoiceCommands.updateDraft(
        this.#deps.invoiceReader,
        this.#deps.invoiceWriter,
        this.#deps.saleReader,
        this.#deps.purchaseReader,
        this.#deps.documentSeriesReader,
        this.#deps.sourceUsageStore,
        dto,
      ),
    );
  }

  issueInvoice(invoiceId: string, options: IssueInvoiceOptionsDto) {
    return this.#run(() =>
      InvoiceCommands.issueInvoice(this.#issuanceContext(), invoiceId, options),
    );
  }

  consumeSourceCapacity(requests: readonly ConsumeSourceRequestDto[]) {
    return this.#run(() =>
      InvoiceCommands.consumeSourceCapacity(
        this.#deps.saleReader,
        this.#deps.purchaseReader,
        this.#deps.sourceUsageStore,
        requests,
      ),
    );
  }

  registerSeries(dto: RegisterDocumentSeriesDto) {
    return this.#run(() => DocumentSeriesCommands.register(this.#deps.documentSeriesWriter, dto));
  }

  setSeriesActive(dto: SetDocumentSeriesActiveDto) {
    return this.#run(() =>
      DocumentSeriesCommands.setActive(
        this.#deps.documentSeriesReader,
        this.#deps.documentSeriesWriter,
        dto,
      ),
    );
  }

  assignNextNumber(seriesId: string) {
    return this.#run(() =>
      DocumentSeriesCommands.assignNextNumber(this.#deps.documentSeriesNumbering, seriesId),
    );
  }

  issueCreditNote(dto: IssueNoteDto) {
    return this.#run(() => NoteCommands.issueCreditNote(this.#noteContext(), dto));
  }

  issueDebitNote(dto: IssueNoteDto) {
    return this.#run(() => NoteCommands.issueDebitNote(this.#noteContext(), dto));
  }

  getInvoice(id: string) {
    return this.#run(() => InvoiceQueries.get(this.#deps.invoiceReader, id));
  }

  listInvoices(query: ListInvoicesQuery) {
    return this.#run(() => InvoiceQueries.list(this.#deps.invoiceReader, query));
  }

  getNote(id: string) {
    return this.#run(() => NoteQueries.get(this.#deps.noteReader, id));
  }

  listNotes(query: ListNotesQuery) {
    return this.#run(() => NoteQueries.list(this.#deps.noteReader, query));
  }

  getSeries(id: string) {
    return this.#run(() => DocumentSeriesQueries.get(this.#deps.documentSeriesReader, id));
  }

  listSeries() {
    return this.#run(() => DocumentSeriesQueries.list(this.#deps.documentSeriesReader));
  }

  // --- Cumplimiento ---

  #fulfillmentContext() {
    return {
      sales: this.#deps.saleReader,
      saleWriter: this.#deps.saleWriter,
      roundingPolicies: this.#deps.roundingPolicies,
      deliveries: this.#deps.deliveryReader,
      deliveryWriter: this.#deps.deliveryWriter,
      stock: this.#stock,
      outbox: this.#deps.outbox,
      idempotency: this.#deps.idempotency,
    };
  }

  #goodsReceiptContext() {
    return {
      purchases: this.#deps.purchaseReader,
      goodsReceipts: this.#deps.goodsReceiptReader,
      goodsReceiptWriter: this.#deps.goodsReceiptWriter,
      stock: this.#stock,
      outbox: this.#deps.outbox,
    };
  }

  #returnContext() {
    return {
      sales: this.#deps.saleReader,
      purchases: this.#deps.purchaseReader,
      deliveries: this.#deps.deliveryReader,
      goodsReceipts: this.#deps.goodsReceiptReader,
      returns: this.#deps.returnReader,
      returnWriter: this.#deps.returnWriter,
      stock: this.#stock,
      outbox: this.#deps.outbox,
    };
  }

  releaseSaleStock(saleId: string) {
    return this.#run(() => FulfillmentCommands.releaseSaleStock(this.#stock, saleId));
  }

  registerDelivery(saleId: string, input: RegisterDeliveryInputDto) {
    return this.#run(() =>
      FulfillmentCommands.registerDelivery(this.#fulfillmentContext(), saleId, input),
    );
  }

  registerGoodsReceipt(purchaseId: string, input: RegisterGoodsReceiptInputDto) {
    return this.#run(() =>
      FulfillmentCommands.registerGoodsReceipt(this.#goodsReceiptContext(), purchaseId, input),
    );
  }

  confirmCounterSale(dto: ConfirmCounterSaleDto) {
    return this.#run(() => FulfillmentCommands.confirmCounterSale(this.#fulfillmentContext(), dto));
  }

  registerReturn(input: RegisterReturnInputDto) {
    return this.#run(() => FulfillmentCommands.registerReturn(this.#returnContext(), input));
  }

  listDeliveries(query: ListDeliveriesQuery) {
    return this.#run(() => FulfillmentQueries.listDeliveries(this.#deps.deliveryReader, query));
  }

  listGoodsReceipts(query: ListGoodsReceiptsQuery) {
    return this.#run(() =>
      FulfillmentQueries.listGoodsReceipts(this.#deps.goodsReceiptReader, query),
    );
  }

  listReturns(query: ListReturnsQuery) {
    return this.#run(() => FulfillmentQueries.listReturns(this.#deps.returnReader, query));
  }

  getSaleFulfillmentProgress(saleId: string) {
    return this.#run(() =>
      FulfillmentQueries.getFulfillmentProgress(
        this.#deps.saleReader,
        this.#deps.deliveryReader,
        saleId,
      ),
    );
  }

  getPurchaseFulfillmentProgress(purchaseId: string) {
    return this.#run(() =>
      FulfillmentQueries.getPurchaseFulfillmentProgress(
        this.#deps.purchaseReader,
        this.#deps.goodsReceiptReader,
        purchaseId,
      ),
    );
  }

  // --- Obligaciones ---

  listObligationsByInvoice(invoiceId: string) {
    return this.#run(() => ObligationQueries.listByInvoice(this.#deps.obligationReader, invoiceId));
  }

  listObligations(query: ListObligationsQuery) {
    return this.#run(() => ObligationQueries.list(this.#deps.obligationReader, query));
  }

  // --- Integración contable ---

  setAccountingMapping(dto: SetAccountingMappingDto) {
    return this.#run(() =>
      IntegrationCommands.setAccountingMapping(this.#deps.accountingMappingWriter, dto),
    );
  }

  recordPostingSuccess(factId: string, entryId: string) {
    return this.#run(() =>
      IntegrationCommands.recordPostingSuccess(
        this.#deps.postingJobReader,
        this.#deps.postingJobWriter,
        factId,
        entryId,
      ),
    );
  }

  recordPostingFailure(factId: string, error: string) {
    return this.#run(() =>
      IntegrationCommands.recordPostingFailure(
        this.#deps.postingJobReader,
        this.#deps.postingJobWriter,
        factId,
        error,
      ),
    );
  }

  retryPosting(factId: string) {
    return this.#run(() =>
      IntegrationCommands.retryPosting(
        this.#deps.postingJobReader,
        this.#deps.postingJobWriter,
        this.#deps.outbox,
        factId,
      ),
    );
  }

  getPostingJob(factId: string) {
    return this.#run(() => IntegrationQueries.getPostingJob(this.#deps.postingJobReader, factId));
  }

  getPostingDispatch(factId: string) {
    return this.#run(() =>
      IntegrationQueries.getPostingDispatch(
        this.#deps.postingJobReader,
        this.#deps.accountingMappingReader,
        factId,
      ),
    );
  }

  listPostingJobs(query: ListPostingJobsQuery) {
    return this.#run(() => IntegrationQueries.listPostingJobs(this.#deps.postingJobReader, query));
  }

  // --- Fiscal ---

  setFiscalSetting(dto: SetFiscalSettingDto) {
    return this.#run(() => FiscalCommands.setFiscalSetting(this.#deps.fiscalSettingWriter, dto));
  }

  markFiscalRequesting(documentId: string) {
    return this.#run(() =>
      FiscalCommands.markFiscalRequesting(
        this.#deps.fiscalOperationReader,
        this.#deps.fiscalOperationWriter,
        documentId,
      ),
    );
  }

  recordFiscalAuthorization(documentId: string, dto: RecordFiscalAuthorizationDto) {
    return this.#run(() =>
      FiscalCommands.recordFiscalAuthorization(
        this.#deps.fiscalOperationReader,
        this.#deps.fiscalOperationWriter,
        this.#deps.fiscalDocumentNumbers,
        documentId,
        dto,
      ),
    );
  }

  recordFiscalRejection(documentId: string, dto: RecordFiscalRejectionDto) {
    return this.#run(() =>
      FiscalCommands.recordFiscalRejection(
        this.#deps.fiscalOperationReader,
        this.#deps.fiscalOperationWriter,
        documentId,
        dto,
      ),
    );
  }

  processFiscalOperation(documentId: string) {
    return this.#run(() =>
      FiscalCommands.processFiscalOperation(
        {
          reader: this.#deps.fiscalOperationReader,
          writer: this.#deps.fiscalOperationWriter,
          documents: this.#deps.fiscalDocumentNumbers,
          invoices: this.#deps.invoiceReader,
          notes: this.#deps.noteReader,
          port: this.#fiscal,
        },
        documentId,
      ),
    );
  }

  getFiscalStatus(documentId: string) {
    return this.#run(() =>
      FiscalQueries.getFiscalStatus(this.#deps.fiscalOperationReader, documentId),
    );
  }

  listFiscalOperations(query: ListFiscalOperationsQuery) {
    return this.#run(() =>
      FiscalQueries.listFiscalOperations(this.#deps.fiscalOperationReader, query),
    );
  }

  getFiscalSetting(documentKind: string) {
    return this.#run(() =>
      FiscalQueries.getFiscalSetting(this.#deps.fiscalSettingReader, documentKind),
    );
  }

  listFiscalSettings() {
    return this.#run(() => FiscalQueries.listFiscalSettings(this.#deps.fiscalSettingReader));
  }
}
