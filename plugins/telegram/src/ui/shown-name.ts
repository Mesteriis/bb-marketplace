// Имя, которое плагин подставил сам (unnamed), переводится; настоящее имя показывается как есть.
export const shownName = (tr: (text: string) => string, item: { name: string; unnamed?: true }) =>
  item.unnamed ? tr(item.name) : item.name;
