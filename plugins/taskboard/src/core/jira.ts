// Jira REST client for both Cloud and Server/Data Center. Runs over fetch
// (allowed in the core), so a Tauri webview can use the same module. Secrets
// never reach this module: the caller passes a prebuilt Authorization header.
//
// Redirect safety: every request uses redirect: "error", so fetch never
// follows a redirect and can therefore never forward the Authorization header
// to a different origin. Errors are sanitized to fixed strings; no response
// body, URL path or header value is ever embedded in an error.
//
// Imported values are bounded before they are returned, so a hostile or
// misconfigured Jira response can never fail the RPC output schemas.
import { DomainError } from "./errors.ts";
import {
  boundedText,
  ESTIMATE_SECONDS_MAX,
  type JiraFields,
  DESCRIPTION_MAX,
  ID_MAX,
  ISSUE_KEY_MAX,
  JIRA_PAGE_MAX,
  LABELS_MAX,
  LABEL_MAX,
  NAME_MAX,
  TITLE_MAX,
  URL_MAX,
} from "./model.ts";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Base64 of UTF-8 bytes, host-free (no node:btoa dependency). */
export function base64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += B64[b0 >> 2];
    out += B64[((b0 & 3) << 4) | (b1 === undefined ? 0 : b1 >> 4)];
    out += b1 === undefined ? "=" : B64[((b1 & 15) << 2) | (b2 === undefined ? 0 : b2 >> 6)];
    out += b2 === undefined ? "=" : B64[b2 & 63];
  }
  return out;
}

export function basicAuth(user: string, password: string): string {
  return "Basic " + base64(new TextEncoder().encode(user + ":" + password));
}

export interface JiraAuth {
  edition: "cloud" | "server";
  baseUrl: string;
  authHeader: string;
}

export interface JiraIssueSummary {
  key: string;
  summary: string;
  statusName: string;
  statusId: string;
  issueType: string;
  labels: string[];
  assignee: string | null;
  /** null when the generated browse link would exceed the schema limit. */
  url: string | null;
  description: string;
  jiraFields: JiraFields;
}

export interface JiraIssueRef {
  key: string;
  summary: string;
  statusName: string;
}

export interface JiraIssueLink extends JiraIssueRef {
  /** The phrase from this issue's point of view, e.g. "blocks" or "is blocked by". */
  relation: string;
}

export interface JiraIssueComment {
  id: string;
  author: string;
  createdAt: string;
  body: string;
}

/** Attachment metadata only: file content is never downloaded. */
export interface JiraIssueAttachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  createdAt: string;
  author: string;
}

export interface JiraIssueDetails {
  key: string;
  summary: string;
  parent: JiraIssueRef | null;
  subtasks: JiraIssueRef[];
  links: JiraIssueLink[];
  attachments: JiraIssueAttachment[];
  /** Newest first, at most COMMENTS_READ_MAX. */
  comments: JiraIssueComment[];
  commentsTotal: number;
}

export const COMMENTS_READ_MAX = 20;
export const COMMENT_BODY_MAX = 4000;
const RELATED_MAX = 50;
const ATTACHMENTS_MAX = 50;

export interface JiraTransitionView {
  id: string;
  name: string;
  toName: string;
  toId?: string;
  resolution?: { required: boolean; allowedValues: { id: string; name: string }[] };
}

