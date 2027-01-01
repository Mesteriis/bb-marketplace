import { expect, it } from "vitest";
import { chooseCheck } from "./project-passport.ts";

it.each([
  [[["Makefile", ".PHONY: check\ncheck: lint\n"], ["justfile", "check:\n"]], { command: "make check", source: "Makefile: check" }],
  [[["justfile", "# check:\ncheck:\n  echo ok"]], { command: "just check", source: "justfile: check" }],
  [[["Taskfile.yml", "version: '3'\ntasks:\n  check:\n    cmds: [echo ok]"]], { command: "task check", source: "Taskfile.yml: check" }],
  [[["package.json", '{"scripts":{"verify":"v","check":"c","ci":"i"}}'], ["package-lock.json", "{}"]], { command: "npm ci && npm run check", source: "package.json: check" }],
  [[["package.json", '{"packageManager":"pnpm@9.0.0","scripts":{"verify":"v","ci":"i"}}'], ["pnpm-lock.yaml", ""]], { command: "pnpm install --frozen-lockfile && pnpm run verify", source: "package.json: verify" }],
  [[["package.json", '{"packageManager":"yarn@4.1.0","scripts":{"ci":"i"}}'], ["yarn.lock", ""]], { command: "yarn install --immutable && yarn run ci", source: "package.json: ci" }],
  [[["package.json", '{"scripts":{"check":"c"}}'], ["yarn.lock", "# yarn lockfile v1"]], { command: "yarn install --frozen-lockfile && yarn run check", source: "package.json: check" }],
  [[["package.json", '{"scripts":{"test":"t"}}'], ["bun.lockb", ""]], { command: "bun install --frozen-lockfile && bun run test", source: "package.json: test" }],
  [[["Makefile", "test:\n"], [".pre-commit-config.yaml", "repos: []"]], { command: "pre-commit run --all-files", source: ".pre-commit-config.yaml" }],
  [[["Taskfile.yaml", "tasks:\n  test: echo ok"]], { command: "task test", source: "Taskfile.yaml: test" }],
  [[["package.json", '{"scripts":{"test":"t"}}']], { command: "npm run test", source: "package.json: test" }],
  [[["Makefile", "all: check\n\tcheck: recipe\n"], ["Taskfile.yml", "tasks:\n  other:\n    check: false"], ["package.json", "broken"]], null],
] as const)("выбирает команду для %j", (files, expected) => {
  expect(chooseCheck(new Map<string, string>(files))).toEqual(expected);
});
