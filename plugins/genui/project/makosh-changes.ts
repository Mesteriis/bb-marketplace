import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { matchesPathFilter, type ChangesTarget, type ChangesResult, type ChangesScope, type ChangedFile } from "../core/project";

const file = z.object({
  path:z.string(), previousPath:z.string().nullable(), additions:z.number(), deletions:z.number(),
  changeKind:z.enum(["added","copied","deleted","modified","renamed","type_changed"]),
  binary:z.boolean(), untracked:z.boolean(), patch:z.string().nullable(), tooLarge:z.boolean(),
});
const output = z.discriminatedUnion("ok", [
  z.object({ok:z.literal(false),code:z.string(),next:z.string()}),
  z.object({ok:z.literal(true),head:z.string().nullable(),branch:z.string().nullable(),base:z.string().nullable(),
    value:z.object({files:z.array(file),truncated:z.boolean(),headSha:z.string().nullable().optional()})}),
]);

export async function makoshChanges(sdk:BbPluginApi["sdk"], threadId:string, target:ChangesTarget,
  filter:readonly string[] | null):Promise<ChangesResult> {
  const result = await sdk.plugins.callRpc({pluginId:"bb-git-dashboard",method:"threadChanges",input:{threadId,target},outputSchema:output});
  if (!result.ok) return {ok:false,reason:"unavailable",message:result.code + ": " + result.next};
  const {head,branch,base,value} = result;
  let scope:ChangesScope;
  if (target.kind === "commit") scope = {kind:"commit",sha:value.headSha ?? target.sha,subject:null};
  else if (target.kind === "uncommitted" || head === null) scope = {kind:"uncommitted",branch,unborn:head === null};
  else if (base) scope = {kind:"branch",branch,base,head:branch === null ? head.slice(0,7) : null,onBase:branch === base};
  else return {ok:false,reason:"unavailable",message:"This checkout has no default branch to compare with"};
  const shown = value.files.filter(f => matchesPathFilter(f.path,filter) || (f.previousPath !== null && matchesPathFilter(f.previousPath,filter)));
  const files:ChangedFile[] = shown.map(f => ({path:f.path,previousPath:f.previousPath,kind:f.changeKind,
    additions:f.additions,deletions:f.deletions,untracked:f.untracked,diff:f.binary ? "binary" : f.tooLarge ? "too-large" : "inline"}));
  const patches = shown.filter(f => !f.binary && !f.tooLarge).map(f => ({path:f.path,patch:f.patch ?? "",truncated:false}));
  return {ok:true,scope,files,totalFiles:value.files.length,filter,listTruncated:value.truncated,patches,
    livePatches:false,takenAt:Date.now(),stored:false};
}
