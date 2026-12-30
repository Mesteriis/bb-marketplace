/** Причины отказа источника — закрытый перечень карточки P3C-09. */
export const REPO_REFUSALS = [
  "project_unreadable", "source_missing", "source_ambiguous", "source_foreign_host", "source_path_invalid", "source_changed",
  "repo_layout_not_allowed", "repo_config_not_allowed", "git_failed", "git_timeout", "git_output_too_large", "host_no_answer",
  "repo_changed_during_read", "commit_id_malformed",
  "repo_config_changed", "repo_config_rollback_failed",
] as const;

/** В ответе — имя ключа с замаскированным подразделом. origin здесь — фиксированное имя. */
export const REPO_SETTING_NAME = /^(?:alias\.\*|remote\.origin\.url|[a-z0-9-]{1,128}\.(?:\*\.)?[a-z][a-z0-9-]{0,127})$/i;
export const REPO_CONFIG_FILES = [".git/config", ".git/config.worktree", "config.worktree рабочей копии"] as const;
export const REPO_CONFIG_ISSUES = ["too_large", "unreadable"] as const;

export interface RepoRefusal {
  readonly refused: (typeof REPO_REFUSALS)[number];
  /** Запрещённая настройка; только у `repo_config_not_allowed`. */
  readonly setting?: string | undefined;
  readonly configFile?: (typeof REPO_CONFIG_FILES)[number] | undefined;
  readonly configIssue?: (typeof REPO_CONFIG_ISSUES)[number] | undefined;
}
