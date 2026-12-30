import { DomainError } from "./domain-error.js";

/** Errores del identificador opaco de un articulo. */
export class ArticleIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "article id must be a non-empty string"): ArticleIdError {
    return new ArticleIdError(message, "InvalidArticleIdError");
  }
}

/** Errores del identificador opaco de un deposito. */
export class WarehouseIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "warehouse id must be a non-empty string"): WarehouseIdError {
    return new WarehouseIdError(message, "InvalidWarehouseIdError");
  }
}

/** Errores del identificador opaco de una entrada de costo. */
export class CostEntryIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "cost entry id must be a non-empty string"): CostEntryIdError {
    return new CostEntryIdError(message, "InvalidCostEntryIdError");
  }
}

/** Errores del identificador opaco de una capa de costo FIFO. */
export class CostLayerIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "cost layer id must be a non-empty string"): CostLayerIdError {
    return new CostLayerIdError(message, "InvalidCostLayerIdError");
  }
}

/** Errores del identificador opaco de un ajuste de costo. */
export class CostAdjustmentIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "cost adjustment id must be a non-empty string"): CostAdjustmentIdError {
    return new CostAdjustmentIdError(message, "InvalidCostAdjustmentIdError");
  }
}

/** Errores del identificador opaco de un registro de costo de ventas. */
export class CostOfSaleRecordIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(
    message = "cost of sale record id must be a non-empty string",
  ): CostOfSaleRecordIdError {
    return new CostOfSaleRecordIdError(message, "InvalidCostOfSaleRecordIdError");
  }
}

/** Errores del identificador opaco de un registro de salida de costo distinta de venta. */
export class CostOutflowRecordIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(
    message = "cost outflow record id must be a non-empty string",
  ): CostOutflowRecordIdError {
    return new CostOutflowRecordIdError(message, "InvalidCostOutflowRecordIdError");
  }
}

/** Errores del identificador opaco de un registro de transferencia de costo. */
export class CostTransferRecordIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(
    message = "cost transfer record id must be a non-empty string",
  ): CostTransferRecordIdError {
    return new CostTransferRecordIdError(message, "InvalidCostTransferRecordIdError");
  }
}

/** Errores del identificador opaco de una configuracion de metodo de costo. */
export class CostMethodConfigIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(
    message = "cost method config id must be a non-empty string",
  ): CostMethodConfigIdError {
    return new CostMethodConfigIdError(message, "InvalidCostMethodConfigIdError");
  }
}

/** Errores del identificador opaco de un periodo cerrado. */
export class ClosedPeriodIdError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "closed period id must be a non-empty string"): ClosedPeriodIdError {
    return new ClosedPeriodIdError(message, "InvalidClosedPeriodIdError");
  }
}
