import type { QueryResult, QueryResultRow } from "pg";

import { CompanyScopeConflictError } from "../core/application/shared/companyScopeError.js";
import type CompanyId from "../core/domain/shared/companyId.js";
import PostgresSession, {
  type CatalogSession,
  type SqlSession,
  type TransactionOptions,
} from "./session.js";

/** Consulta que fija la compañía en la transacción; dura lo que dura la transacción. */
const SET_COMPANY = "select set_config('app.company_id', $1, true)";

/**
 * Envuelve una sesión de transporte con un alcance de compañía fijo.
 *
 * Sirve para sesiones ajenas —las de otro motor— y para sesiones de sistema: fija
 * `app.company_id` en cada transacción que abre, así las políticas de RLS se aplican
 * aunque quien prestó la sesión no conozca la compañía del catálogo.
 */
export default class CompanySession implements CatalogSession {
  private readonly inner: SqlSession;
  private readonly _company: CompanyId;

  constructor(session: SqlSession, company: CompanyId) {
    this.inner = session;
    this._company = company;
  }

  /** La compañía del alcance: nunca falta en esta sesión. */
  get company(): CompanyId {
    return this._company;
  }

  requireCompany(): CompanyId {
    return this._company;
  }

  /** Garantiza la compañía aunque la consulta suelta abra su propia transacción corta. */
  query<Row extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<Row>> {
    return this.transaction(() => this.inner.query<Row>(text, values));
  }

  transaction<T>(work: () => Promise<T>, options: TransactionOptions = {}): Promise<T> {
    return this.inner.transaction(async () => {
      await this.inner.query(SET_COMPANY, [this._company.value]);
      return work();
    }, options);
  }
}

/**
 * Acota una sesión a una compañía, o reutiliza la que ya está acotada a esa misma.
 *
 * Una sesión ya acotada a otra compañía se rechaza al montar: no se reacota en silencio.
 */
export const scopeSession = (session: SqlSession, company: CompanyId): CatalogSession => {
  if (session instanceof PostgresSession || session instanceof CompanySession) {
    const current = session.company;

    if (current !== null) {
      if (!current.equals(company)) {
        throw new CompanyScopeConflictError(current.value, company.value);
      }

      return session;
    }
  }

  return new CompanySession(session, company);
};
