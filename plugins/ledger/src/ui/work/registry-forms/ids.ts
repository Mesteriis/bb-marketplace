const cyrillic = "абвгдеёжзийклмнопрстуфхцчшщъыьэюя";
const latin = [
  "a", "b", "v", "g", "d", "e", "yo", "zh", "z", "i", "y", "k", "l", "m", "n", "o", "p",
  "r", "s", "t", "u", "f", "kh", "ts", "ch", "sh", "shch", "", "y", "", "e", "yu", "ya",
];

const maxLength = 40;

export function recordId(name: string, taken: ReadonlySet<string>): string {
  const base = name.toLowerCase().replace(/[а-яё]/g, letter => latin[cyrillic.indexOf(letter)]!)
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, maxLength).replace(/-$/, "") || "record";
  let id = base;
  for (let attempt = 2; taken.has(id); attempt++) {
    const suffix = `-${attempt}`;
    id = base.slice(0, maxLength - suffix.length).replace(/-$/, "") + suffix;
  }
  return id;
}
