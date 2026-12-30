import { isAbsolute } from "node:path";
import { discardRepositoryStage, publishRepository, RepositoryPathTaken, requireFreeRepositoryPath, stageRepository, type StagedRepository } from "./empty-repository.ts";
import { commonArgs, createGitLaunch, findGit, GIT_DIRECTORIES, gitEnv, inspectRepo, localGitArgs } from "./projects-repo-facts-host.ts";

type Problem = "not_absolute" | "not_local" | "not_repository" | "directory" | "git";
export class ProductRepositoryError extends Error {
  constructor(readonly problem: Problem) { super(problem); }
}

async function localSource(source: string): Promise<string> {
  if (/^[^/\s]+:/u.test(source)) throw new ProductRepositoryError("not_local");
  if (!isAbsolute(source) || /[\u0000-\u001f]/u.test(source)) throw new ProductRepositoryError("not_absolute");
  const found = await inspectRepo({ path: source }, {}).catch(() => undefined);
  if (!found || found.answer.headCommit === null || found.answer.incomplete || found.answer.objectFormat !== "sha1")
    throw new ProductRepositoryError("not_repository");
  return found.repository;
}

async function cloneFork(path: string, source: string): Promise<void> {
  const launch = createGitLaunch();
  const command = await findGit(GIT_DIRECTORIES, path);
  const env = gitEnv(path);
  const run = (args: string[], local = false) => launch(args, {
    command, cwd: path, env: { ...env, GIT_ALLOW_PROTOCOL: local ? "file" : "none" }, timeoutMs: 120_000,
  });
  const from = await localSource(source);
  const clone = await run([...localGitArgs(), "clone", "--no-local", "--no-checkout", "--no-recurse-submodules", "--template=", "--origin", "source", "--", from, path], true);
  if (clone.code !== 0) throw new ProductRepositoryError("not_repository");
  // Оставляем историю и ссылки источника, но не сохраняем его адрес для последующих обращений.
  const forget = await run([...commonArgs(path), "config", "--local", "--unset-all", "remote.source.url"]);
  const checkout = await run([...commonArgs(path), "checkout", "--no-recurse-submodules", "-B", "main", "HEAD"]);
  if (forget.code !== 0 || checkout.code !== 0) throw new ProductRepositoryError("git");
}

type ProductPreparation =
  | { readonly path: string; readonly phase: "check"; readonly source?: string | undefined }
  | { readonly path: string; readonly phase: "stage"; readonly temp: string; readonly source?: string | undefined }
  | { readonly path: string; readonly phase: "publish"; readonly staged: StagedRepository }
  | { readonly path: string; readonly phase: "discard"; readonly temp: string; readonly mayBePublished: boolean };

async function prepare(input: ProductPreparation): Promise<{ path: string; staged?: StagedRepository; published?: boolean }> {
  if (input.phase === "discard") {
    const published = await discardRepositoryStage(input.path, input.temp, input.mayBePublished);
    return { path: input.path, published };
  }
  if (input.phase === "publish") {
    await publishRepository(input.path, input.staged);
    return { path: input.path };
  }
  if (input.phase === "check") {
    if (input.source !== undefined) await localSource(input.source);
    return { path: await requireFreeRepositoryPath(input.path) };
  }
  const { path, source, temp } = input;
  return { path, staged: await stageRepository(path, source === undefined ? undefined : (scratch) => cloneFork(scratch, source), temp) };
}

export async function prepareProductRepository(input: ProductPreparation) {
  return prepare(input).catch((error: unknown) => {
    if (error instanceof ProductRepositoryError) throw error;
    throw new ProductRepositoryError(error instanceof RepositoryPathTaken || (error as NodeJS.ErrnoException).code ? "directory" : "git");
  });
}