function resolutionField(fields: unknown): JiraTransitionView["resolution"] {
  const field = (fields as { resolution?: { required?: unknown; allowedValues?: unknown } } | null)?.resolution;
  if (!field) return undefined;
  const allowedValues: { id: string; name: string }[] = [];
  for (const option of Array.isArray(field.allowedValues) ? field.allowedValues : []) {
    const id = textOf(option?.id);
    const name = textOf(option?.name);
    if (id.trim() && id.length <= ID_MAX && name.trim() && name.length <= NAME_MAX) allowedValues.push({ id, name });
  }
  return { required: field.required === true, allowedValues };
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

function apiPath(auth: JiraAuth, suffix: string): string {
  const version = auth.edition === "cloud" ? "3" : "2";
  return auth.baseUrl + "/rest/api/" + version + suffix;
}

export async function requestJson(auth: JiraAuth, suffix: string, init: RequestInit, fetchFn: FetchLike, api: "platform" | "agile" = "platform"): Promise<unknown> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: auth.authHeader,
    ...((init.headers as Record<string, string> | undefined) ?? {}),
  };
  let response: Response;
  try {
    response = await fetchFn(api === "agile" ? auth.baseUrl + "/rest/agile/1.0" + suffix : apiPath(auth, suffix), {
      method: init.method ?? "GET",
      headers,
      body: init.body,
      redirect: "error",
      signal: init.signal,
    });
  } catch {
    throw new DomainError("network", "Could not reach the Jira server");
  }
  if (response.status === 401 || response.status === 403) {
    throw new DomainError("auth", "Authentication failed");
  }
  if (response.status === 404) {
    throw new DomainError("not_found", "Not found on the Jira server");
  }
  if (response.status === 400 || response.status === 422) {
    throw new DomainError("invalid", "Jira rejected the request (HTTP " + response.status + ")");
  }
  if (!response.ok) {
    throw new DomainError("http", "Request failed (HTTP " + response.status + ")");
  }
  if (response.status === 204) {
    return undefined;
  }
  const text = await readBoundedText(response);
  try {
    return JSON.parse(text);
  } catch {
    throw new DomainError("http", "The Jira server returned an unexpected response");
  }
}

/** Largest Jira response body read into memory. */
export const JIRA_RESPONSE_MAX_BYTES = 8 * 1024 * 1024;
const TOO_LARGE = "The Jira server returned too much data";

async function readBoundedText(response: Response): Promise<string> {
  const announced = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(announced) && announced > JIRA_RESPONSE_MAX_BYTES) throw new DomainError("too_large", TOO_LARGE);
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > JIRA_RESPONSE_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new DomainError("too_large", TOO_LARGE);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError("http", "The Jira server returned an unexpected response");
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Jira timestamps: YYYY-MM-DDTHH:mm:ss.sss+0000 (millisecond, UTC). */
function jiraTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number, width: number) => String(value).padStart(width, "0");
  return (
    date.getUTCFullYear() + "-" + pad(date.getUTCMonth() + 1, 2) + "-" + pad(date.getUTCDate(), 2) +
    "T" + pad(date.getUTCHours(), 2) + ":" + pad(date.getUTCMinutes(), 2) + ":" + pad(date.getUTCSeconds(), 2) +
    "." + pad(date.getUTCMilliseconds(), 3) + "+0000"
  );
}

/** Cloud v3 worklog comments are ADF documents. */
function adfComment(text: string): unknown {
  return { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}

/** A non-empty, bounded string, or the fallback when it is empty. */
function bounded(value: unknown, max: number, fallback: string): string {
  const boundedValue = boundedText(textOf(value).trim(), max);
  return boundedValue === "" ? fallback : boundedValue;
}

/** ADF (Cloud) and plain-text (Server) descriptions to bounded plain text. */
function descriptionText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return boundedText(value.replace(/\u0000/g, ""), DESCRIPTION_MAX);
  if (typeof value === "object") return boundedText(adfToPlainText(value), DESCRIPTION_MAX);
  return "";
}

/** Jira fields shown next to a task, requested with every issue search. */
export const EXTRA_ISSUE_FIELDS = ["priority", "duedate", "parent", "subtasks", "issuelinks", "timetracking", "fixVersions"];

/** The same without the two lists whose entries are whole issues: used when a page is too large. */
export const LEAN_ISSUE_FIELDS = EXTRA_ISSUE_FIELDS.filter((field) => field !== "subtasks" && field !== "issuelinks");

