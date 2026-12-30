import type { AdapterResult, CallOptions } from "./errors.ts";

export interface SkillSummary {
  readonly id: string;
  readonly name: string;
}

/** C-PORTS-1 1.3 (P3C-05): файлы навыка; `truncated` — список урезан хостом. */
export interface SkillFiles {
  readonly files: readonly string[];
  readonly truncated: boolean;
}

/**
 * C-PORTS-1 1.4 (P3C-05d): содержимое файла навыка. `truncated` — срез адаптера по его лимиту; усечение самим хостом
 * в SDK 0.6.255 не наблюдаемо (ответ `getContent` — только `content` и `revision`), поэтому признака хоста здесь нет.
 */
export interface SkillFileContent {
  readonly content: string;
  readonly truncated: boolean;
}

export interface SkillsPort {
  listSkills(options?: CallOptions): Promise<AdapterResult<readonly SkillSummary[]>>;
  listSkillFiles(skillId: string, options?: CallOptions): Promise<AdapterResult<SkillFiles>>;
  getSkillContent(skillId: string, options?: CallOptions): Promise<AdapterResult<string>>;
  /** Путь принимается только точным равенством элементу списка файлов навыка (после отказа от неканонических форм). */
  getSkillFileContent(skillId: string, path: string, options?: CallOptions): Promise<AdapterResult<SkillFileContent>>;
}
