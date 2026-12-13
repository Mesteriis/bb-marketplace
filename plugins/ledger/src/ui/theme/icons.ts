import type { LedgerArea } from "../shell/areas.ts";
import type { LedgerSection } from "../shell/sections.ts";

export const ledgerSectionIcons = {
  overview: "GridView",
  history: "TimeSchedule",
  personal: "Wallet",
  forecast: "ChartColumn",
  budget: "ChartColumn",
  cashflow: "Wallet",
  subscriptions: "Calendar03",
  clients: "UserRound",
  accounts: "CreditCard",
  zenmoney: "ArrowReloadHorizontal",
  migration: "ArrowUpDown",
  inbox: "GridView",
  triage: "GridView",
  deadlines: "Calendar03",
  time: "Clock",
  month: "Calendar03",
  close: "CalendarCheckOut02",
  contracts: "FileText",
  documents: "Archive",
  invoices: "File",
  expenses: "FolderOpen",
  bank: "Repeat",
  taxHome: "GridView",
  tax: "ChartColumn",
  spainTax: "ChartColumn",
  radar: "ChartColumn",
  irpf: "ChartColumn",
  books: "FileText",
  periods: "Lock",
  quarter: "PackageReceive",
  archive: "Archive",
  backup: "ArchiveRestore",
} as const satisfies Record<LedgerSection, string>;

/** The eight areas of the navigation, by names BB's icon set already serves to this plugin. */
export const ledgerAreaIcons = {
  overview: "GridView",
  inbox: "ListTodo",
  cashflow: "ChartColumn",
  work: "FileText",
  finance: "Wallet",
  taxes: "Calendar03",
  documents: "FolderOpen",
  settings: "Settings",
} as const satisfies Record<LedgerArea, string>;

export const ledgerActionIcons = {
  menu: "PanelLeft",
  settings: "Settings",
  unlock: "SquareUnlock02",
  logout: "Lock",
  refresh: "ArrowReloadHorizontal",
  add: "Plus",
  confirm: "Check",
  attach: "Paperclip",
  download: "Download",
  restore: "ArchiveRestore",
} as const;