/** Page sizes tried in turn when a response exceeds the size limit. */
export const PAGE_SIZE_STEPS = [JIRA_PAGE_MAX, 25, 10];

const ADF_DEPTH_MAX = 40;

/** Plain text of an ADF tree. Nodes deeper than ADF_DEPTH_MAX are dropped and
 * collection stops once the text exceeds the description bound. */
function adfToPlainText(doc: unknown): string {
  const parts: string[] = [];
  let length = 0;
  const visit = (node: unknown, depth: number): void => {
    if (depth > ADF_DEPTH_MAX || length > DESCRIPTION_MAX) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    const type = typeof obj.type === "string" ? obj.type : "";
    const isBlock =
      type === "paragraph" || type === "heading" || type === "listItem" || type === "bulletList" ||
      type === "orderedList" || type === "codeBlock" || type === "blockquote";
    if (typeof obj.text === "string") { parts.push(obj.text); length += obj.text.length; }
    if (Array.isArray(obj.content)) for (const child of obj.content) visit(child, depth + 1);
    if (isBlock) { parts.push("\n"); length += 1; }
  };
  visit(doc, 0);
  return parts.join("").replace(/\n{3,}/g, "\n\n").trim();
}

function labelList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const label = boundedText(item.trim(), LABEL_MAX);
    if (label === "") continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
    if (out.length >= LABELS_MAX) break;
  }
  return out;
}

/** Never truncates a URL: returns the full link, or null when it is too long. */
function boundedUrl(value: string): string | null {
  return value.length > URL_MAX ? null : value;
}

function issueRef(raw: unknown): JiraIssueRef | null {
  const issue = (raw ?? {}) as Record<string, unknown>;
  const fields = (issue.fields ?? {}) as Record<string, unknown>;
  const key = bounded(issue.key, ISSUE_KEY_MAX, "");
  if (key === "") return null;
  const status = (fields.status ?? {}) as Record<string, unknown>;
  return { key, summary: bounded(fields.summary, TITLE_MAX, ""), statusName: bounded(status.name, NAME_MAX, "") };
}

function personName(value: unknown): string {
  return bounded(((value ?? {}) as Record<string, unknown>).displayName, NAME_MAX, "");
}

function createdMillis(value: string): number {
  const millis = Date.parse(value);
  return Number.isNaN(millis) ? Number.NEGATIVE_INFINITY : millis;
}

function parseComments(commentPages: unknown[]): { comments: JiraIssueComment[]; total: number } {
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const commentData = (commentPages[0] ?? {}) as Record<string, unknown>;
  const comments: JiraIssueComment[] = [];
  const seenComments = new Set<string>();
  for (const item of commentPages.flatMap((page) => list(((page ?? {}) as Record<string, unknown>).comments))) {
    const comment = (item ?? {}) as Record<string, unknown>;
    const id = bounded(comment.id, ID_MAX, "");
    if (id === "" || seenComments.has(id)) continue;
    seenComments.add(id);
    const body = typeof comment.body === "string" ? comment.body.replace(/\u0000/g, "") : adfToPlainText(comment.body);
    comments.push({ id, author: personName(comment.author), createdAt: bounded(comment.created, NAME_MAX, ""), body: boundedText(body, COMMENT_BODY_MAX) });
  }
  comments.sort((a, b) => createdMillis(b.createdAt) - createdMillis(a.createdAt));
  const total = typeof commentData.total === "number" && Number.isSafeInteger(commentData.total) && commentData.total >= comments.length ? commentData.total : comments.length;
  return { comments: comments.slice(0, COMMENTS_READ_MAX), total };
}

