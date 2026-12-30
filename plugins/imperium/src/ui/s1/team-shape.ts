// The shape of `view.team` as the header and the release window show it. A foreign shape is a failed read, never a value.
import type { TeamView } from "../ports.ts";

type Fields = Readonly<Record<string, unknown>>;

const fields = (value: unknown): Fields => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : {});
const texts = (value: unknown): boolean => Array.isArray(value) && value.every((one) => typeof one === "string");
const providersOf = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.every((one) => {
  const { providerId, allowed } = fields(one);
  return typeof providerId === "string" && typeof allowed === "boolean";
}));
const known = (value: unknown): boolean => value === null || Number.isInteger(value);

const isRole = (value: unknown): boolean => {
  const { limit, live } = fields(value);
  return known(limit) && known(live);
};

export function isTeamView(value: unknown): value is TeamView {
  const { executors, reviewers, launch, providers, invalid } = fields(value);
  const { permissionMode, allowedProjects, attestedProviders } = fields(launch);
  return isRole(executors) && isRole(reviewers) && typeof permissionMode === "string" && texts(allowedProjects) && texts(attestedProviders) && texts(invalid) && providersOf(providers);
}
