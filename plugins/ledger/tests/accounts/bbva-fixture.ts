// A synthetic BBVA «Últimos movimientos» workbook: a header block, the column titles and three operations.
import { writeZip } from "../../src/adapters/bb/export/zip.ts";

type Cell = string | number | null;
// Excel writes control characters, which XML cannot hold, as `_xHHHH_`.
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, char => `_x${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}_`);

export const bbvaRows: Cell[][] = [
  ["F.Valor", "Fecha", "Concepto", "Movimiento", "Importe", "Divisa", "Disponible", "Divisa", "Observaciones"],
  ["12/08/2026", "13/08/2026", "Pago con tarjeta", "Café Síntesis", -12.5, "EUR", 1234.5, "EUR", "Tarjeta 4111111111111111"],
  ["14/08/2026", "14/08/2026", "Transferencia recibida", "Cliente Sintético SL", 2000, "EUR", 3234.5, "EUR", null],
  ["14/08/2026", "15/08/2026", "Comisión", "Comisión", -3.1, "EUR", 3231.4, "EUR", "  Comisión "],
];

export function bbvaWorkbook(rows: Cell[][] = bbvaRows) {
  const shared: string[] = [];
  const index = (text: string) => {
    const found = shared.indexOf(text);
    return found >= 0 ? found : shared.push(text) - 1;
  };
  const sheetRows = [
    [null, "Últimos movimientos"],
    [null, "Fecha de generación del informe:", "16/08/2026"],
    [],
    ...rows.map(row => [null, ...row]),
  ];
  const xmlRows = sheetRows.map((row, r) => `<row r="${r + 1}">${row.map((cell, c) => {
    if (cell === null || cell === undefined) return "";
    const ref = `${String.fromCharCode(65 + c)}${r + 1}`;
    return typeof cell === "number" ? `<c r="${ref}"><v>${cell}</v></c>` : `<c r="${ref}" t="s"><v>${index(cell)}</v></c>`;
  }).join("")}</row>`).join("");
  const text = (value: string) => new TextEncoder().encode(value);
  return writeZip([
    { path: "[Content_Types].xml", bytes: text('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
    { path: "xl/workbook.xml", bytes: text('<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Movimientos" sheetId="1" r:id="rId1"/></sheets></workbook>') },
    { path: "xl/_rels/workbook.xml.rels", bytes: text('<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/movements.xml"/></Relationships>') },
    { path: "xl/worksheets/movements.xml", bytes: text(`<?xml version="1.0"?><worksheet><sheetData>${xmlRows}</sheetData></worksheet>`) },
    { path: "xl/sharedStrings.xml", bytes: text(`<?xml version="1.0"?><sst>${shared.map(value => `<si><t xml:space="preserve">${escape(value)}</t></si>`).join("")}</sst>`) },
  ]);
}
