// The owner's «Книги» RPC; `bb` is already scoped to the archive right.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { booksRpcSchemas } from "../../../core/books/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { booksWorkbook } from "./workbook.ts";
import { BooksError, type BooksService } from "./service.ts";

export function registerBooks(bb: BbPluginApi, books: BooksService, resolveActor: () => Actor, taxpayer: () => { taxId: string | null; name: string }) {
  async function run<T>(action: (actor: Actor) => T | Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      if (error instanceof BooksError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      if (error instanceof z.ZodError) throw new experimental_PluginRpcRefusal({ code: "invalid", message: error.issues.map(issue => issue.message).join(" ") });
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(booksRpcSchemas), {
    "books.view": input => run(() => books.view(input)),
    "books.post": () => run(actor => books.post(actor)),
    "books.check": () => run(() => books.check()),
    "books.reconcile": () => run(() => books.reconcile()),
    "books.export": ({ year }) => run(async () => booksWorkbook(year, await books.entries(), taxpayer())),
  });
}
