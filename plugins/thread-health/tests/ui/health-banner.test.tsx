// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HealthBanner, type HealthBannerProps } from "../../src/ui/health-banner.tsx";
import { healthy, incident, transfer } from "./fixtures.ts";

afterEach(cleanup);

function bannerProps(overrides: Partial<HealthBannerProps> = {}): HealthBannerProps {
  return {
    diagnosis: incident,
    transfer: null,
    hidden: false,
    newThreadTitle: null,
    busy: false,
    actionError: null,
    onTransfer: vi.fn(),
    onDismiss: vi.fn(),
    onArchive: vi.fn(),
    onOpenInfo: vi.fn(),
    ...overrides,
  };
}

function show(overrides: Partial<HealthBannerProps> = {}) {
  const handlers = { onTransfer: vi.fn(), onDismiss: vi.fn(), onArchive: vi.fn(), onOpenInfo: vi.fn() };
  const props: HealthBannerProps = {
    diagnosis: incident,
    transfer: null,
    hidden: false,
    newThreadTitle: null,
    busy: false,
    actionError: null,
    ...handlers,
    ...overrides,
  };
  const utils = render(<HealthBanner {...props} />);
  return { ...handlers, ...utils };
}

describe("HealthBanner", () => {
  it("renders nothing for a healthy thread", () => {
    const { container } = show({ diagnosis: healthy });
    expect(container.innerHTML).toBe("");
  });

  it("shows the reason and the transfer button", () => {
    const { onTransfer } = show();
    expect(screen.getByText(/59,6 МБ/)).toBeTruthy();
    expect(screen.getByText("Стоит продолжить в новом треде с передачей.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Перенести в новый тред" }));
    expect(onTransfer).toHaveBeenCalledTimes(1);
  });

  it("stays hidden after dismissal", () => {
    const { container } = show({ hidden: true });
    expect(container.innerHTML).toBe("");
  });

  it("dismisses on «Скрыть»", () => {
    const { onDismiss } = show();
    fireEvent.click(screen.getByRole("button", { name: "Скрыть" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("expands the sign table on «Подробнее» and opens Info once", () => {
    const { onOpenInfo } = show();
    expect(screen.queryByRole("table")).toBeNull();
    const more = screen.getByRole("button", { name: "Подробнее" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    expect(onOpenInfo).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("table")).toBeTruthy();
    const less = screen.getByRole("button", { name: "Свернуть" });
    expect(less.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(less);
    expect(screen.queryByRole("table")).toBeNull();
    expect(onOpenInfo).toHaveBeenCalledTimes(1);
  });

  it("«Подробнее» points at the table it expands, with an id of its own per instance", () => {
    const first = show();
    const more = screen.getByRole("button", { name: "Подробнее" });
    expect(more.getAttribute("aria-controls")).toBeTruthy();
    fireEvent.click(more);
    const table = screen.getByRole("table");
    expect(table.id).toBe(more.getAttribute("aria-controls"));
    first.unmount();
    const a = render(<HealthBanner {...bannerProps()} />);
    const b = render(<HealthBanner {...bannerProps()} />);
    const ids = [...Array.from(a.container.querySelectorAll("button")), ...Array.from(b.container.querySelectorAll("button"))]
      .filter((button) => button.textContent === "Подробнее")
      .map((button) => button.getAttribute("aria-controls"));
    expect(new Set(ids).size).toBe(2);
  });

  it("is a status region with an accessible name", () => {
    show();
    expect(screen.getByRole("status", { name: "Здоровье треда" })).toBeTruthy();
  });

  it("hides the transfer button while a transfer runs", () => {
    show({ transfer: transfer({ step: "waiting-copy" }) });
    expect(screen.queryByRole("button", { name: "Перенести в новый тред" })).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Новый агент копирует файлы…")).toBeTruthy();
  });

  it("shows a running transfer even for a healthy or dismissed thread", () => {
    show({ diagnosis: healthy, hidden: true, transfer: transfer({ step: "spawning" }) });
    expect(screen.getByText("Создаётся новый тред…")).toBeTruthy();
  });

  it("lists why the old thread was not archived and offers the archive button", () => {
    const { onArchive } = show({
      transfer: transfer({ step: "moved", blockedBy: ["Автоархивация выключена"] }),
      newThreadTitle: "Новый тред про почту",
    });
    expect(screen.getByText("Работа перенесена в «Новый тред про почту». Старый тред не заархивирован:")).toBeTruthy();
    expect(screen.getByText("Автоархивация выключена")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "В архив" }));
    expect(onArchive).toHaveBeenCalledTimes(1);
  });

  it("names an unknown new thread without quotes", () => {
    show({ transfer: transfer({ step: "moved" }), newThreadTitle: null });
    expect(screen.getByText("Работа перенесена в новый тред. Старый тред не заархивирован:")).toBeTruthy();
  });

  it("shows one line and no buttons once the old thread is archived", () => {
    show({ transfer: transfer({ step: "archived" }), newThreadTitle: "Свежий" });
    expect(screen.getByText("Работа перенесена в «Свежий». Этот тред заархивирован.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers a retry after a failure", () => {
    const { onTransfer } = show({ transfer: transfer({ step: "failed", error: "x" }) });
    expect(screen.getByRole("alert", { name: "Здоровье треда" })).toBeTruthy();
    expect(screen.getByText("x")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Повторить перенос" }));
    expect(onTransfer).toHaveBeenCalledTimes(1);
  });

  it("disables the buttons while an action is pending", () => {
    show({ busy: true });
    for (const name of ["Перенести в новый тред", "Скрыть"]) {
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("shows a failed action as text", () => {
    show({ actionError: "Сервер не ответил" });
    expect(screen.getByText("Сервер не ответил")).toBeTruthy();
  });

  it("links to the new thread when the host can open it", () => {
    const onOpenNewThread = vi.fn();
    show({
      transfer: transfer({ step: "archived", newThreadId: "thr_b" }),
      newThreadTitle: "Свежий",
      onOpenNewThread,
    });
    const link = screen.getByRole("button", { name: "Свежий" });
    expect(link.getAttribute("type")).toBe("button");
    expect(link.parentElement?.textContent).toBe("Работа перенесена в «Свежий». Этот тред заархивирован.");
    fireEvent.click(link);
    expect(onOpenNewThread).toHaveBeenCalledTimes(1);
  });

  it("links to the new thread in the list of blockers too", () => {
    const onOpenNewThread = vi.fn();
    show({
      transfer: transfer({ step: "moved", newThreadId: "thr_b", blockedBy: ["Автоархивация выключена"] }),
      newThreadTitle: "Свежий",
      onOpenNewThread,
    });
    fireEvent.click(screen.getByRole("button", { name: "Свежий" }));
    expect(onOpenNewThread).toHaveBeenCalledTimes(1);
  });

  it("shows plain text without a callback or without a new thread", () => {
    show({ transfer: transfer({ step: "archived", newThreadId: "thr_b" }), newThreadTitle: "Свежий" });
    expect(screen.queryByRole("button", { name: "Свежий" })).toBeNull();
    expect(screen.getByText("Работа перенесена в «Свежий». Этот тред заархивирован.")).toBeTruthy();
    cleanup();
    show({
      transfer: transfer({ step: "archived", newThreadId: null }),
      newThreadTitle: "Свежий",
      onOpenNewThread: vi.fn(),
    });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says the new thread failed when that is among the reasons", () => {
    show({
      transfer: transfer({ step: "moved", blockedBy: ["Новый тред завершился сбоем"] }),
      newThreadTitle: "Свежий",
    });
    expect(screen.getByText("Новый тред создан, но завершился сбоем. Старый тред не заархивирован:")).toBeTruthy();
    expect(screen.queryByText(/Работа перенесена/)).toBeNull();
  });

  it("lists two equal reasons without a key clash", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    show({ transfer: transfer({ step: "moved", blockedBy: ["Одинаково", "Одинаково"] }) });
    expect(screen.getAllByText("Одинаково")).toHaveLength(2);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