function parseDetails(raw: unknown, commentPages: unknown[]): JiraIssueDetails {
  const issue = (raw ?? {}) as Record<string, unknown>;
  const fields = (issue.fields ?? {}) as Record<string, unknown>;
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const subtasks: JiraIssueRef[] = [];
  for (const item of list(fields.subtasks)) {
    const ref = issueRef(item);
    if (ref !== null && subtasks.length < RELATED_MAX) subtasks.push(ref);
  }
  const links: JiraIssueLink[] = [];
  for (const item of list(fields.issuelinks)) {
    const link = (item ?? {}) as Record<string, unknown>;
    const type = (link.type ?? {}) as Record<string, unknown>;
    const outward = link.outwardIssue !== undefined && link.outwardIssue !== null;
    const ref = issueRef(outward ? link.outwardIssue : link.inwardIssue);
    if (ref === null || links.length >= RELATED_MAX) continue;
    const phrase = bounded(outward ? type.outward : type.inward, NAME_MAX, bounded(type.name, NAME_MAX, "related to"));
    links.push({ relation: phrase, ...ref });
  }
  const attachments: JiraIssueAttachment[] = [];
  for (const item of list(fields.attachment)) {
    const attachment = (item ?? {}) as Record<string, unknown>;
    const id = bounded(attachment.id, ID_MAX, "");
    if (id === "" || attachments.length >= ATTACHMENTS_MAX) continue;
    attachments.push({
      id,
      filename: bounded(attachment.filename, NAME_MAX, "file"),
      mimeType: bounded(attachment.mimeType, NAME_MAX, ""),
      size: typeof attachment.size === "number" && Number.isFinite(attachment.size) && attachment.size >= 0 ? attachment.size : 0,
      createdAt: bounded(attachment.created, NAME_MAX, ""),
      author: personName(attachment.author),
    });
  }
  const commentList = parseComments(commentPages);
  return {
    key: bounded(issue.key, ISSUE_KEY_MAX, ""),
    summary: bounded(fields.summary, TITLE_MAX, ""),
    parent: fields.parent === undefined || fields.parent === null ? null : issueRef(fields.parent),
    subtasks,
    links,
    attachments,
    comments: commentList.comments,
    commentsTotal: commentList.total,
  };
}

function wholeSeconds(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= ESTIMATE_SECONDS_MAX ? value : null;
}

/** null when Jira did not send the list (it was not requested or was dropped for size). */
function countOf(value: unknown): number | null {
  return Array.isArray(value) ? Math.min(value.length, 100_000) : null;
}

function parseJiraFields(fields: Record<string, unknown>): JiraFields {
  const priority = bounded(((fields.priority ?? {}) as Record<string, unknown>).name, NAME_MAX, "");
  const due = typeof fields.duedate === "string" && /^\d{4}-\d{2}-\d{2}/.test(fields.duedate) ? fields.duedate.slice(0, 10) : null;
  const parentRef = fields.parent === undefined || fields.parent === null ? null : issueRef(fields.parent);
  const tracking = (fields.timetracking ?? {}) as Record<string, unknown>;
  const versions: string[] = [];
  if (Array.isArray(fields.fixVersions)) {
    for (const item of fields.fixVersions) {
      const name = bounded(((item ?? {}) as Record<string, unknown>).name, NAME_MAX, "");
      if (name !== "" && versions.length < 10) versions.push(name);
    }
  }
  return {
    priority: priority === "" ? null : priority,
    dueDate: due,
    parent: parentRef === null ? null : { key: parentRef.key, summary: parentRef.summary },
    subtaskCount: countOf(fields.subtasks),
    linkCount: countOf(fields.issuelinks),
    estimateSeconds: wholeSeconds(tracking.originalEstimateSeconds),
    remainingSeconds: wholeSeconds(tracking.remainingEstimateSeconds),
    fixVersions: versions,
  };
}

