const cyrillic = "абвгдеёжзийклмнопрстуфхцчшщъыьэюя";
const latin = [
  "a", "b", "v", "g", "d", "e", "yo", "zh", "z", "i", "y", "k", "l", "m", "n", "o", "p",
  "r", "s", "t", "u", "f", "kh", "ts", "ch", "sh", "shch", "", "y", "", "e", "yu", "ya",
];

export function recordId(name: string, taken: ReadonlySet<string>): string {
  const base = name.toLowerCase().replace(/[а-яё]/g, letter => latin[cyrillic.indexOf(letter)]!)
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40).replace(/-$/, "") || "record";
  let id = base;
  for (let suffix = 2; taken.has(id); suffix++) id = `${base}-${suffix}`;
  return id;
}
