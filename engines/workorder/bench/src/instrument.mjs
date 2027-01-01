// Mide cada sentencia del adaptador envolviendo el pool: el adaptador no cambia.
const CHILD_UPSERT =
  /^\s*insert into workorder\.order_(items|outputs|lines|closures|handovers|reentries|deadline_changes)\b/;

const KINDS = [
  ["childUpsert", CHILD_UPSERT],
  ["orderRead", /jsonb_strip_nulls/],
  ["idempotency", /workorder\.idempotency_keys/],
  ["commit", /^commit$/],
];

export const SQL_KINDS = [...KINDS.map(([kind]) => kind), "otherSql"];

export function instrument(pool) {
  const totals = {};
  const reset = () => {
    for (const kind of SQL_KINDS) totals[kind] = 0;
  };
  reset();
  const connect = async () => {
    const client = await pool.connect();
    return {
      async query(text, values) {
        const kind = KINDS.find(([, pattern]) => pattern.test(text))?.[0] ?? "otherSql";
        const started = process.hrtime.bigint();
        try {
          return await client.query(text, values);
        } finally {
          totals[kind] += Number(process.hrtime.bigint() - started) / 1e6;
        }
      },
      release: (error) => client.release(error),
    };
  };
  return { pool: { connect }, totals, reset };
}
