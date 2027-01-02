// Host-вход плагина: чтение фактов Git для `project.bind` (P3C-09b), ветка заявки (К3) и проверка командами проекта (К4).
// Только связывание.
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { checkCommandsContract, createCheckCommandHandlers } from "./src/adapters/bb/check-commands-host.ts";
import { createRepoFactsHandlers, repoFactsContract } from "./src/adapters/bb/projects-repo-facts-host.ts";
import { createQualityHostHandlers, qualityHostContract } from "./src/adapters/bb/quality-host.ts";
import { createRequestBranchHandlers, requestBranchContract } from "./src/adapters/bb/request-branch-host.ts";

import { projectMapGitContract, projectMapGitHandlers } from "./src/adapters/bb/project-map-git.ts";
import { codeGraphContract, codeGraphHandlers } from "./src/adapters/bb/code-graph/index.ts";
import { inventoryContract, inventoryHandlers } from "./src/adapters/bb/project-inventory.ts";
import { liveHostContract } from "./src/adapters/bb/live-contract.ts";
import { createLiveHostHandlers } from "./src/adapters/bb/live-host.ts";

import { roleToolsetContract } from "./src/adapters/bb/role-toolset-contract.ts";
import { roleToolsetHandlers } from "./src/adapters/bb/role-toolset-host.ts";

export default experimental_defineHostEntry({
  contract: { ...repoFactsContract, ...requestBranchContract, ...checkCommandsContract, ...qualityHostContract, ...inventoryContract, ...projectMapGitContract, ...codeGraphContract, ...liveHostContract, ...roleToolsetContract },
  handlers: { ...createRepoFactsHandlers(), ...createRequestBranchHandlers(), ...createCheckCommandHandlers(), ...createQualityHostHandlers(), ...inventoryHandlers, ...projectMapGitHandlers, ...codeGraphHandlers(), ...createLiveHostHandlers(), ...roleToolsetHandlers },
});
