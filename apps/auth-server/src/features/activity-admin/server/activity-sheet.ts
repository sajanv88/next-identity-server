import { strToU8, zipSync } from "fflate";
import type { ActivityItem } from "../types";

// An .xlsx workbook: a zip of the few XML files a spreadsheet needs, with one sheet. Every
// value is an inline string (or a date), never a formula, so nothing in a cell runs in Excel.

type Cell = { text: string } | { date: Date } | { header: string };

const COLUMNS: { title: string; width: number; value: (item: ActivityItem) => Cell }[] = [
  { title: "When (UTC)", width: 20, value: (item) => ({ date: item.at }) },
  { title: "What", width: 18, value: (item) => ({ text: item.what }) },
  { title: "How", width: 28, value: (item) => ({ text: item.how ?? "" }) },
  {
    title: "Person",
    width: 24,
    value: (item) => ({
      text:
        item.person.kind === "account"
          ? item.person.name || item.person.email
          : item.person.kind === "deleted"
            ? "Deleted account"
            : "",
    }),
  },
  {
    title: "Email",
    width: 30,
    value: (item) => ({ text: item.person.kind === "account" ? item.person.email : "" }),
  },
  {
    title: "Switched from",
    width: 30,
    value: (item) => ({
      text:
        item.switchedFrom?.kind === "account"
          ? item.switchedFrom.email
          : item.switchedFrom?.kind === "deleted"
            ? "Deleted account"
            : "",
    }),
  },
  { title: "App", width: 24, value: (item) => ({ text: item.app?.name ?? "" }) },
  { title: "Client ID", width: 36, value: (item) => ({ text: item.app?.clientId ?? "" }) },
  { title: "APIs", width: 36, value: (item) => ({ text: item.resources.join(" ") }) },
  { title: "Scopes", width: 30, value: (item) => ({ text: item.scopes.join(" ") }) },
  { title: "Outcome", width: 24, value: (item) => ({ text: item.refusal ?? "OK" }) },
  { title: "Address", width: 18, value: (item) => ({ text: item.ip ?? "" }) },
];

// Characters XML 1.0 can't hold at all, dropped rather than escaped.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;

function xml(value: string): string {
  return value
    .replace(NOT_XML, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function column(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

// Every cell is cut to this, so 10,000 rows stay a sheet of a few megabytes.
const CELL_LIMIT = 300;

// Excel counts days from 30 December 1899.
const serial = (date: Date) => date.getTime() / 86_400_000 + 25_569;

function cell(ref: string, value: Cell): string {
  if ("date" in value) return `<c r="${ref}" s="2"><v>${serial(value.date)}</v></c>`;
  const [text, style] = "header" in value ? [value.header, ' s="1"'] : [value.text, ""];
  const shown = text.length > CELL_LIMIT ? `${text.slice(0, CELL_LIMIT - 1)}…` : text;
  return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xml(shown)}</t></is></c>`;
}

function sheet(items: ActivityItem[]): string {
  const last = column(COLUMNS.length - 1);
  const header = `<row r="1">${COLUMNS.map((c, i) => cell(`${column(i)}1`, { header: c.title })).join("")}</row>`;
  const rows = items.map(
    (item, row) =>
      `<row r="${row + 2}">${COLUMNS.map((c, i) => cell(`${column(i)}${row + 2}`, c.value(item))).join("")}</row>`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
    `<cols>${COLUMNS.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"/>`).join("")}</cols>`,
    `<sheetData>${header}${rows.join("")}</sheetData>`,
    `<autoFilter ref="A1:${last}${items.length + 1}"/>`,
    "</worksheet>",
  ].join("");
}

const CONTENT_TYPES = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
  '<Default Extension="xml" ContentType="application/xml"/>',
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
  '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
  "</Types>",
].join("");

const ROOT_RELS = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
  "</Relationships>",
].join("");

const WORKBOOK = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
  '<sheets><sheet name="Activity" sheetId="1" r:id="rId1"/></sheets>',
  "</workbook>",
].join("");

const WORKBOOK_RELS = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
  "</Relationships>",
].join("");

// Three styles: plain, the bold header, and a date and time.
const STYLES = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
  '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts>',
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>',
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>',
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>',
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
  '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>',
  "</styleSheet>",
].join("");

export function activitySheet(items: ActivityItem[]): Uint8Array {
  return zipSync({
    "[Content_Types].xml": strToU8(CONTENT_TYPES),
    "_rels/.rels": strToU8(ROOT_RELS),
    "xl/workbook.xml": strToU8(WORKBOOK),
    "xl/_rels/workbook.xml.rels": strToU8(WORKBOOK_RELS),
    "xl/styles.xml": strToU8(STYLES),
    "xl/worksheets/sheet1.xml": strToU8(sheet(items)),
  });
}
