import { describe, expect, it } from "vitest";
import { REVISION_TRANSITIONS, archiveProfile, assignRevision, readPinned, recordPublished, transitionRevision } from "./lifecycle.ts";
import { createProfile } from "./profile.ts";
import { publishRevision, restoreRevision, validateDraft, type AgentProfileRevision } from "./revision.ts";
import { NODE_CATALOG, approvalFor, profileAt, validProfileRaw, validRevisionRaw } from "./fixtures.ts";

const activeProfile = () => {
  const r = createProfile(validProfileRaw());
  if (!r.ok) throw new Error("profile fixture invalid");
  return r.value;
};
const publishedRev = (profileId = "prof-01") => {
  const v = validateDraft({ ...validRevisionRaw(), profile_id: profileId }, NODE_CATALOG);
  if (!v.ok) throw new Error("revision fixture invalid");
  const p = publishRevision(v.value, { profile: profileAt(null, profileId), approval: approvalFor(v.value) });
  if (!p.ok) throw new Error("revision fixture not published");
  return p.value;
};
/** Профиль после записи публикации: `current_published_rev` указывает на `rev`. */
const recorded = (rev: AgentProfileRevision) => {
  const r = recordPublished(activeProfile(), rev);
  if (!r.ok) throw new Error(`not recorded: ${r.error.code}`);
  return r.value;
};
/** Вторая ревизия поверх `base` без расширения прав. */
const secondRev = (base: AgentProfileRevision, id = "rev-02") => {
  const v = validateDraft({ ...validRevisionRaw(), id, rev_no: 2, supersedes_rev: base.id }, NODE_CATALOG);
  if (!v.ok) throw new Error("revision fixture invalid");
  const p = publishRevision(v.value, { profile: profileAt(base.id), previous: base });
  if (!p.ok) throw new Error(`revision fixture not published: ${p.error.code}`);
  return p.value;
};
const codeOf = (r: { ok: boolean; error?: { code: string } }): string | undefined => (r.ok ? undefined : r.error?.code);

describe("organization: жизненный цикл draft → validated → published → archived (R27)", () => {
  it("допустимые переходы: draft→validated, validated→published, published→archived", () => {
    expect(transitionRevision("draft", "validated").ok).toBe(true);
    expect(transitionRevision("validated", "published").ok).toBe(true);
    expect(transitionRevision("published", "archived").ok).toBe(true);
  });

  it("draft→published (мимо проверки) запрещён: transition_denied", () => {
    const r = transitionRevision("draft", "published");
    expect(r.ok ? "" : r.error.code).toBe("transition_denied");
  });

  it("опубликованная ревизия не возвращается в draft; архивная не оживает", () => {
    expect(REVISION_TRANSITIONS.published).toEqual(["archived"]);
    expect(transitionRevision("published", "draft").ok).toBe(false);
    expect(transitionRevision("archived", "published").ok).toBe(false);
  });
});

describe("organization: архивация профиля (R07, A44)", () => {
  it("новое назначение архивного профиля отклоняется: profile_archived", () => {
    const archived = archiveProfile(activeProfile());
    expect(archived.archived).toBe(true);
    const r = assignRevision(archived, publishedRev());
    expect(r.ok ? "" : r.error.code).toBe("profile_archived");
  });

  it("чужая ревизия (prof-99) не назначается профилю prof-01: profile_mismatch", () => {
    const r = assignRevision(activeProfile(), publishedRev("prof-99"));
    expect(r.ok ? "" : r.error.code).toBe("profile_mismatch");
  });

  it("назначение неопубликованной ревизии отклоняется: revision_not_published", () => {
    const v = validateDraft(validRevisionRaw(), NODE_CATALOG);
    if (!v.ok) throw new Error("fixture");
    const r = assignRevision(activeProfile(), v.value);
    expect(r.ok ? "" : r.error.code).toBe("revision_not_published");
  });

  it("назначение опубликованной ревизии активному профилю фиксирует пин ревизии", () => {
    const rev = publishedRev();
    const r = assignRevision(recorded(rev), rev);
    expect(r.ok && r.value).toEqual({ profile_id: "prof-01", profile_revision_id: "rev-01", rev_no: 1, content_hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it("старые попытки и история читаются после архивации профиля", () => {
    const rev = publishedRev();
    const pinned = assignRevision(recorded(rev), rev);
    if (!pinned.ok) throw new Error("assign failed");
    archiveProfile(activeProfile());
    const read = readPinned(pinned.value, [rev]);
    expect(read.ok && read.value.id).toBe("rev-01");
  });

  it("пин, на который нет ревизии в хранилище, → not_found", () => {
    const rev = publishedRev();
    const pinned = assignRevision(recorded(rev), rev);
    if (!pinned.ok) throw new Error("assign failed");
    const r = readPinned(pinned.value, []);
    expect(r.ok ? "" : r.error.code).toBe("not_found");
  });
});

describe("organization: назначается только действующая опубликованная ревизия", () => {
  it("объект state published, собранный вручную, не назначается: revision_not_published", () => {
    const forged = { ...validRevisionRaw(), state: "published" } as unknown as AgentProfileRevision;
    expect(codeOf(assignRevision(profileAt("rev-01"), forged))).toBe("revision_not_published");
    expect(codeOf(recordPublished(activeProfile(), forged))).toBe("revision_not_published");
  });

  it("опубликованная, но не записанная в профиль, → revision_not_current", () => {
    expect(codeOf(assignRevision(activeProfile(), publishedRev()))).toBe("revision_not_current");
  });

  it("после rev-02 прежняя rev-01 не назначается: revision_not_current", () => {
    const rev1 = publishedRev();
    const rev2 = secondRev(rev1);
    const updated = recordPublished(recorded(rev1), rev2);
    if (!updated.ok) throw new Error(updated.error.code);
    expect(updated.value.current_published_rev).toBe("rev-02");
    expect(codeOf(assignRevision(updated.value, rev1))).toBe("revision_not_current");
    expect(assignRevision(updated.value, rev2).ok).toBe(true);
  });

  it("второй кандидат на смену той же ревизии не записывается: revision_not_current", () => {
    const rev1 = publishedRev();
    const winner = secondRev(rev1);
    const loser = secondRev(rev1, "rev-02b");
    const updated = recordPublished(recorded(rev1), winner);
    if (!updated.ok) throw new Error(updated.error.code);
    expect(codeOf(recordPublished(updated.value, loser))).toBe("revision_not_current");
  });

  it("чужую ревизию профиль не записывает: profile_mismatch", () => {
    expect(codeOf(recordPublished(activeProfile(), publishedRev("prof-99")))).toBe("profile_mismatch");
  });

  it("прочитанная из хранилища архивная ревизия не назначается и не записывается", () => {
    const rev = publishedRev();
    const archived = restoreRevision(JSON.parse(JSON.stringify(rev)), { state: "archived", content_hash: rev.content_hash as string });
    if (!archived.ok) throw new Error(archived.error.code);
    expect(codeOf(assignRevision(profileAt("rev-01"), archived.value))).toBe("revision_not_published");
    expect(codeOf(recordPublished(activeProfile(), archived.value))).toBe("revision_not_published");
  });
});
