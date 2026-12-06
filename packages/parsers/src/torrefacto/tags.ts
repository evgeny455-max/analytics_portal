const TAG_LABELS: Record<string, string> = {
  "бестселлер": "Хит продаж",
  "новинка": "Новинка",
  "цена-качество": "Цена-качество",
  "для эспрессо": "Для эспрессо",
  "под молоко": "Для молочных напитков",
  "фруктовый вкус": "Фруктовый вкус",
  "для фильтра": "Для фильтра",
};

export function torrefactoTags(values: Array<string | null | undefined>): string[] {
  const tags = new Set<string>();
  for (const raw of values) {
    const value = raw?.replace(/\s+/g, " ").trim();
    if (!value) continue;
    tags.add((TAG_LABELS[value.toLocaleLowerCase("ru")] ?? value).slice(0, 80));
  }
  return [...tags].slice(0, 30);
}
