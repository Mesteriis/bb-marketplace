import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { accountHostOf } from "../../core/catalog/account-host.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { accountCheck, checkConnection } from "./connection.ts";
import type { AccountCheck } from "../../core/connections/health.ts";
import type { ConnectionInput } from "../../core/connection.ts";
import { account, type CatalogPage, type Provider, type Repo } from "../../core/providers.ts";
import { remoteRequest, type Preview, type RemoteOutcome } from "../../core/publication.ts";
import { CodedError, failureFor, type Copy } from "../../core/workspace.ts";
import { newDraftTitle } from "../../core/pulls/draft-title.ts";
import { createLimitation, reviewerProblem } from "../../core/pulls/capabilities.ts";
import { provider } from "./provider.ts";
import type { RepositorySection } from "../../core/repository-features.ts";
import { repositoryFeatures } from "./repository-features.ts";
import { client, originOf } from "./provider-http.ts";
import { credentialVault } from "./credential-vault.ts";
import { providerCredentials, type CredentialState } from "./provider-credentials.ts";
import { hostContract } from "./host-contract.ts";
import { prepareCiFile, publishCiFile } from "./ci-file.ts";

const catalogKey = (id: string, page: number) => "catalog/" + id + "/" + page;
const remoteLog = "remote-operation/";
const ttl = 5 * 60_000;
type Target = {accountId:string; repoId:string};
const pause = (ms:number) => new Promise<void>(resolve => setTimeout(resolve,ms));
/**
 * A pull request that has only just been created may not show its head yet (GitLab): it is read again, up to three more
 * times, 500 ms apart, while that is empty. A head that differs is not waited for; the review request then refuses it.
 */
async function headShown(api:Pick<Provider,"pull">, repo:Repo, number:number) {
  for (let attempt = 0; attempt <= 3; attempt++) {
    const current = await api.pull(repo,number).catch(() => null);
    if (current?.head.sha) return;
    if (attempt < 3) await pause(500);
  }
}
/** Reviewer names as asked, each once (user names do not differ by case). */
const reviewerNames = (names: string[] | undefined) => (names ?? []).filter((name,index,all) => all.findIndex(other => other.toLowerCase() === name.toLowerCase()) === index);

