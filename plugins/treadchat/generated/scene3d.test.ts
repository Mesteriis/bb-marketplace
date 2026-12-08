import { describe, expect, it } from "vitest";
import { sourceHash } from "../scripts/scene3d-inputs.mjs";
import scene3d, { SCENE3D_ETAG, SCENE3D_SOURCE_HASH } from "./scene3d";

describe("the 3D module served at /scene3d.js", () => {
  it("is built from the sources as they are now (run `npm run vendor:scene3d` after changing them)", () => {
    expect(SCENE3D_SOURCE_HASH).toBe(sourceHash());
  });

  it("is an ES module that exports SceneWorld and does not bring React", () => {
    expect(scene3d).toMatch(/export\s*\{[^}]*\bSceneWorld\b|export\s+class SceneWorld|as SceneWorld/);
    expect(scene3d).not.toMatch(/from\s*["']react["']/);
    expect(SCENE3D_ETAG).toMatch(/^"[0-9a-f]{16}"$/);
  });

  it("evaluates as a module and exports the SceneWorld class the app constructs", async () => {
    const module = (await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(scene3d).toString("base64")}`)) as { SceneWorld?: unknown };
    expect(typeof module.SceneWorld).toBe("function");
  });
});
