// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HealthSection, type HealthSectionProps } from "../../src/ui/health-section.tsx";
import { attachments, healthy, incident, transfer } from "./fixtures.ts";

afterEach(cleanup);

function props(overrides: Partial<HealthSectionProps> = {}): HealthSectionProps {
  return {
    diagnosis: incident,
    attachments,
    transfer: null,
    newThreadTitle: null,
    busy: false,
    actionError: null,
    onTransfer: vi.fn(),
    onArchive: vi.fn(),
    ...overrides,
  };
}

describe("HealthSection", () => {
  it("shows 'нет данных' for unknown signs and the attachment breakdown", () => {
    const heavyUnknown = {
      ...incident,
      signs: incident.signs.map((sign) =>
        sign.id === "heavy-history" ? { ...sign, severity: "unknown" as const, value: null } : sign,
      ),
    };
    render(<HealthSection {...props({ diagnosis: heavyUnknown })} />);
    const heavy = screen.getByText("Тяжёлая история").closest("tr")!;
    expect(within(heavy).getAllByText("нет данных")).toHaveLength(2);
    const breakdown = screen.getByRole("table", { name: "Вложения" });
    expect(within(breakdown).getByText("Аудио")).toBeTruthy();
    expect(within(breakdown).getByText("266")).toBeTruthy();
    expect(within(breakdown).getByText("59,6 МБ")).toBeTruthy();
    expect(within(breakdown).getByText("Изображения")).toBeTruthy();
    expect(within(breakdown).getByText("Прочее")).toBeTruthy();
  });

  it("explains a missing breakdown", () => {
    render(<HealthSection {...props({ attachments: null })} />);
    expect(screen.getByText("Вес вложений считается только для тредов Codex.")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Вложения" })).toBeNull();
  });

  it.each([
    [healthy, "Здоров"],
    [{ ...healthy, status: "attention" as const }, "Нужно внимание"],
    [incident, "Перегружен"],
  ])("states the status", (diagnosis, text) => {
    render(<HealthSection {...props({ diagnosis })} />);
    expect(screen.getByText(text)).toBeTruthy();
  });

  it("lists the signs with value and threshold under column headers", () => {
    render(<HealthSection {...props()} />);
    const table = screen.getByRole("table", { name: "Признаки" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Признак",
      "Состояние",
      "Значение",
      "Порог",
    ]);
    const heavy = within(table).getByText("Тяжёлая история").closest("tr")!;
    expect(within(heavy).getByText("критично")).toBeTruthy();
    expect(within(heavy).getByText("59,6 МБ")).toBeTruthy();
    expect(within(heavy).getByText("8 МБ / 32 МБ")).toBeTruthy();
    const drops = within(table).getByText("Обрывы потока").closest("tr")!;
    expect(within(drops).getByText("внимание")).toBeTruthy();
    const context = within(table).getByText("Контекст на пределе").closest("tr")!;
    expect(within(context).getByText("норма")).toBeTruthy();
    const slow = within(table).getByText("Медленный ответ").closest("tr")!;
    expect(within(slow).getByText("83 с")).toBeTruthy();
    expect(within(slow).getByText("45 с")).toBeTruthy();
  });

  it("offers the transfer for any thread without one, once", () => {
    const onTransfer = vi.fn();
    render(<HealthSection {...props({ diagnosis: healthy, onTransfer })} />);
    fireEvent.click(screen.getByRole("button", { name: "Перенести в новый тред" }));
    expect(onTransfer).toHaveBeenCalledTimes(1);
  });

  it("disables the transfer button while busy", () => {
    render(<HealthSection {...props({ busy: true })} />);
    expect((screen.getByRole("button", { name: "Перенести в новый тред" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the transfer instead of the button while it runs", () => {
    render(<HealthSection {...props({ transfer: transfer({ step: "asking-old" }) })} />);
    expect(screen.getByText("Старый агент пишет передачу…")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("lists the archive blockers and archives on request", () => {
    const onArchive = vi.fn();
    render(
      <HealthSection
        {...props({
          transfer: transfer({ step: "moved", blockedBy: ["Автоархивация выключена"] }),
          newThreadTitle: "Свежий",
          onArchive,
        })}
      />,
    );
    expect(screen.getByText("Автоархивация выключена")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "В архив" }));
    expect(onArchive).toHaveBeenCalledTimes(1);
  });

  it("offers a retry with the error after a failure", () => {
    const onTransfer = vi.fn();
    render(<HealthSection {...props({ transfer: transfer({ step: "failed", error: "x" }), onTransfer })} />);
    expect(screen.getByText("x")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Повторить перенос" }));
    expect(onTransfer).toHaveBeenCalledTimes(1);
  });

  it("links to the new thread when the host can open it", () => {
    const onOpenNewThread = vi.fn();
    render(
      <HealthSection
        {...props({
          transfer: transfer({ step: "archived", newThreadId: "thr_b" }),
          newThreadTitle: "Свежий",
          onOpenNewThread,
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Свежий" }));
    expect(onOpenNewThread).toHaveBeenCalledTimes(1);
  });

  it("shows no link without a callback", () => {
    render(
      <HealthSection
        {...props({ transfer: transfer({ step: "archived", newThreadId: "thr_b" }), newThreadTitle: "Свежий" })}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows a failed action as text", () => {
    render(<HealthSection {...props({ actionError: "Сервер не ответил" })} />);
    expect(screen.getByText("Сервер не ответил")).toBeTruthy();
  });

  it("renders on the server too", () => {
    const html = renderToStaticMarkup(<HealthSection {...props()} />);
    expect(html).toContain("Перегружен");
  });
});
