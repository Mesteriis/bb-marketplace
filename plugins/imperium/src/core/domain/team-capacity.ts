export const MAX_TEAM_LIMIT = 8;

export const TEAM_CAPACITY = {
  executors: { key: "team.max_executors", defaultLimit: 5 },
  reviewers: { key: "team.max_reviewers", defaultLimit: 3 },
} as const;
