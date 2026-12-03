// ZenMoney tags as category hints: the owner's own choice first, otherwise a visible category with the same name.
export type TagCategory = { category: string | null; source: "owner" | "name" };

const same = (a: string, b: string) => a.trim().toLocaleLowerCase("ru") === b.trim().toLocaleLowerCase("ru");

export function tagCategories(tags: readonly { id: string; title: string }[], owner: ReadonlyMap<string, string | null>,
  categories: readonly { id: string; name: string; hidden: boolean }[]): Map<string, TagCategory> {
  return new Map(tags.map((tag): [string, TagCategory] => {
    if (owner.has(tag.id)) return [tag.id, { category: owner.get(tag.id) ?? null, source: "owner" }];
    const found = categories.find(row => !row.hidden && same(row.name, tag.title));
    return [tag.id, { category: found?.id ?? null, source: "name" }];
  }));
}
