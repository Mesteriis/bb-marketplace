import type { RegistryRecord } from "../../core/registry/model.ts";

type Records = readonly { kind: string; id: string }[];
type Client = Extract<RegistryRecord, { kind: "client" }>;

/** Tax kinds of a client, as the client form and card name them. */
export const taxKinds: Record<NonNullable<Client["taxKind"]>, string> = {
  es_business: "Испания, компания или предприниматель",
  es_individual: "Испания, частное лицо",
  eu_business: "ЕС, компания с номером НДС",
  eu_individual: "ЕС, частное лицо",
  non_eu_business: "Третья страна, компания",
};

function ofKind<K extends RegistryRecord["kind"]>(records: Records, kind: K) {
  return records.filter(record => record.kind === kind) as unknown as Extract<RegistryRecord, { kind: K }>[];
}

function projectCount(count: number) {
  if (!count) return "Нет проектов";
  const tens = count % 100, units = count % 10;
  const word = tens >= 11 && tens <= 14 ? "проектов" : units === 1 ? "проект" : units >= 2 && units <= 4 ? "проекта" : "проектов";
  return `${count} ${word}`;
}

/** The client list: name, the contours of its contracts' settlements, country and how many projects it has. */
export function clientRows(records: Records) {
  const settlements = ofKind(records, "settlement");
  const projects = ofKind(records, "project");
  return ofKind(records, "client").map(client => {
    const contours = new Set(settlements.filter(row => row.clientId === client.id).map(row => row.contour));
    const labels = [contours.has("autonomo") ? "autónomo" : "", contours.has("employment") ? "трудовой" : ""].filter(Boolean);
    const contour = labels.join(", ");
    return {
      id: client.id, name: client.name,
      contour: contour ? contour[0]!.toUpperCase() + contour.slice(1) : "Контур не задан",
      country: client.country ?? "—",
      projects: projectCount(projects.filter(project => project.clientId === client.id).length),
    };
  });
}

/** A client's requisites as «label — value»; absent fields are left out. */
export function clientFacts(records: Records, client: Client) {
  const business = ofKind(records, "business").find(row => row.id === client.businessId);
  return ([
    ["Предприниматель", business?.name ?? client.businessId],
    ["Юридическое название", client.legalName],
    ["Адрес", client.address],
    ["Страна", client.country],
    ["Налоговый номер", client.taxId],
    ["Тип для налогов", client.taxKind && taxKinds[client.taxKind]],
  ] as const).flatMap(([label, value]) => value ? [{ label, value }] : []);
}

/** The client's projects for the projects table. */
export function projectRows(records: Records, clientId: string) {
  return ofKind(records, "project").filter(project => project.clientId === clientId).map(project => ({
    id: project.id, name: project.name, key: project.jiraProjectKey ?? "—", connection: project.jiraInstance ?? "Без Jira",
  }));
}
