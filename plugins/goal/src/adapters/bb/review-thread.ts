import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { reviewPrompt, type Report } from "../../core/brief-review";
import type { BriefStore } from "./brief-store";
import { ReviewStore } from "./review-store";

export class Reviews {
  private readonly rows: ReviewStore;
  constructor(
    private bb: BbPluginApi,
    private briefs: BriefStore,
    private changed: (root: string) => void,
  ) {
    this.rows = new ReviewStore(bb.storage.database());
  }
  get(root: string, revision: number) {
    return this.rows.get(root, revision);
  }
  async request(root: string, revision: number) {
    const parent = await this.bb.sdk.threads.get({ threadId: root });
    const edition = this.briefs.read(root);
    if (!edition || edition.revision !== revision)
      throw new Error("Сначала откройте текущую редакцию.");
    if (!parent.environmentId)
      throw new Error("Рабочий каталог треда пока не готов.");
    const { brief } = edition;
    if (!brief.providerId.trim() || !brief.model.trim())
      throw new Error("Выберите провайдера и модель для этой редакции.");
    const existing = this.get(root, revision);
    if (existing && existing.status !== "retryable") return existing;
    const [environment, projects, options] = await Promise.all([
      this.bb.sdk.environments.get({ environmentId: parent.environmentId }),
      this.bb.sdk.projects.list({ includePersonal: true }),
      this.bb.sdk.system.executionOptions({
        environmentId: parent.environmentId,
        providerId: brief.providerId,
      }),
    ]);
    const personal = projects.find((p) => p.kind === "personal");
    if (!personal) throw new Error("Личный проект для ревью недоступен.");
    if (
      !options.providers.some(
        (p) => p.id === brief.providerId && p.available !== false,
      ) ||
      !options.models.some((m) => (m.model || m.id) === brief.model)
    )
      throw new Error(
        "Выбранная модель или провайдер недоступны. Повторите после восстановления.",
      );
    if (this.briefs.read(root)?.revision !== revision)
      throw new Error("Бриф изменился, откройте текущую редакцию.");
    const { created, review } = this.rows.reserve(root, personal.id, revision);
    if (!created) return review;
    this.changed(root);
    try {
      const child = await this.bb.sdk.threads.spawn({
        projectId: personal.id,
        parentThreadId: root,
        // In BB 0.51 the personal project resolves a host default to a fresh personal workspace, including for a personal parent.
        environment: {
          type: "host",
          hostId: environment.hostId,
          workspace: { type: "unmanaged", path: null },
        },
        permissionMode: "accept-edits",
        origin: "plugin",
        originPluginId: this.bb.pluginId,
        pluginMetadata: { assignment: review.id, revision },
        title: `Ревью брифа v${revision}`,
        providerId: brief.providerId,
        model: brief.model,
        parentNotifications: "off",
        executionInputSources: {
          providerId: "explicit",
          model: "explicit",
          permissionMode: "explicit",
        },
        input: [
          {
            type: "text",
            mentions: [],
            text: reviewPrompt(review.id, revision, brief),
          },
        ],
      });
      this.rows.bind(review.id, child.id);
    } catch (error) {
      const rejected =
        error instanceof Error &&
        "status" in error &&
        error.status === 409 &&
        "code" in error &&
        (error.code === "provider_disabled" ||
          error.code === "provider_unavailable");
      this.rows.failedStart(
        review.id,
        String(error),
        rejected ? "retryable" : "uncertain",
      );
    }
    this.changed(root);
    return this.rows.byId(review.id)!;
  }
  async recover(root: string, revision: number) {
    const review = this.get(root, revision);
    if (!review || review.threadId || review.status === "retryable")
      return review;
    try {
      const matches = new Set<string>();
      for (const archived of [false, true]) {
        for (let offset = 0; ; offset += 100) {
          const page = await this.bb.sdk.threads.list({
            parentThreadId: root,
            projectId: review.project,
            originPluginId: this.bb.pluginId,
            includeHidden: true,
            archived,
            offset,
            limit: 100,
          });
          const ids = page
            .filter(
              (t) =>
                t.parentThreadId === root &&
                t.projectId === review.project &&
                t.originPluginId === this.bb.pluginId,
            )
            .map((t) => t.id);
          if (ids.length) {
            const metadata =
              await this.bb.sdk.threads.experimental_listPluginMetadata({
                threadIds: ids,
              });
            for (const row of metadata.threads)
              if (
                ids.includes(row.threadId) &&
                row.metadata.assignment === review.id &&
                row.metadata.revision === revision
              )
                matches.add(row.threadId);
          }
          if (page.length < 100) break;
        }
      }
      if (matches.size === 1) this.rows.bind(review.id, [...matches][0]!);
      else
        this.rows.failedStart(
          review.id,
          `Совпадений при сверке: ${matches.size}`,
          "uncertain",
        );
    } catch (error) {
      this.rows.failedStart(review.id, String(error), "uncertain");
    }
    this.changed(root);
    return this.get(root, revision);
  }
  async restore() {
    for (const row of this.rows.unfinished())
      await this.recover(row.root, row.revision);
  }
  async submit(
    id: string,
    revision: number,
    report: Report,
    child: string,
    project: string,
  ) {
    const review = this.rows.byId(id);
    if (!review || review.revision !== revision || review.project !== project)
      throw new Error("Неизвестное назначение или другая редакция.");
    if (!review.threadId) {
      const thread = await this.bb.sdk.threads.get({ threadId: child });
      const metadata = await this.bb.sdk.threads.getPluginMetadata({
        threadId: child,
      });
      if (
        thread.originPluginId !== this.bb.pluginId ||
        thread.parentThreadId !== review.root ||
        thread.projectId !== project ||
        metadata.assignment !== id ||
        metadata.revision !== revision
      )
        throw new Error("Тред не принадлежит назначению.");
      this.rows.bind(id, child);
    } else if (child !== review.threadId)
      throw new Error("Отчёт может передать только назначенный проверяющий.");
    if (review.report) {
      this.rows.complete(id, report, review.fallback);
      return;
    }
    const events = await this.bb.sdk.threads.events.list({
      threadId: child,
      types: ["provider/modelFallback"],
      limit: "1",
      order: "desc",
    });
    const event = events[0];
    this.rows.complete(
      id,
      report,
      event?.type === "provider/modelFallback"
        ? event.data.fallbackModel
        : null,
    );
    this.changed(review.root);
  }
}