export function remoteService(bb: BbPluginApi, loadCopy: (id:string) => Promise<Copy | undefined>,
  saveCopy: (hostId:string,root:string,identity:string, metadata?: Pick<Copy,"repository"|"repositoryName">) => Promise<Copy>,
  originMatches: (copy:Copy, clone:string) => Promise<boolean>) {
  const settings = bb.settings.define({
    accounts: {type:"string",label:"Provider account declarations (JSON)",default:"[]"},
    tokens: {type:"string",label:"Provider API tokens by account ID (JSON)",secret:true},
  });
  const kv = bb.storage.kv;
  const vault = credentialVault(bb.sdk.plugins);
  const credentials = providerCredentials(vault,{
    get: id => kv.get<CredentialState>("provider-credential/" + id),
    set: (id,state) => kv.set("provider-credential/" + id,state),
  });
  const host = bb.hosts.experimental_client({contract:hostContract});
  const active = new Set<string>();
  const previews = new Map<string, {value:Preview; snapshot?:{branch:string;head:string}; tag?:string; generation:number; actor:string; base?:string | null}>();
  let generation = 0;
  let connectionWrites = Promise.resolve();
  settings.onChange(() => { generation++; previews.clear(); });
  // A kept account check stands for the token it was made with. Nothing derived from the token is kept beside it, so
  // a token changed in these settings forgets the check of that account; one changed in Vault outside the plugin
  // keeps the old check, which shows when it was made.
  const checkKey = (id: string) => "account-check/" + id;
  settings.onChange((next, prev) => {
    const before = tokenMap.safeParse(safeJson(prev.tokens)), after = tokenMap.safeParse(safeJson(next.tokens));
    const old = before.success ? before.data : {}, now = after.success ? after.data : {};
    for (const id of new Set([...Object.keys(old), ...Object.keys(now)])) if (old[id] !== now[id]) void kv.delete(checkKey(id)).catch(() => {});
  });
  bb.onDispose(() => previews.clear());

  function accounts(value: string) {
    const rows = z.array(account).max(50).parse(JSON.parse(value));
    if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error("INVALID_INPUT");
    for (const row of rows) originOf(row);
    return rows;
  }
  const tokenMap = z.record(z.string(),z.string());
  function safeJson(raw: string | undefined) { try { return JSON.parse(raw ?? "{}"); } catch { return {}; } }
  function backupToken(raw:string|undefined,id:string) {
    try {
      const backup = tokenMap.parse(JSON.parse(raw ?? "{}"));
      return Object.hasOwn(backup,id) ? backup[id] : undefined;
    } catch { return undefined; }
  }

  bb.background.service("provider-credential-migration", {
    async start(signal) {
      const stop = new Promise<void>(resolve => signal.addEventListener("abort",() => resolve(),{once:true}));
      try {
        if (await vault.enabled(signal)) {
          const current = await settings.get();
          for (const selected of accounts(current.accounts)) {
            if (signal.aborted) break;
            // A failed account remains intact and its next use reports the specific error.
            await credentials.resolve(selected,() => backupToken(current.tokens,selected.id),signal).catch(() => {});
          }
        }
      } catch { /* The next provider request will retry Vault discovery. */ }
      if (!signal.aborted) await stop;
    },
  });

  async function context(id: string) {
    const current = await settings.get();
    const selected = accounts(current.accounts).find(row => row.id === id);
    if (!selected) throw new Error("ACCOUNT_UNCONFIGURED");
    const token = await credentials.resolve(selected,() => backupToken(current.tokens,id));
    return {selected, api:provider(selected,token), token};
  }

  async function repository(target:Target) {
    const {selected,api,token} = await context(target.accountId);
    const entry = await kv.get<{account:string;item:Preview["repo"]}>("repository/" + selected.id + "/" + encodeURIComponent(target.repoId));
    if (!entry || entry.account !== JSON.stringify(selected)) throw new Error("NOT_FOUND");
    return {selected, api, token, repo:entry.item};
  }

  async function run<T>(action: () => Promise<T>, fallback = "PROVIDER_UNAVAILABLE") {
    try { return {ok:true as const,value:await action()}; }
    catch (error) { return failureFor(error,fallback); }
  }

  // SSH and HTTPS remotes of one repository match; HTTPS exchange still requires the exact origin on the host.
  async function assertOrigin(repo:Preview["repo"], copy:Copy) {
    if (!await originMatches(copy,repo.clone)) throw new Error("REMOTE_MISMATCH");
  }

  async function saveConnection(input:ConnectionInput) {
    const {account:selected} = await checkConnection(input,randomUUID());
    const write = connectionWrites.then(async () => {
      const current = await settings.get();
      const existing = accounts(current.accounts);
      const tokens = tokenMap.parse(JSON.parse(current.tokens ?? "{}"));
      if (existing.length >= 50) throw new Error("REPO_LIMIT");
      const sameIdentity = existing.some(row => row.kind === selected.kind && originOf(row) === originOf(selected) &&
        row.organization.toLowerCase() === selected.organization.toLowerCase() &&
        row.username.toLowerCase() === selected.username.toLowerCase());
      if (sameIdentity) throw new Error("ACCOUNT_EXISTS");
      if (await credentials.resolve(selected,() => input.token) !== input.token) throw new Error("CREDENTIAL_BINDING_CHANGED");
      await kv.delete(checkKey(selected.id));
      await settings.experimental_set({
        accounts:JSON.stringify([...existing,selected]),tokens:JSON.stringify({...tokens,[selected.id]:input.token}),
      });
      return selected;
    });
    connectionWrites = write.then(() => {}, () => {});
    return write;
  }

  return {
    /** Account, token and provider repository of a linked target, with the copy's origin checked. */
    linked: async (target:Target, copy:Copy) => {
      const found = await repository(target);
      await assertOrigin(found.repo,copy);
      return {account:found.selected, token:found.token, repo:found.repo};
    },
    accountList: async () => accounts((await settings.get()).accounts),
    credential: async (id:string) => {
      const {selected,token} = await context(id);
      return {account:selected,token};
    },
    /** Finds one provider repository by path and remembers it like a catalog entry. */
    lookup: async (accountId:string, path:string) => {
      const {selected,api} = await context(accountId);
      const item = await api.repository(path);
      await kv.set("repository/" + accountId + "/" + encodeURIComponent(item.id),{account:JSON.stringify(selected),item});
      return {target:{accountId,repoId:item.id},clone:item.clone};
    },
    checkConnection: (input:ConnectionInput) => run(async () => {
      const {username,repositories,hasMore} = await checkConnection(input,"connection-check");
      return {username,repositories,hasMore};
    }),
    saveConnection: (input:ConnectionInput) => run(() => saveConnection(input)),
    /** The last check of an account, or a new one with its stored token; kept for the account as it is configured now. */
    accountCheck: ({accountId,refresh}:{accountId:string;refresh:boolean}) => run(async () => {
      const current = accounts((await settings.get()).accounts).find(row => row.id === accountId);
      if (!current) throw new Error("ACCOUNT_UNCONFIGURED");
      const key = checkKey(accountId);
      // The check belongs to the account as declared; a change of its token forgets it (see onChange above).
      const stamp = JSON.stringify(current);
      if (!refresh) {
        const saved = await kv.get<{stamp:string;value:AccountCheck}>(key);
        return saved?.stamp === stamp ? saved.value : null;
      }
      let found: Awaited<ReturnType<typeof context>>;
      try { found = await context(accountId); }
      catch (error) { return {ok:false as const,code:failureFor(error,"ACCOUNT_UNCONFIGURED").code}; }
      const {selected,token} = found;
      const value = await accountCheck(selected,token);
      // A server that did not answer says nothing of the account: only what the server said is kept.
      if (value.ok || value.code === "PROVIDER_DENIED") await kv.set(key,{stamp,value});
      return value;
    }),
    matches: async (target:Target,copy:Copy) => assertOrigin((await repository(target)).repo,copy),
    features: (target:Target,copy:Copy,section:RepositorySection) => run(async () => {
      const {repo, selected, token} = await repository(target);
      await assertOrigin(repo,copy);
      return {repo,features:await repositoryFeatures(selected,repo,section,client(selected,token,fetch))};
    }),
    accounts: async () => {
      const result = await run(async () => accounts((await settings.get()).accounts),"INVALID_INPUT");
      return result.ok ? {ok:true as const,items:result.value} : result;
    },
    repositories: ({accountId,page,refresh}:{accountId:string; page:number; refresh:boolean}) => run(async () => {
      const {selected,api} = await context(accountId);
      const stamp = JSON.stringify(selected);
      const key = catalogKey(accountId,page);
      if (!refresh) {
        const saved = await kv.get<{stamp:string;value:CatalogPage}>(key);
        if (saved?.stamp === stamp) return saved.value;
      }
      const value = await api.repositories(page);
      for (const item of value.items) await kv.set("repository/" + accountId + "/" + encodeURIComponent(item.id),{account:stamp,item});
      await kv.set(key,{stamp,value});
      return value;
    }),
    pulls: async ({accountId,repoId,page}:Target & {page:number}) => {
      const result = await run(async () => {
        const {api,repo} = await repository({accountId,repoId});
        return api.pulls(repo,page);
      });
      return result.ok ? {ok:true as const,...result.value} : result;
    },
    pull: ({number,...target}:Target & {number:number}) => run(async () => {
      const {api,repo} = await repository(target);
      return api.details(repo,number);
    }),
    prepare: (input:z.infer<typeof remoteRequest>, actor="human") => run(async () => {
      const startGeneration = generation;
      const {selected,api,repo} = await repository(input);
      const {action} = input;
      const lines = [selected.kind + " · " + selected.origin + " · " + selected.label + " (" + selected.username + ")",repo.path + " · " + repo.clone];
      let base: string | null | undefined;
      let snapshot: {branch:string;head:string} | undefined;
      let tag: string | undefined;
      // The machine by its name, as the owner knows it; the id only if BB no longer lists it.
      const machine = async (hostId:string) => (await Promise.resolve().then(() => bb.sdk.hosts.list()).catch(() => [])).find(row => row.id === hostId)?.name ?? hostId;
      if (action.kind === "clone") lines.push(await machine(action.hostId) + " · " + action.destination);
      else if (action.kind === "fetch" || action.kind === "push") {
        const copy = await loadCopy(action.copyId);
        if (!copy) throw new Error("NOT_FOUND");
        const result = await host.call("git",{root:copy.root,identity:copy.identity,action:{kind:"status"}},{hostId:copy.hostId}).catch(() => { throw new Error("HOST_UNAVAILABLE"); });
        if (!result.ok) throw new Error(result.code);
        lines.push(await machine(copy.hostId) + " · " + copy.root + " · " + (result.value.branch ?? "Detached HEAD"));
        if (action.kind === "push") {
          if (repo.canPush === false) throw new Error("PROVIDER_DENIED");
          if (!result.value.branch || !result.value.head) throw new Error("STALE_HEAD");
          snapshot = {branch:result.value.branch,head:result.value.head};
          lines.push(snapshot.head + " → refs/heads/" + snapshot.branch);
          // A forced push says what it replaces: the confirmation is the owner's last look.
          if (action.lease) lines.push("Force with lease: replaces refs/heads/" + snapshot.branch + " on the server only while it is still at " + action.lease + ".");
        }
      } else if (action.kind === "pushTag") {
        const copy = await loadCopy(action.copyId);
        if (!copy) throw new Error("NOT_FOUND");
        if (repo.canPush === false) throw new Error("PROVIDER_DENIED");
        const result = await host.call("git",{root:copy.root,identity:copy.identity,action:{kind:"tagPreview",name:action.name}},{hostId:copy.hostId}).catch(() => { throw new Error("HOST_UNAVAILABLE"); });
        if (!result.ok) throw new Error(result.code);
        // The tag is pushed as this very object; a tag that is gone or has moved since is refused at the push.
        const shown = result.value.tagPreview;
        if (!shown?.object) throw new Error("NOT_FOUND");
        tag = shown.object;
        lines.push(await machine(copy.hostId) + " · " + copy.root,"refs/tags/" + action.name + " @ " + tag + " → origin","Not forced: a tag the server has under this name stays as it is.");
      } else if (action.kind === "ciFile") {
        const copy = await loadCopy(action.copyId);
        if (!copy) throw new Error("NOT_FOUND");
        await assertOrigin(repo,copy);
        const checked = await prepareCiFile(api,repo,action);
        base = checked.base;
        lines.push(...checked.lines);
      } else {
        const command = action.action;
        if (command.kind === "create") {
          const reviewers = reviewerNames(command.reviewers);
          const draftLimit = command.draft ? createLimitation(selected.kind,"draft") : null;
          const reviewerLimit = reviewers.length ? createLimitation(selected.kind,"reviewers") : null;
          if (draftLimit || reviewerLimit) throw new CodedError("PROVIDER_UNSUPPORTED",(draftLimit ?? reviewerLimit)!);
          if (reviewerProblem(selected.kind,reviewers)) throw new CodedError("INVALID_INPUT","Azure DevOps requests a reviewer by identifier (a GUID), not by user name.");
          if (await api.branch(repo,command.head) !== command.expected) throw new Error("STALE_HEAD");
          base = await api.branch(repo,command.base);
          // The title as it goes out: a draft on Gitea or GitLab is marked in it.
          const sent = command.draft && (selected.kind === "gitea" || selected.kind === "gitlab") ? newDraftTitle(selected.kind,command.title) : command.title;
          lines.push(repo.path + ":" + command.head + " @ " + command.expected,repo.path + ":" + command.base + " @ " + base,sent);
          if (command.draft) lines.push("Draft · yes");
          if (reviewers.length) lines.push("Reviewers · " + reviewers.join(", "));
        } else {
          const candidate = await api.pull(repo,command.number);
          if (candidate.head.sha !== command.expected) throw new Error("STALE_HEAD");
          base = candidate.base.sha;
          lines.push("#" + candidate.number + " · " + candidate.title,
            candidate.head.repo + ":" + candidate.head.branch + " @ " + candidate.head.sha,
            candidate.base.repo + ":" + candidate.base.branch + " @ " + candidate.base.sha);
          if (command.kind === "review") lines.push("Reviewer · " + command.reviewer);
        }
      }
      if (generation !== startGeneration) throw new Error("PREVIEW_EXPIRED");
      for (const [id,record] of previews) if (Date.parse(record.value.expires) < Date.now()) previews.delete(id);
      if (previews.size >= 64) throw new Error("REPO_LIMIT");
      const value:Preview = {id:randomUUID(),account:selected,repo,action,lines,expires:new Date(Date.now()+ttl).toISOString()};
      previews.set(value.id,{value,snapshot,tag,generation,actor,base});
      return value;
    }),
    publish: (id:string, actor="human") => run(async () => {
      const record = previews.get(id);
      if (record?.actor !== actor) throw new Error("PREVIEW_EXPIRED");
      previews.delete(id);
      if (!record || record.generation !== generation || Date.parse(record.value.expires) < Date.now()) throw new Error("PREVIEW_EXPIRED");
      const {value} = record;
      const target = {accountId:value.account.id,repoId:value.repo.id};
      const latest = await repository(target);
      if (record.generation !== generation || JSON.stringify(latest.selected) !== JSON.stringify(value.account)
        || JSON.stringify(latest.repo) !== JSON.stringify(value.repo)) throw new Error("PREVIEW_EXPIRED");
      const {action,repo} = value;
      if (action.kind === "pull") {
        const command = action.action;
        const base = command.kind === "create" ? await latest.api.branch(repo,command.base) : (await latest.api.pull(repo,command.number)).base.sha;
        if (base !== record.base) throw new Error("STALE_HEAD");
      }
      if (record.generation !== generation) throw new Error("PREVIEW_EXPIRED");
      const pending:RemoteOutcome = {id,kind:action.kind,target,status:"pending",actor,at:new Date().toISOString(),summary:value.lines};
      active.add(id);
      try {
        await kv.set(remoteLog+id,pending);
        let outcome:RemoteOutcome;
        try {
          if (action.kind === "pull") {
            const result = await latest.api.mutate(repo,action.action);
            outcome = {...pending,status:result.outcome,pullNumber:result.number,...(result.note ? {summary:[...pending.summary,result.note]} : {})};
            const command = action.action;
            if (command.kind === "create" && result.outcome === "completed" && reviewerNames(command.reviewers).length) {
              // The pull request exists from here on: a reviewer that cannot be requested is reported, it never undoes it.
              const reviewers:{added:string[];failed:{name:string;code:string}[]} = {added:[],failed:[]};
              await headShown(latest.api,repo,result.number);
              for (const name of reviewerNames(command.reviewers)) {
                try { await latest.api.mutate(repo,{kind:"review",number:result.number,expected:command.expected,reviewer:name}); reviewers.added.push(name); }
                catch (error) { reviewers.failed.push({name,code:failureFor(error,"PROVIDER_UNAVAILABLE").code}); }
              }
              outcome = {...outcome,reviewers,summary:[...pending.summary,...reviewers.failed.map(row => "Reviewer not added · " + row.name + " · " + row.code)],
                ...(reviewers.failed.length ? {code:"OUTCOME_PARTIAL"} : {})};
            }
          } else if (action.kind === "ciFile") {
            const result = await publishCiFile(latest.api,repo,action,record.base!);
            // RPC answers carry no undefined values: absent fields are left out.
            outcome = {...pending,status:result.status,summary:[...pending.summary,...result.notes],
              ...(result.pullNumber !== undefined ? {pullNumber:result.pullNumber} : {}),...(result.code !== undefined ? {code:result.code} : {})};
          } else if (action.kind === "clone") {
            const result = await host.call("cloneHttps",{clone:repo.clone, username:latest.selected.username, accountHost:accountHostOf(latest.selected.origin) ?? "",destination:action.destination},{hostId:action.hostId});
            if (!result.ok) throw new Error(result.code);
            const copy = await saveCopy(action.hostId,result.root,result.identity,result);
            outcome = {...pending,status:"completed",copyId:copy.id};
          } else {
            const copy = await loadCopy(action.copyId);
            if (!copy) throw new Error("NOT_FOUND");
            const exchange = action.kind === "fetch" ? {kind:"fetch" as const} : action.kind === "pushTag" ? {kind:"pushTag" as const,name:action.name,expected:record.tag!} : {
              kind:"push" as const, expected:record.snapshot!.head, branch:record.snapshot!.branch,
              ...(action.kind === "push" && action.lease ? {lease:action.lease} : {}),
            };
            const result = await host.call("exchangeHttps",{root:copy.root,identity:copy.identity,clone:repo.clone,username:latest.selected.username,accountHost:accountHostOf(latest.selected.origin) ?? "",action:exchange},{hostId:copy.hostId});
            if (!result.ok) throw new Error(result.code);
            // A tag the server already had as it is: nothing was sent, and the record says so.
            const there = action.kind === "pushTag" && result.value.text === "TAG_PRESENT";
            outcome = {...pending,status:"completed",copyId:copy.id,...(there ? {summary:[...pending.summary,"Already on the server, nothing sent."]} : {})};
          }
        } catch (error) {
          const known = failureFor(error,"OUTCOME_UNKNOWN");
          const uncertain = ["OUTCOME_UNKNOWN","GIT_RESULT_UNKNOWN","GIT_PROCESS_UNAVAILABLE"].includes(known.code);
          outcome = {...pending,status:uncertain ? "unknown" : "failed",code:known.code};
        }
        await kv.set(remoteLog+id,outcome);
        bb.realtime.publish("git-workspace-changed",{copyId:outcome.copyId ?? null});
        return outcome;
      } finally { active.delete(id); }
    }),
    activity: async (actor?:string) => {
      const keys = await kv.list(remoteLog);
      return (await Promise.all(keys.map(key => kv.get<RemoteOutcome>(key))))
        .filter((entry): entry is RemoteOutcome => entry !== undefined && (!actor || entry.actor === actor)).sort((left,right) => right.at.localeCompare(left.at)).slice(0,30)
        .map(entry => entry.status === "pending" && !active.has(entry.id) ? {...entry,status:"unknown" as const} : entry);
    },
  };
}
