import { Note, OrderId } from "@pazos-dev/workorder-core";
import type {
  NoteContentDto,
  NoteId,
  NoteKind,
  NoteRepository,
  OrderRepository,
} from "@pazos-dev/workorder-core";

import type { PgSession } from "../pg/index.js";
import { WorkOrderPostgresError } from "../errors.js";
import { encodeInstant, epochMs } from "./values.js";

interface NoteRow {
  readonly id: string;
  readonly order_id: string;
  readonly kind: NoteKind;
  readonly line_id: string | null;
  readonly item_id: string | null;
  readonly versions: readonly {
    readonly text: string;
    readonly attachmentIds: readonly string[];
    readonly actorId: string;
    readonly at: number;
  }[];
}

/** Notas y versiones solo se agregan (S23). */
export class PgNoteRepository implements NoteRepository {
  readonly #session: PgSession;
  readonly #orders: OrderRepository;

  constructor(session: PgSession, orders: OrderRepository) {
    this.#session = session;
    this.#orders = orders;
  }

  async insert(note: Note): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    const inserted = await this.#session.query(
      `insert into workorder.notes (company_id, id, order_id, kind, line_id, item_id)
       values ($1, $2, $3, $4, $5, $6) on conflict (company_id, id) do nothing`,
      [
        companyId,
        note.id.value,
        note.orderId.value,
        note.kind,
        note.lineId?.value ?? null,
        note.itemId?.value ?? null,
      ],
    );
    if (inserted.rowCount !== 1) return false;
    for (const version of note.versions) await this.#append(note.id.value, version);
    return true;
  }

  async appendVersion(
    id: NoteId,
    content: NoteContentDto,
    expectedVersion: number,
  ): Promise<boolean> {
    const current = await this.findById(id);
    if (current?.version !== expectedVersion) return false;
    const next = current.correct(content).versions.at(-1);
    return next !== undefined && this.#append(id.value, next);
  }

  async findById(id: NoteId): Promise<Note | null> {
    const [found] = await this.#select("n.id = $2", id.value);
    return found ?? null;
  }

  async listByOrder(orderId: OrderId): Promise<readonly Note[]> {
    return this.#select("n.order_id = $2", orderId.value);
  }

  /** false si otra transaccion ya escribio esa version. */
  async #append(noteId: string, version: Note["versions"][number]): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    const inserted = await this.#session.query(
      `insert into workorder.note_versions
         (company_id, note_id, version, text, attachment_ids, actor_id, at)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (company_id, note_id, version) do nothing`,
      [
        companyId,
        noteId,
        version.version,
        version.text,
        JSON.stringify(version.attachmentIds),
        version.actorId,
        encodeInstant(version.at),
      ],
    );
    return inserted.rowCount === 1;
  }

  async #select(condition: string, value: string): Promise<Note[]> {
    const { companyId } = this.#session.requireScope();
    const { rows } = await this.#session.query<NoteRow>(
      `select n.id, n.order_id, n.kind, n.line_id, n.item_id,
              (select jsonb_agg(jsonb_build_object('text', v.text, 'attachmentIds',
                 v.attachment_ids, 'actorId', v.actor_id, 'at', ${epochMs("v.at")})
                 order by v.version)
                 from workorder.note_versions v
                where v.company_id = n.company_id and v.note_id = n.id) as versions
         from workorder.notes n
        where n.company_id = $1 and ${condition}
        order by n.seq`,
      [companyId, value],
    );
    return Promise.all(rows.map((row) => this.#toNote(row)));
  }

  /** La nota se reconstruye contra su orden, que valida el destino, y sus correcciones en orden. */
  async #toNote(row: NoteRow): Promise<Note> {
    const order = await this.#orders.findById(new OrderId(row.order_id));
    const [first, ...corrections] = row.versions.map((version) => ({
      ...version,
      at: new Date(version.at),
    }));
    if (order === null || first === undefined) {
      throw WorkOrderPostgresError.invalidStoredValue("note", "without order or versions");
    }
    let note = Note.create({
      ...first,
      id: row.id,
      order,
      kind: row.kind,
      ...(row.line_id === null ? {} : { lineId: row.line_id }),
      ...(row.item_id === null ? {} : { itemId: row.item_id }),
    });
    for (const correction of corrections) note = note.correct(correction);
    return note;
  }
}
