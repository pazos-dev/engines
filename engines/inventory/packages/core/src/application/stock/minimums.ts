import { ArticleId } from "../../domain/shared/index.js";
import { StockMinimum, type StockMinimumDto } from "../../domain/stock/index.js";
import { WarehouseId } from "../../domain/warehouse/index.js";
import { PaginationRules } from "../shared/pagination/rules.js";
import type { Page } from "../shared/pagination/page.js";
import type {
  BelowMinimumEntry,
  StockMinimumKey,
  StockMinimumReader,
  StockMinimumWriter,
} from "./ports.js";

/** El par llega como texto porque viene del borde; la identidad se valida antes de tocar el puerto. */
export interface StockMinimumKeyInput {
  readonly articleId: string;
  readonly warehouseId: string;
}

function key(input: StockMinimumKeyInput): StockMinimumKey {
  return {
    articleId: new ArticleId(input.articleId),
    warehouseId: new WarehouseId(input.warehouseId),
  };
}

export class StockMinimumCommands {
  private constructor() {}

  /**
   * Poner un minimo es un upsert: la clave es el par y no hay un alta separada de una edicion.
   *
   * La entidad se construye antes de escribir, asi un minimo invalido o una identidad invalida
   * falla como error de dominio sin llegar al adaptador.
   */
  static async set(writer: StockMinimumWriter, dto: StockMinimumDto): Promise<StockMinimum> {
    const minimum = new StockMinimum(dto);

    await writer.save(minimum);

    return minimum;
  }

  static async remove(writer: StockMinimumWriter, input: StockMinimumKeyInput): Promise<void> {
    await writer.remove(key(input));
  }
}

export class StockMinimumQueries {
  private constructor() {}

  /** La ausencia es una respuesta; una identidad invalida falla como error de dominio. */
  static async get(
    reader: StockMinimumReader,
    input: StockMinimumKeyInput,
  ): Promise<StockMinimum | null> {
    const found = await reader.findMany([key(input)]);

    return found[0] ?? null;
  }

  /** Una sola lectura para todo el conjunto; los pares sin minimo no aparecen en la respuesta. */
  static async list(
    reader: StockMinimumReader,
    inputs: readonly StockMinimumKeyInput[],
  ): Promise<readonly StockMinimum[]> {
    return reader.findMany(inputs.map(key));
  }

  /**
   * Una pagina de los pares que hoy estan bajo su minimo, desde el cursor: es la otra pregunta del
   * mismo concepto —que minimos no se alcanzan—, con otro recorrido.
   *
   * La pagina y el cursor se validan aca, antes del puerto, y el caso de uso pide `limit + 1` para
   * responder `hasMore` sin exigirle un `COUNT` al adaptador. La disponible y el minimo ya vienen del
   * adaptador: el caso de uso no resta nada, porque la cuenta es la misma que hace el registro y dos
   * formulas serian dos respuestas del mismo par.
   */
  static async listBelowAfter(
    reader: StockMinimumReader,
    after: StockMinimumKeyInput | null,
    limit: number,
  ): Promise<Page<BelowMinimumEntry>> {
    const pageSize = PaginationRules.limit(limit);

    const found = await reader.listBelowAfter(after === null ? null : key(after), pageSize + 1);

    return { items: found.slice(0, pageSize), hasMore: found.length > pageSize };
  }
}
