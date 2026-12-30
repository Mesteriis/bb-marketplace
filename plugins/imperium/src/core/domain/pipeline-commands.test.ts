import { expect, it } from "vitest";
import { meaningfulCheck } from "./pipeline-commands.ts";

it.each([
  ["npm test || true", false],
  ["test -f missing || (echo skipped)", false],
  ["npm test || (printf skipped)", false],
  ["npm test || { true; }", false],
  ["npm test || { :; }", false],
  ["npm test || { exit 0; npm run smoke; }", false],
  ["npm test || (echo skip && { true; :; })", false],
  ["npm test || (npm run smoke; printf skipped)", false],
  ["npm test || (npm run smoke)", true],
  ["npm test || { (npm run smoke) && echo done; }", true],
  ["npm test || exit 1", true],
  ["/usr/bin/true", false],
  ["npm test; echo done", false],
  ["echo start && npm test", true],
  ["npm test | tee log", true],
  ["printf '%s' 'npm test || false' | tee log", false],
] as const)("содержательность проверки %s", (command, expected) => {
  expect(meaningfulCheck(command)).toBe(expected);
});
