import { toSaleDto } from "../sales/mappers.js";
import type { SaleDto } from "../sales/index.js";
import { confirmCounterSale } from "./counter-sale.js";
import { registerDelivery } from "./delivery-registration.js";
import { registerGoodsReceipt } from "./goods-receipt-registration.js";
import { registerReturn } from "./return-registration.js";
import type {
  ConfirmCounterSaleDto,
  ConfirmSaleDto,
  CounterSaleDto,
  DeliveryDto,
  GoodsReceiptDto,
  RegisterDeliveryInputDto,
  RegisterGoodsReceiptInputDto,
  RegisterReturnInputDto,
  ReturnDto,
} from "./dto.js";
import type {
  FulfillmentContext,
  GoodsReceiptContext,
  ReturnContext,
  SaleConfirmationContext,
  StockPort,
} from "./ports.js";
import { confirmSaleWithStock, requireSaleId } from "./sale-stock.js";

/** Comandos CQRS de reservas, entregas parciales y venta de mostrador coordinada. */
export class FulfillmentCommands {
  private constructor() {}

  static async confirmSale(
    context: SaleConfirmationContext,
    dto: ConfirmSaleDto,
  ): Promise<SaleDto> {
    const confirmed = await confirmSaleWithStock(context, dto);
    return toSaleDto(confirmed);
  }

  static async releaseSaleStock(stock: StockPort, rawSaleId: string): Promise<void> {
    const saleId = requireSaleId(rawSaleId);
    await stock.release({ reference: saleId });
  }

  static registerDelivery(
    context: FulfillmentContext,
    rawSaleId: string,
    input: RegisterDeliveryInputDto,
  ): Promise<DeliveryDto> {
    return registerDelivery(context, rawSaleId, input);
  }

  static registerGoodsReceipt(
    context: GoodsReceiptContext,
    rawPurchaseId: string,
    input: RegisterGoodsReceiptInputDto,
  ): Promise<GoodsReceiptDto> {
    return registerGoodsReceipt(context, rawPurchaseId, input);
  }

  static confirmCounterSale(
    context: FulfillmentContext,
    dto: ConfirmCounterSaleDto,
  ): Promise<CounterSaleDto> {
    return confirmCounterSale(context, dto);
  }

  static registerReturn(context: ReturnContext, input: RegisterReturnInputDto): Promise<ReturnDto> {
    return registerReturn(context, input);
  }
}
