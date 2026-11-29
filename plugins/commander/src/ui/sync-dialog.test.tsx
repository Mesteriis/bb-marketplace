// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { parsePosix } from "../core/path.ts";
import { isRemoteEndpoint } from "./model.ts";
import { SyncDialog } from "./sync-dialog.tsx";

vi.mock("@get-bb/plugin-sdk/app", () => ({ experimental_Icon: () => null }));
afterEach(cleanup);

const S3 = "s3:5b568675-f842-4a96-83e0-78ae53d96024";
const paths = { left: { endpoint: "host:test", path: parsePosix("/a") }, right: { endpoint: S3, path: parsePosix("/b") } };
const views = [{ id: "host:test", provider: "local" }, { id: S3, provider: "s3" }];

it("a remote provider that is not SFTP (S3): comparing by SHA-256 asks for the estimate first, and creates nothing before it is confirmed", async () => {
  const api = { estimate: vi.fn(async () => ({ estimateId: "00000000-0000-4000-8000-0000000000ee", bytesPlanned: "5", bytesByEndpoint: [] })), create: vi.fn(), run: vi.fn() };
  render(<SyncDialog paths={paths} labels={["Host", "Bucket"]} api={api as never} remote={(id) => isRemoteEndpoint(views, id)} close={() => undefined} />);
  fireEvent.click(screen.getByRole("checkbox", { name: /SHA-256/ }));
  fireEvent.click(screen.getByRole("button", { name: /Построить|План|Рассчитать|Сравнить/i }));
  await waitFor(() => expect(api.estimate).toHaveBeenCalledTimes(1));
  expect(api.create).not.toHaveBeenCalled();
});

it("remote is a property of the provider kind: hosts and archives are not, an unlisted id is not", () => {
  expect(isRemoteEndpoint([{ id: "a", provider: "archive" }, { id: "b", provider: "local" }, { id: "c", provider: "sftp" }, { id: "d", provider: "webdav" }], "a")).toBe(false);
  expect(isRemoteEndpoint([{ id: "c", provider: "sftp" }, { id: "d", provider: "webdav" }], "d")).toBe(true);
  expect(isRemoteEndpoint([], "s3:x")).toBe(false);
});
