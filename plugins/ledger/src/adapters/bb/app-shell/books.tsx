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
  const [year, setYear] = useState(() => Number(civilDay(new Date(), "UTC").slice(0, 4)));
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
  return <BooksScreen year={year} setYear={setYear} quarter={quarter} setQuarter={setQuarter} book={book} setBook={setBook} view={view} reconcile={reconcile}
    post={async () => {
      const result = schemas["books.post"].output.parse(await explained(call("books.post", {})));
      await Promise.all([refreshView(), refreshReconcile()]);
      return result;
    }}
    exportYear={async () => {
      const file = schemas["books.export"].output.parse(await explained(call("books.export", { year })));
      downloadFinanceFile(file.name, file.contentBase64, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    }}
    open={entry => navigate(entrySection(entry))} />;
}
