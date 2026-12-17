// Resumen de latencias y tablas ASCII del bench. Los percentiles son por rango
// mas cercano: el valor de una llamada real, sin interpolar.

const INTEGER = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 0 });

export function percentile(sorted, fraction) {
  if (sorted.length === 0) {
    return 0;
  }

  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));

  return sorted[index];
}

export function summarize(latencies) {
  if (latencies.length === 0) {
    return { count: 0, min: 0, max: 0, p50: 0, p95: 0, p99: 0 };
  }

  const sorted = [...latencies].toSorted((left, right) => left - right);

  return {
    count: sorted.length,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
  };
}

export function formatMs(value) {
  if (value >= 100) {
    return value.toFixed(1);
  }

  if (value >= 10) {
    return value.toFixed(2);
  }

  return value.toFixed(3);
}

export function formatRate(value) {
  return value.toFixed(1);
}

export function formatSeconds(elapsedMs) {
  if (elapsedMs < 1000) {
    return `${formatMs(elapsedMs)} ms`;
  }

  return `${(elapsedMs / 1000).toFixed(2)} s`;
}

export function formatCount(value) {
  return INTEGER.format(value);
}

function cell(text, width, align) {
  return align === "right" ? text.padStart(width) : text.padEnd(width);
}

/** Arma las lineas de una tabla ASCII legible, con columnas alineadas. */
export function renderTable(headers, rows) {
  const columns = headers.map((header) => ({
    label: header.label,
    align: header.align ?? "left",
  }));

  const widths = columns.map((column, index) => {
    const values = rows.map((row) => String(row[index] ?? ""));

    return Math.max(column.label.length, ...values.map((value) => value.length));
  });

  const line = (values) =>
    values
      .map((value, index) => cell(String(value ?? ""), widths[index], columns[index].align))
      .join("  ");

  const rule = widths.map((width) => "-".repeat(width)).join("  ");

  return [line(columns.map((column) => column.label)), rule, ...rows.map((row) => line(row))];
}

export function printTable(headers, rows) {
  for (const line of renderTable(headers, rows)) {
    console.log(line);
  }
}

function caseRow(item) {
  return [
    item.name,
    formatCount(item.ops),
    formatSeconds(item.elapsedMs),
    formatRate(item.opsPerSecond),
    formatMs(item.summary.p50),
    formatMs(item.summary.p95),
    formatMs(item.summary.p99),
    item.status,
  ];
}

/** Tabla de casos de idempotencia o concurrencia, con su distribucion debajo. */
export function printCases(title, cases) {
  console.log(title);
  console.log("");

  const headers = [
    { label: "caso" },
    { label: "ops", align: "right" },
    { label: "duracion", align: "right" },
    { label: "ops/s", align: "right" },
    { label: "p50", align: "right" },
    { label: "p95", align: "right" },
    { label: "p99", align: "right" },
    { label: "estado" },
  ];

  printTable(
    headers,
    cases.map((item) => caseRow(item)),
  );

  for (const item of cases) {
    if (item.detail) {
      console.log(`  ${item.name}: ${item.detail}`);
    }
  }

  console.log("");
}

function operationRow(item) {
  return [
    item.name,
    formatCount(item.count),
    formatRate(item.opsPerSecond),
    formatCount(item.errors),
    formatMs(item.summary.p50),
    formatMs(item.summary.p95),
    formatMs(item.summary.p99),
  ];
}

/** Tabla de la prueba de carga por operacion, con fila total opcional. */
export function printLoadTable(rows, total) {
  const headers = [
    { label: "operacion" },
    { label: "llamadas", align: "right" },
    { label: "ops/s", align: "right" },
    { label: "errores", align: "right" },
    { label: "p50", align: "right" },
    { label: "p95", align: "right" },
    { label: "p99", align: "right" },
  ];

  const tableRows = rows.map((item) => operationRow(item));
  if (total !== undefined) {
    tableRows.push(operationRow(total));
  }

  printTable(headers, tableRows);
}

export function printFailureList(failures) {
  if (failures.length === 0) {
    return;
  }

  console.log("fallos:");
  for (const failure of failures) {
    console.log(`  - ${failure}`);
  }
  console.log("");
}
