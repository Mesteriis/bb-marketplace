import type { z } from "zod";
import type { changesTarget } from "./thread-changes-contract.ts";
import { validateWorktree } from "./local-git.ts";
import { createRunGit, defaultBase, diff, type RunGit } from "./review-git.ts";

export async function readThreadChanges(path:string, target:z.infer<typeof changesTarget>, base:string|null, signal?:AbortSignal) {
  const root = await validateWorktree(path, signal, true);
  const git = createRunGit(60_000, signal);
  // The card reads only local objects, including in copies with a configured credential helper.
  const run:RunGit = (cwd,args,options) => git(cwd,[
    "--no-lazy-fetch","-c","protocol.allow=never","-c","credential.helper=",
    "-c","diff.ignoreSubmodules=dirty",...args,
  ],options);
  const ref = await run(root,["symbolic-ref","--quiet","--short","HEAD"],{allowFailure:true});
  const branch = ref.ok ? ref.stdout.trim() : null;
  const oid = await run(root,["rev-parse","--verify","--quiet","HEAD"],{allowFailure:true});
  const head = oid.ok ? oid.stdout.trim() : null;
  if (target.kind === "branch" && head && !base) base = await defaultBase(run,root);
  if (target.kind === "branch" && head && !base) throw new Error("UNKNOWN_REVISION");
  const query = target.kind !== "branch" ? target : !head || !base || branch === base
    ? {kind:"uncommitted" as const} : {kind:"all" as const,base};
  return {branch,head,base,value:await diff(run,root,query,false)};
}
