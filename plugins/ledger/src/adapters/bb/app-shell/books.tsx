import { useEffect, useRef, useState } from "react";
import { booksRpcSchemas as schemas } from "../../../core/books/contract.ts";
import type { BookKind } from "../../../core/books/model.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { BooksScreen } from "../../../ui/books/index.tsx";
import { entrySection } from "../../../ui/books/model.ts";
import { Notice } from "../../../ui/kit/notice.tsx";
import { LedgerClientError } from "../client/index.ts";
import { downloadFinanceFile, useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

async function explained<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (error instanceof LedgerClientError && error.reason) throw new Error(error.reason);
    throw error;
  }
}

/** «Книги»: the books.* RPC behind the screen. */
export function ConnectedBooks({ call, session, navigate }: LedgerScreenProps) {
  if (!session.scopes.includes("archive")) return <Notice tone="warning">Книги доступны с правом на архив.</Notice>;
  return <BooksData call={call} navigate={navigate} />;
}

function BooksData({ call, navigate }: Pick<LedgerScreenProps, "call" | "navigate">) {
  // The year in the plugin's time zone: the server's today (on 1 January before 01:00 in Madrid UTC is still last year).
  const [year, setYear] = useState(() => Number(civilDay(new Date(), "Europe/Madrid").slice(0, 4)));
  const chosen = useRef(false);
  const [quarter, setQuarter] = useState<number | null>(null);
  const [book, setBook] = useState<BookKind>("issued");
  const { data: view, refresh: refreshView } = useFinanceData(async () =>
    schemas["books.view"].output.parse(await explained(call("books.view", { book, year, quarter }))));
  const { data: reconcile, refresh: refreshReconcile } = useFinanceData(async () =>
    schemas["books.reconcile"].output.parse(await explained(call("books.reconcile", {}))));
  const shown = useRef({ year, quarter, book });
  useEffect(() => {
    const was = shown.current;
    if (was.year !== year || was.quarter !== quarter || was.book !== book) void refreshView();
    shown.current = { year, quarter, book };
  }, [year, quarter, book]);
  useEffect(() => {
    if (chosen.current || view.status !== "ready") return;
    chosen.current = true;
    const today = Number(view.value.today.slice(0, 4));
    if (today !== year) setYear(today);
  }, [view]);
  return <BooksScreen year={year} setYear={value => { chosen.current = true; setYear(value); }} quarter={quarter} setQuarter={setQuarter} book={book} setBook={setBook} view={view} reconcile={reconcile}
    post={async () => {
      const result = schemas["books.post"].output.parse(await explained(call("books.post", {})));
      await Promise.all([refreshView(), refreshReconcile()]);
      return result;
    }}
    exportBook={async () => {
      const file = schemas["books.export"].output.parse(await explained(call("books.export", { year, book })));
      downloadFinanceFile(file.name, file.contentBase64, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      return { gaps: file.gaps };
    }}
    open={entry => navigate(entrySection(entry))} />;
}