export function toSummary(raw: unknown, baseUrl: string): JiraIssueSummary | null {
  const issue = (raw ?? {}) as Record<string, unknown>;
  const fields = (issue.fields ?? {}) as Record<string, unknown>;
  const status = (fields.status ?? {}) as Record<string, unknown>;
  const issueType = (fields.issuetype ?? {}) as Record<string, unknown>;
  const assignee = (fields.assignee ?? null) as Record<string, unknown> | null;
  const key = bounded(issue.key, ISSUE_KEY_MAX, "").trim();
  const summary = bounded(fields.summary, TITLE_MAX, "").trim();
  // A remote entry with no key or no summary is malformed: skip it, never persist.
  if (key === "" || summary === "") return null;
  const statusName = bounded(status.name, NAME_MAX, "No status");
  const assigneeName = assignee === null ? "" : bounded(assignee.displayName, NAME_MAX, "").trim();
  return {
    key,
    summary,
    statusName,
    statusId: bounded(status.id, ID_MAX, ""),
    issueType: bounded(issueType.name, NAME_MAX, "Task"),
    labels: labelList(fields.labels),
    assignee: assigneeName === "" ? null : assigneeName,
    url: boundedUrl(baseUrl + "/browse/" + key),
    description: descriptionText(fields.description),
    jiraFields: parseJiraFields(fields),
  };
}

interface SearchPage {
  issues: unknown[];
  total: number | null;
  nextPageToken: string | null;
}

async function searchPage(
  auth: JiraAuth,
  jql: string,
  maxResults: number,
  pageToken: string | null,
  startAt: number,
  fetchFn: FetchLike,
  lean = false,
): Promise<SearchPage> {
  const fields = ["summary", "status", "issuetype", "labels", "assignee", "description", ...(lean ? LEAN_ISSUE_FIELDS : EXTRA_ISSUE_FIELDS)];
  const body =
    auth.edition === "cloud"
      ? { jql, maxResults, nextPageToken: pageToken ?? undefined, fields }
      : { jql, maxResults, startAt, fields };
  const suffix = auth.edition === "cloud" ? "/search/jql" : "/search";
  const raw = await requestJson(
    auth,
    suffix,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    fetchFn,
  );
  const data = (raw ?? {}) as Record<string, unknown>;
  const issues = Array.isArray(data.issues) ? data.issues : [];
  // Cloud v3 has no overall total (only nextPageToken); Server v2 returns total.
  const total = auth.edition === "cloud" ? null : typeof data.total === "number" ? data.total : null;
  return {
    issues,
    total,
    nextPageToken: typeof data.nextPageToken === "string" ? data.nextPageToken : null,
  };
}

export interface JiraIssuePage {
  issues: JiraIssueSummary[];
  /** Overall match count when the server reports it (Server); null for Cloud. */
  total: number | null;
  /** True when the maxResults cap cut off more matches. */
  truncated: boolean;
}

export interface JiraWorklogInput {
  issueKey: string;
  timeSpentSeconds: number;
  comment: string;
  startedAtIso: string;
}

export interface JiraClient {
  readonly edition: "cloud" | "server";
  /** The authenticated user, to test a connection. */
  myself(): Promise<string>;
  /** All issues matching the JQL, up to maxResults when explicitly supplied; otherwise all pages. */
  listIssues(jql: string, options?: { maxResults?: number }): Promise<JiraIssuePage>;
  getTransitions(issueKey: string, withFields?: boolean): Promise<JiraTransitionView[]>;
  transition(issueKey: string, transitionId: string, resolutionId?: string): Promise<void>;
  /** Read-only: parent, subtasks, links, attachment metadata and the newest comments. */
  getIssueDetails(issueKey: string): Promise<JiraIssueDetails>;
  /** Live comments, newest first (at most COMMENTS_READ_MAX) and the server's total. */
  listComments(issueKey: string): Promise<{ comments: JiraIssueComment[]; total: number }>;
  /** Writes to Jira: only call it for a comment the owner confirmed. */
  addComment(issueKey: string, body: string): Promise<{ id: string }>;
  listWorklogs(issueKey: string): Promise<{ id: string; durationSeconds: number; comment: string }[]>;
  submitWorklog(input: JiraWorklogInput): Promise<{ id: string }>;
}

