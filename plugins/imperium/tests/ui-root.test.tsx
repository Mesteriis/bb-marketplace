import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ImperiumRoot } from "../src/ui/root.tsx";

it("корневой компонент показывает оболочку с тремя областями и русскими пустыми состояниями", () => {
  const html = renderToStaticMarkup(<ImperiumRoot />);
  expect(html).toContain('aria-label="Империум"');
  expect(html).not.toContain("<h1");
  expect(html).toContain('data-testid="projects-pane"');
  expect(html).toContain('data-testid="board-pane"');
  expect(html).toContain('data-testid="right-pane"');
  expect(html).toContain("Данные ещё не подключены в этой версии.");
  expect(html).not.toContain("На связи");
  expect(html).not.toContain("Проектов пока нет");
});
