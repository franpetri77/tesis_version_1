// =============================================
// EXPORTACIÓN CSV DE REPORTES
// Arma el archivo en el navegador con lo que ya muestra la pantalla: no
// vuelve a consultar el servidor. Usa punto y coma y BOM UTF-8 para que
// Excel en español lo abra con acentos y columnas correctas, y números
// con coma decimal sin separador de miles.
// =============================================

export type CsvValue = string | number | null | undefined;

function cell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "number"
    ? value.toLocaleString("es-AR", { useGrouping: false, maximumFractionDigits: 2 })
    : /^[=+\-@]/.test(value) ? `'${value}` : value; // evita que Excel lo tome como fórmula
  return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Convierte filas en texto CSV (una lista de filas; una fila vacía deja un renglón en blanco). */
export function toCsv(rows: CsvValue[][]): string {
  return rows.map((row) => row.map(cell).join(";")).join("\r\n");
}

/** Descarga el CSV con el nombre indicado. */
export function downloadCsv(filename: string, rows: CsvValue[][]): void {
  const blob = new Blob(["\uFEFF" + toCsv(rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
