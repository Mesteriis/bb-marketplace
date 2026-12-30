import { describe, expect, it } from "vitest";
import { createProfile } from "./profile.ts";
import { NODE_CATALOG, setIn, validProfileRaw, validRevisionRaw } from "./fixtures.ts";
import { validateDraft } from "./revision.ts";

const issuePaths = (r: ReturnType<typeof createProfile>): string[] => (r.ok ? [] : (r.error.issues ?? []).map((i) => i.path));

describe("organization: профиль агента (R07, C-PRF-1)", () => {
  it("валидный профиль создаётся неархивным, без опубликованной ревизии", () => {
    const r = createProfile(validProfileRaw());
    expect(r.ok).toBe(true);
    expect(r.ok && r.value).toMatchObject({ id: "prof-01", archived: false, current_published_rev: null });
  });

  it("профиль без ведомства отклоняется с путём department", () => {
    const raw = validProfileRaw();
    delete raw.department;
    expect(issuePaths(createProfile(raw))).toEqual(["department"]);
  });

  it("ведомство не из набора и не custom:<slug> отклоняется", () => {
    const raw = validProfileRaw();
    raw.department = "custom:Bad Slug";
    expect(issuePaths(createProfile(raw))).toEqual(["department"]);
  });

  it("настраиваемое ведомство custom:<slug> допустимо", () => {
    const raw = validProfileRaw();
    raw.department = "custom:field-ops";
    expect(createProfile(raw).ok).toBe(true);
  });

  it("ведомство не влияет на модель: ревизия профиля assassinorum хранит заданную модель", () => {
    const profile = createProfile({ ...validProfileRaw(), department: "assassinorum" });
    const revision = validateDraft(setIn(validRevisionRaw(), "model.model_id", "claude-haiku-5-5"), NODE_CATALOG);
    expect(profile.ok && profile.value.department).toBe("assassinorum");
    expect(revision.ok && [revision.value.profile_id, revision.value.model.model_id]).toEqual(["prof-01", "claude-haiku-5-5"]);
  });

  it("пустое имя отклоняется с путём name", () => {
    const raw = validProfileRaw();
    raw.name = "";
    expect(issuePaths(createProfile(raw))).toEqual(["name"]);
  });

  it("slug с заглавными буквами и пробелами отклоняется", () => {
    const raw = validProfileRaw();
    raw.slug = "Bad Slug";
    expect(issuePaths(createProfile(raw))).toEqual(["slug"]);
  });

  it("неизвестный kind отклоняется с путём kind", () => {
    const raw = validProfileRaw();
    raw.kind = "overseer";
    expect(issuePaths(createProfile(raw))).toEqual(["kind"]);
  });
});
