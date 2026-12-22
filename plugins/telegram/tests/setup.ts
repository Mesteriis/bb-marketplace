import { afterEach } from "vitest";

// Vitest globals are off, so Testing Library does not unmount by itself. A test that fails or
// times out would leave its page in the document, and every later query would find two.
afterEach(async () => {
  if (typeof document === "undefined") return;
  const { cleanup } = await import("@testing-library/react");
  cleanup();
});
