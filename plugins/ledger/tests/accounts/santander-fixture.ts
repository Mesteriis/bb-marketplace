// A synthetic Santander España «export_excel» workbook: the header block (product, IBAN, export time, holder, balance),
// «Movimientos», the column titles and the operations, newest first. Every value is a shared string, as the bank writes.
import { writeZip } from "../../src/adapters/bb/export/zip.ts";

export type SantanderRow = [posted: string, value: string, concept: string, amount: string, balance: string, currency: string];

export const santanderTitles = ["Fecha operación", "Fecha valor", "Concepto", "Importe", "Saldo", "Divisa"];

/** Five operations from 2.000,00 EUR; two equal ones on 04/12. Newest first. */
export const santanderRows: SantanderRow[] = [
  ["04/12/2026", "04/12/2026", "TRANSACCION CONTACTLESS EN BAR SINTETICO", "−20,00", "812,94", "EUR"],
  ["04/12/2026", "04/12/2026", "TRANSACCION CONTACTLESS EN BAR SINTETICO", "−20,00", "832,94", "EUR"],
  ["03/12/2026", "03/12/2026", "PAGO MOVIL EN CAFE SINTETICO, TARJ. :*111111", "−12,50", "852,94", "EUR"],
  ["02/12/2026", "01/12/2026", "COMPRA TIENDA SINTETICA, TARJETA 4111111111111111 , COMISION 0,00", "−1.234,56", "865,44", "EUR"],
  ["01/12/2026", "01/12/2026", "TRANSFERENCIA INMEDIATA DE PERSONA SINTETICA", "100,00", "2.100,00", "EUR"],
];

export type SantanderSheet = {
  rows?: SantanderRow[]; titles?: string[]; balance?: string; iban?: string; exported?: string; product?: string;
};

export function santanderWorkbook({
  rows = santanderRows, titles = santanderTitles, balance = "812,94 EUR", iban = "ES91 2100 0418 4502 0005 1332",
  exported = "05/12/2026 | 12:20:11", product = "CUENTA ONLINE SANTANDER",
}: SantanderSheet = {}) {
  const shared: string[] = [];
  const index = (text: string) => {
    const found = shared.indexOf(text);
    return found >= 0 ? found : shared.push(text) - 1;
  };
  // Row 5 is absent, as in the bank's file; A1:B4 is a merged logo cell without values.
  const sheetRows: [number, (string | null)[]][] = [
    [1, [null, null, product, "FECHA"]],
    [2, [null, null, iban, exported]],
    [3, [null, null, "Titular", "Saldo"]],
    [4, [null, null, "TITULAR SINTETICO", balance]],
    [6, ["Movimientos"]],
    [7, titles],
    ...rows.map((row, at): [number, string[]] => [8 + at, row]),
  ];
  const xmlRows = sheetRows.map(([r, row]) => `<row r="${r}">${row.map((cell, c) => cell === null ? ""
    : `<c r="${String.fromCharCode(65 + c)}${r}" t="s"><v>${index(cell)}</v></c>`).join("")}</row>`).join("");
  const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const text = (value: string) => new TextEncoder().encode(value);
  return writeZip([
    { path: "[Content_Types].xml", bytes: text('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
    { path: "xl/workbook.xml", bytes: text('<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="export_excel" sheetId="1" r:id="rId1"/></sheets></workbook>') },
    { path: "xl/_rels/workbook.xml.rels", bytes: text('<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>') },
    { path: "xl/worksheets/sheet1.xml", bytes: text(`<?xml version="1.0"?><worksheet><dimension ref="A1:F${7 + rows.length}"/><sheetData>${xmlRows}</sheetData><mergeCells count="1"><mergeCell ref="A1:B4"/></mergeCells><drawing r:id="rId1"/></worksheet>`) },
    { path: "xl/drawings/drawing1.xml", bytes: text('<?xml version="1.0"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"/>') },
    { path: "xl/media/image1.png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
    { path: "xl/sharedStrings.xml", bytes: text(`<?xml version="1.0"?><sst>${shared.map(value => `<si><t xml:space="preserve">${escape(value)}</t></si>`).join("")}</sst>`) },
  ]);
}