export function createJiraClient(auth: JiraAuth, fetchFn: FetchLike = fetch): JiraClient {
  /** The newest comment page; an older server may ignore orderBy and return the oldest, so the last page is read too when more exist. */
  async function readCommentPages(issuePath: string): Promise<unknown[]> {
    const first = await requestJson(auth, issuePath + "/comment?maxResults=100&orderBy=-created", {}, fetchFn);
    const pages = [first];
    const firstData = (first ?? {}) as Record<string, unknown>;
    const received = Array.isArray(firstData.comments) ? firstData.comments.length : 0;
    if (typeof firstData.total === "number" && Number.isInteger(firstData.total) && firstData.total > received && received > 0) {
      pages.push(await requestJson(auth, issuePath + "/comment?startAt=" + Math.max(0, firstData.total - received) + "&maxResults=" + received, {}, fetchFn));
    }
    return pages;
  }
  return {
    edition: auth.edition,
    async myself() {
      const raw = await requestJson(auth, "/myself", {}, fetchFn);
      const data = (raw ?? {}) as Record<string, unknown>;
      return bounded(data.displayName, NAME_MAX, bounded(data.name, NAME_MAX, "authenticated"));
    },
    async listIssues(jql, options) {
      const maxResults = Math.max(1, options?.maxResults ?? Number.POSITIVE_INFINITY);
      const sizeLimit = Math.min(JIRA_PAGE_MAX, maxResults);
      let sizeStep = 0;
      let lean = false;
      let pageSize = sizeLimit;
      const out: JiraIssueSummary[] = [];
      let pageToken: string | null = null;
      let startAt = 0;
      let total: number | null = null;
      let truncated = false;
      const seenTokens = new Set<string>();
      for (;;) {
        let page: SearchPage;
        try {
          page = await searchPage(auth, jql, pageSize, pageToken, startAt, fetchFn, lean);
        } catch (error) {
          // A page over the size limit is retried smaller, then without the two
          // list fields; only when even that is too large does the fetch fail.
          if (!(error instanceof DomainError) || error.kind !== "too_large") throw error;
          if (sizeStep < PAGE_SIZE_STEPS.length - 1) {
            sizeStep += 1;
            pageSize = Math.min(sizeLimit, PAGE_SIZE_STEPS[sizeStep]!);
          } else if (!lean) {
            lean = true;
            sizeStep = 0;
            pageSize = sizeLimit;
          } else {
            throw error;
          }
          continue;
        }
        if (total === null) total = page.total;
        for (const issue of page.issues) {
          const summary = toSummary(issue, auth.baseUrl);
          if (summary !== null) out.push(summary);
        }
        const more =
          auth.edition === "cloud"
            ? page.nextPageToken !== null && page.issues.length > 0
            : page.total !== null
              ? page.total > startAt + page.issues.length
              : page.issues.length >= pageSize;
        if (out.length >= maxResults) {
          truncated = more;
          break;
        }
        if (!more) break;
        if (auth.edition === "cloud") {
          if (seenTokens.has(page.nextPageToken!)) throw new DomainError("http", "Jira pagination repeated a page token");
          seenTokens.add(page.nextPageToken!);
          pageToken = page.nextPageToken;
        } else {
          if (page.issues.length === 0) throw new DomainError("http", "Jira pagination made no progress");
          startAt += page.issues.length;
        }
      }
      return { issues: out.slice(0, maxResults), total, truncated };
    },
    async getTransitions(issueKey, withFields) {
      const path = "/issue/" + encodeURIComponent(issueKey) + "/transitions";
      const raw = await requestJson(auth, path + (withFields ? "?expand=transitions.fields" : ""), {}, fetchFn);
      const data = (raw ?? {}) as Record<string, unknown>;
      const transitions = Array.isArray(data.transitions) ? data.transitions : [];
      const out: JiraTransitionView[] = [];
      for (const rawTransition of transitions) {
        const t = (rawTransition ?? {}) as Record<string, unknown>;
        const to = (t.to ?? {}) as Record<string, unknown>;
        const id = bounded(t.id, ID_MAX, "").trim();
        if (id === "") continue;
        const toName = bounded(to.name, NAME_MAX, "").trim();
        const name = bounded(t.name, NAME_MAX, toName === "" ? "Transition" : toName).trim();
        const resolution = withFields ? resolutionField(t.fields) : undefined;
        out.push({ id, name, toName: toName === "" ? name : toName, ...(bounded(to.id, ID_MAX, "") !== "" ? { toId: bounded(to.id, ID_MAX, "") } : {}), ...(resolution ? { resolution } : {}) });
      }
      return out;
    },
    async transition(issueKey, transitionId, resolutionId) {
      await requestJson(
        auth,
        "/issue/" + encodeURIComponent(issueKey) + "/transitions",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ transition: { id: transitionId }, ...(resolutionId ? { fields: { resolution: { id: resolutionId } } } : {}) }),
        },
        fetchFn,
      );
    },
    async listComments(issueKey) {
      return parseComments(await readCommentPages("/issue/" + encodeURIComponent(issueKey)));
    },
    async addComment(issueKey, body) {
      const raw = await requestJson(
        auth,
        "/issue/" + encodeURIComponent(issueKey) + "/comment",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: auth.edition === "cloud" ? adfComment(body) : body }) },
        fetchFn,
      );
      const id = bounded(((raw ?? {}) as Record<string, unknown>).id, ID_MAX, "").trim();
      if (id === "") throw new DomainError("http", "The Jira server did not return a comment id");
      return { id };
    },
    async getIssueDetails(issueKey) {
      const path = "/issue/" + encodeURIComponent(issueKey);
      const raw = await requestJson(auth, path + "?fields=summary,status,parent,subtasks,issuelinks,attachment", {}, fetchFn);
      const pages = await readCommentPages(path);
      return parseDetails(raw, pages);
    },
    async listWorklogs(issueKey) {
      const out: { id: string; durationSeconds: number; comment: string }[] = [];
      let startAt = 0;
      for (;;) {
        const raw = await requestJson(auth, "/issue/" + encodeURIComponent(issueKey) + "/worklog?startAt=" + startAt + "&maxResults=100", {}, fetchFn) as Record<string, unknown>;
        if (!raw || !Array.isArray(raw.worklogs) || typeof raw.total !== "number") throw new DomainError("http", "Unexpected Jira worklog response");
        for (const item of raw.worklogs) {
          if (!item || typeof item.id !== "string" || typeof item.timeSpentSeconds !== "number") throw new DomainError("http", "Invalid Jira worklog record");
          out.push({ id: bounded(item.id, 200, ""), durationSeconds: item.timeSpentSeconds, comment: boundedText(typeof item.comment === "string" ? item.comment : descriptionText(item.comment), 4000) });
        }
        startAt += raw.worklogs.length;
        if (startAt >= raw.total) return out;
        if (raw.worklogs.length === 0) throw new DomainError("http", "Jira worklog pagination made no progress");
      }
    },
    async submitWorklog(input) {
      const body: Record<string, unknown> = { timeSpentSeconds: input.timeSpentSeconds, started: jiraTimestamp(input.startedAtIso) };
      if (input.comment !== "") body.comment = auth.edition === "cloud" ? adfComment(input.comment) : input.comment;
      const raw = await requestJson(
        auth,
        "/issue/" + encodeURIComponent(input.issueKey) + "/worklog",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
        fetchFn,
      );
      const data = (raw ?? {}) as Record<string, unknown>;
      const id = bounded(data.id, ID_MAX, "").trim();
      if (id === "") throw new DomainError("http", "The Jira server did not return a worklog id");
      return { id };
    },
  };
}
