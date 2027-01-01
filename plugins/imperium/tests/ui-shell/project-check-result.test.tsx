import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ProjectCheckResult } from "../../src/ui/pipeline/project-check-result.tsx";

it("окно показывает причину и не рисует пустую команду", () => {
  const html = renderToStaticMarkup(<ProjectCheckResult check={{ command: "", source: "", outcome: "unavailable", reason: "не удалось прочитать файлы проекта",
    candidate: { head: "a".repeat(40), exitCode: null, summary: "" } }}/>);
  expect(html).toContain("<p>не удалось прочитать файлы проекта</p>");
  expect(html).not.toContain("<code>");
});
