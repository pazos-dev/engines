import {
  Email,
  User,
  UserId,
  UserSettings,
  type UserInsertion,
  type UserRepository,
  type UserStatus,
} from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";
import { RecordVanishedError } from "../pg/index.js";

interface UserRow {
  readonly id: string;
  readonly email: string;
  readonly status: UserStatus;
  readonly email_verified_at: Date | null;
}

const USER_COLUMNS = "id, email, status, email_verified_at";

/**
 * El repositorio de usuarios contra la tabla `"user"` de D11 (D35, D41).
 *
 * `findByEmail` busca por `email_normalized`, que es la columna generada sobre la que D35 declara el
 * unico: `Ana@Example.COM` y `ana@example.com` son la misma persona. El adaptador no normaliza nada,
 * porque el `Email` ya viene en esa forma.
 *
 * `insert` es un alta y no un upsert. La carrera del alta la decide el unico de la base y no la
 * pre-consulta del caso de uso: el `on conflict` no escribe y el puerto responde `emailTaken` con la
 * fila guardada, para que el caso de uso la traduzca a su propio error con nombre (L24).
 *
 * `update` reemplaza una fila ya guardada y falla si no toco ninguna: `WHERE id = $1` no crea usuarios.
 * `findSettings` rehidrata el jsonb migrado y `updateSettings` escribe solo esa columna con el jsonb
 * que el value object valido; el dominio `identity_settings` sigue siendo la ultima guarda (D14, D42).
 */
export class PgUserRepository implements UserRepository {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async findByEmail(email: Email): Promise<User | null> {
    const { rows } = await this.#database.query<UserRow>(
      `select ${USER_COLUMNS} from "user" where email_normalized = $1`,
      [email.value],
    );

    const [row] = rows;

    return row === undefined ? null : toUser(row);
  }

  async findById(userId: UserId): Promise<User | null> {
    const { rows } = await this.#database.query<UserRow>(
      `select ${USER_COLUMNS} from "user" where id = $1`,
      [userId.value],
    );

    const [row] = rows;

    return row === undefined ? null : toUser(row);
  }

  async findSettings(userId: UserId): Promise<UserSettings | null> {
    const { rows } = await this.#database.query<{ readonly settings: unknown }>(
      'select settings from "user" where id = $1',
      [userId.value],
    );

    const [row] = rows;

    if (row === undefined || row.settings === null || row.settings === undefined) {
      return null;
    }

    return UserSettings.fromJSON(row.settings);
  }

  async insert(user: User): Promise<UserInsertion> {
    const { rows } = await this.#database.query<{ id: string }>(
      `insert into "user" (id, email, status, email_verified_at)
       values ($1, $2, $3, $4)
       on conflict (email_normalized) do nothing
       returning id`,
      [user.id.value, user.email.value, user.status, user.emailVerifiedAt],
    );

    if (rows.length === 1) {
      return { status: "inserted" };
    }

    // El conflicto dice que el correo ya tenia dueno; lo que se devuelve es la fila guardada, no la
    // intentada. Si ya no esta, otra transaccion la borro en el medio y el puerto no tiene respuesta
    // para eso: un usuario con historia no se borra (D41), asi que es un fallo que hay que ver.
    const stored = await this.findByEmail(user.email);

    if (stored === null) {
      throw new RecordVanishedError("user", user.email.value);
    }

    return { status: "emailTaken", user: stored };
  }

  async update(user: User): Promise<void> {
    const { rowCount } = await this.#database.query(
      `update "user" set email = $2, status = $3, email_verified_at = $4 where id = $1`,
      [user.id.value, user.email.value, user.status, user.emailVerifiedAt],
    );

    if ((rowCount ?? 0) !== 1) {
      throw new RecordVanishedError("user", user.id.value);
    }
  }

  async updateSettings(userId: UserId, settings: UserSettings): Promise<void> {
    const { rowCount } = await this.#database.query(
      'update "user" set settings = $2::identity_settings where id = $1',
      [userId.value, JSON.stringify(settings.toJSON())],
    );

    if ((rowCount ?? 0) !== 1) {
      throw new RecordVanishedError("user", userId.value);
    }
  }
}

function toUser(row: UserRow): User {
  const emailVerifiedAt = row.email_verified_at;

  return new User({
    id: new UserId(row.id),
    email: new Email(row.email),
    status: row.status,
    ...(emailVerifiedAt === null ? {} : { emailVerifiedAt }),
  });
}
