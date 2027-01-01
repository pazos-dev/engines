import { TimeEntryError } from "../../domain/index.js";
import type { Line, WorkOrder } from "../../domain/index.js";
import type { HistoryEntry, WorkOrderTransaction } from "../orders/ports.js";

const finished = ({ status }: Line) => status === "done" || status === "cancelled";

/**
 * Corta los cronometros abiertos de las lineas que este cambio dejo done o cancelled (S26, R8), con
 * su autor y a la hora del comando. Se llama con la orden bloqueada desde antes de leer esa hora:
 * ningun comando de tiempo puede cambiarlos a la vez y `at` no es anterior a lo que dejo quien la
 * tenia. Devuelve las entradas de historial, que van despues de la del comando.
 */
export async function stopFinishedTimers(
  tx: WorkOrderTransaction,
  saved: WorkOrder,
  previous: WorkOrder,
  actorId: string,
  at: Date,
): Promise<readonly HistoryEntry[]> {
  const before = new Set(previous.lines.filter(finished).map((line) => line.id.value));
  const done = new Set(
    saved.lines
      .filter((line) => finished(line) && !before.has(line.id.value))
      .map((line) => line.id.value),
  );
  if (done.size === 0) return [];
  const open = (await tx.timeEntries.listByOrder(saved.id)).filter(
    (entry) => entry.status !== "stopped" && done.has(entry.lineId.value),
  );
  const stops: HistoryEntry[] = [];
  for (const entry of open) {
    const stopped = entry.stop(at);
    if (!(await tx.timeEntries.update(stopped, entry.version))) {
      throw TimeEntryError.lostChange(entry.version);
    }
    stops.push({
      subject: { kind: "order", id: saved.id.value },
      operation: "stop-timer",
      revision: saved.revision,
      actorId,
      at: at.toISOString(),
      details: {
        entryId: stopped.id.value,
        lineId: stopped.lineId.value,
        technicianId: stopped.technicianId,
        version: stopped.version,
        cause: "line-finished",
      },
    });
  }
  return stops;
}
