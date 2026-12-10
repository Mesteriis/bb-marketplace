import { mailAccountLabels } from "./src/adapters/bb/mail-account-labels.ts";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { fileURLToPath } from "node:url";
import { dirname, basename, join } from "node:path";
import { createEventKitHostBridge } from "./src/adapters/bb/eventkit-host-bridge.ts";
import { createEventKitCalendarProvider } from "./src/adapters/bb/eventkit-calendar.ts";
import { createGoogleCalendarProvider } from "./src/adapters/bb/google-calendar.ts";
import { createGoogleAuth } from "./src/adapters/bb/google-auth.ts";
import { createGoogleSignIn } from "./src/adapters/bb/google-sign-in.ts";
import { createMeetingsIntegration } from "./src/meetings-integration.ts";
import {
  createMeetingEventWriter,
  meetingCalendarId,
} from "./src/meetings-calendar-adapter.ts";
import { attachMeetingLinks } from "./src/meeting-event-links.ts";
import { ownerOnly } from "./src/owner-rpc.ts";
import type {
  CalendarEvent,
  CalendarProvider,
  CalendarRef,
  EventDraft,
} from "./src/core/calendar-provider.ts";

const calendarSchema = z.object({
  source: z.enum(["google", "eventkit"]),
  accountId: z.string(),
  calendarId: z.string(),
  canRead: z.boolean(),
  canWrite: z.boolean(),
  name: z.string(),
  primary: z.boolean().optional(),
});
const calendarIdentitySchema = calendarSchema.pick({
  source: true,
  accountId: true,
  calendarId: true,
});
const calendarLinkSchema = z.object({
  left: calendarIdentitySchema,
  right: calendarIdentitySchema,
});
const attendeeSchema = z.object({
  email: z.string(),
  name: z.string().optional(),
  responseStatus: z.string().optional(),
  organizer: z.boolean().optional(),
});
const eventSchema = z.object({
  provider: z.enum(["google", "eventkit"]),
  accountId: z.string(),
  calendarId: z.string(),
  id: z.string(),
  iCalUID: z.string().optional(),
  originalStart: z.string().optional(),
  recurringEventId: z.string().optional(),
  start: z.string(),
  end: z.string(),
  allDay: z.boolean(),
  timeZone: z.string().optional(),
  title: z.string(),
  description: z.string().optional(),
  location: z.string().optional(),
  attendees: z.array(attendeeSchema).optional(),
  recurrence: z.array(z.string()).optional(),
  conferenceUrl: z.string().optional(),
  meetingId: z.string().optional(),
  version: z.string().optional(),
  accessRole: z.string().optional(),
  canEditEvent: z.boolean().optional(),
  canAddGuests: z.boolean().optional(),
  canRemoveGuests: z.boolean().optional(),
});
const draftSchema = eventSchema
  .omit({ provider: true, id: true, version: true, accessRole: true })
  .extend({
    idempotencyKey: z.string().optional(),
    mutation: z
      .object({
        scope: z.enum(["occurrence", "series"]),
        originalStart: z.string().optional(),
        sendUpdates: z.enum(["all", "externalOnly", "none"]),
      })
      .optional(),
  });
export const rpcContract = defineRpcContract({
  status: {
    input: z.null(),
    output: z.object({
      connected: z.boolean(),
      providers: z.array(z.string()),
      error: z.string().nullable(),
    }),
  },
  calendars: {
    input: z.null(),
    output: z.object({
      calendars: z.array(calendarSchema),
      failures: z.array(z.object({ source: z.string(), message: z.string() })),
    }),
  },
  events: {
    input: z.object({
      calendar: calendarSchema,
      from: z.string().optional(),
      to: z.string().optional(),
    }),
    output: z.object({
      events: z.array(eventSchema.extend({ meetingIds: z.array(z.string()) })),
    }),
  },
  getSeries: {
    input: z.object({ calendar: calendarSchema, event: eventSchema }),
    output: z.object({ event: eventSchema }),
  },
  create: {
    input: z.object({ calendar: calendarSchema, draft: draftSchema }),
    output: z.discriminatedUnion('status', [
      z.object({status:z.literal('created'),event:eventSchema}),
      z.object({status:z.literal('rejected'),reason:z.enum(['invalid','forbidden'])}),
      z.object({status:z.literal('uncertain')}),
    ]),
  },
  update: {
    input: z.object({
      calendar: calendarSchema,
      event: eventSchema,
      changes: draftSchema.partial(),
    }),
    output: z.object({ event: eventSchema }),
  },
  delete: {
    input: z.object({
      calendar: calendarSchema,
      event: eventSchema,
      mutation: draftSchema.shape.mutation,
    }),
    output: z.null(),
  },
  transcript: {
    input: z.object({ id: z.string().min(1) }),
    output: z.array(
      z.object({
        id: z.number(),
        start: z.number(),
        end: z.number(),
        speakerKey: z.string(),
        speaker: z.string(),
        source: z.string(),
        text: z.string(),
      }),
    ),
  },
  transcriptState: {
    input: z.object({ id: z.string().min(1) }),
    output: z.object({
      state: z.enum(["preparing", "ready", "error", "unavailable"]),
      progress: z.number().nullable(),
      error: z.string().nullable(),
    }),
  },
  meetingCard: {
    input: z.object({ id: z.string().min(1) }),
    output: z.unknown(),
  },
  resolveLink: {
    input: z.object({
      id: z.string().min(1),
      calendarEventKey: z.string().min(1),
      calendarId: z.string().min(1),
      eventId: z.string().nullable(),
      originalStart: z.string().nullable().optional(),
    }),
    output: z.null(),
  },
  uncertainLinks: {
    input: z.null(),
    output: z.array(
      z.object({
        meetingId: z.string(),
        calendarEventKey: z.string(),
        calendarId: z.string(),
        eventId: z.string().nullable(),
        state: z.enum(["pending", "attempting", "linked", "uncertain"]),
        updatedAt: z.number(),
      }),
    ),
  },
  preferences: {
    input: z.null(),
    output: z.object({
      googleAccountId: z.string(),
      meetingCalendar: z.string(),
      firstRun: z.boolean(),
    }),
  },
  savePreferences: {
    input: z.object({
      googleAccountId: z.string().optional(),
      meetingCalendar: z.string().optional(),
      firstRun: z.boolean().optional(),
    }),
    output: z.null(),
  },
  startGoogleOAuth: {
    input: z.object({
      accountId: z.string().min(1),
      clientId: z.string().min(1),
      clientSecret: z.string().min(1),
    }),
    output: z.object({ flowId: z.string(), url: z.string() }),
  },
  googleOAuthStatus: {
    input: z.object({ flowId: z.string().min(1) }),
    output: z.object({ status: z.enum(["pending", "done", "failed"]) }),
  },
  calendarLinks: { input: z.null(), output: z.array(calendarLinkSchema) },
  saveCalendarLinks: { input: z.array(calendarLinkSchema), output: z.null() },
  dismissedCalendarLinks: {
    input: z.null(),
    output: z.array(calendarLinkSchema),
  },
  saveDismissedCalendarLinks: {
    input: z.array(calendarLinkSchema).max(1000),
    output: z.null(),
  },
  mailAccounts: {
    input: z.null(),
    output: z.array(z.object({ accountId: z.string(), label: z.string() })),
  },
  requestMailAccess: { input: z.null(), output: z.null() },
  hiddenCalendars: { input: z.null(), output: z.array(z.string()) },
  saveHiddenCalendars: {
    input: z.array(z.string()).max(1000),
    output: z.null(),
  },
  connectMac: { input: z.null(), output: z.object({ granted: z.boolean() }) },
});

export default async function register(bb: BbPluginApi): Promise<void> {
  const settings = bb.settings.define({
    googleAccountId: { type: "string", label: "Аккаунт Google", default: "" },
    googleAuthSource: {
      type: "string",
      label: "Источник авторизации Google",
      default: "mail",
    },
    meetingCalendar: {
      type: "string",
      label: "Календарь для встреч",
      default: "",
    },
    firstRun: { type: "boolean", label: "Первый запуск", default: true },
    macEnabled: {
      type: "boolean",
      label: "Календарь Mac подключён",
      default: false,
    },
  });
  const auth = createGoogleAuth(((
    args: Parameters<Parameters<typeof createGoogleAuth>[0]>[0],
  ) =>
    bb.sdk.plugins.callRpc(
      args as Parameters<typeof bb.sdk.plugins.callRpc>[0],
    )) as Parameters<typeof createGoogleAuth>[0]);
  const signIn = createGoogleSignIn(auth);
  bb.onDispose(() => signIn.dispose());
  const here = dirname(fileURLToPath(import.meta.url));
  const pluginRoot = basename(here) === "dist" ? dirname(here) : here;
  const bridge = createEventKitHostBridge({
    helperPath: join(pluginRoot, "bin", "eventkit-helper"),
  });
  const mac = createEventKitCalendarProvider(bridge, bb.storage.database());
  bb.onDispose(() => bridge.dispose());
  let providers: CalendarProvider[] = [];
  const refresh = async () => {
    const { googleAccountId, googleAuthSource, macEnabled } =
      await settings.get();
    providers = googleAccountId
      ? [
          createGoogleCalendarProvider({
            accountId: googleAccountId,
            createAttempts: {
              get: (key) => bb.storage.kv.get<'pending'>(key),
              set: (key) => bb.storage.kv.set(key, 'pending'),
              clear: (key) => bb.storage.kv.delete(key),
            },
            ...(googleAuthSource === "vault"
              ? { vaultToken: auth.vaultToken }
              : { mailToken: auth.mailToken, checkMailGrant: auth.checkMailGrant }),
          }),
        ]
      : [];
    if (macEnabled && process.platform === "darwin") providers.push(mac);
  };
  await refresh();
  settings.onChange(() => {
    void refresh();
  });
  const getGoogle = () =>
    providers.find((provider) => provider.kind === "google");
  const targetSnapshot = async () => {
    const pages = await Promise.allSettled(
      providers.map(async (provider) => {
        if (
          provider.kind === "eventkit" &&
          (await bridge.status()).authorization !== 3
        )
          throw new Error("Доступ к календарю Mac отозван");
        return (await provider.listCalendars()).map((calendar) => ({
          provider,
          calendar,
        }));
      }),
    );
    return {
      targets: pages.flatMap((page) =>
        page.status === "fulfilled" ? page.value : [],
      ),
      complete: pages.every((page) => page.status === "fulfilled"),
    };
  };
  const targets = async () => (await targetSnapshot()).targets;
  const readCalendarLinks = async () =>
    z
      .array(calendarLinkSchema)
      .parse((await bb.storage.kv.get("calendar-links")) ?? []);
  let meetings: ReturnType<typeof createMeetingsIntegration> | undefined;
  const getMeetings = () =>
    (meetings ??= createMeetingsIntegration({
      bb,
      everyMs: 300000,
      schedule: (task, ms) => {
        const timer = setInterval(task, ms);
        return () => clearInterval(timer);
      },
      onError: () => bb.log.warn("Не удалось сверить встречи"),
      calendar: createMeetingEventWriter(targetSnapshot, readCalendarLinks),
      chooseCalendar: async () => {
        const { meetingCalendar } = await settings.get();
        const match = (await targets()).find(
          ({ calendar }) =>
            calendar.canWrite &&
            meetingCalendarId(calendar) === meetingCalendar,
        );
        return match ? meetingCalendarId(match.calendar) : null;
      },
    }));
  bb.background.service("meetings-sync", {
    async start(signal) {
      const integration = getMeetings();
      integration.start();
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
      integration.stop();
    },
  });
  const providerFor = async (value: CalendarRef) => {
    const provider = providers.find((p) => p.kind === value.source);
    if (!provider) throw new Error("Источник недоступен");
    if (
      provider.kind === "eventkit" &&
      (await bridge.status()).authorization !== 3
    )
      throw new Error("Доступ к календарю Mac отозван или не предоставлен");
    return provider;
  };
  const writable = async (value: CalendarRef, event?: CalendarEvent) => {
    const provider = await providerFor(value);
    const actual = (await provider.listCalendars()).find(
      (c) =>
        c.accountId === value.accountId &&
        c.calendarId === value.calendarId &&
        c.canWrite,
    );
    if (!actual) throw new Error("Календарь недоступен для записи");
    if (
      event &&
      (event.provider !== actual.source ||
        event.accountId !== actual.accountId ||
        event.calendarId !== actual.calendarId)
    )
      throw new Error("Событие принадлежит другому календарю");
    return { provider, actual };
  };
  type Handlers = Parameters<typeof bb.rpc.register<typeof rpcContract>>[1];
  const handlers: Handlers = {
    status: () => ({
      connected: providers.length > 0,
      providers: providers.map((p) => p.kind),
      error: null,
    }),
    async calendars() {
      const pages = await Promise.allSettled(
        providers.map(async (p) => {
          if (
            p.kind === "eventkit" &&
            (await bridge.status()).authorization !== 3
          )
            throw new Error("Доступ к календарю Mac отозван");
          return p.listCalendars();
        }),
      );
      return {
        calendars: pages.flatMap((p) =>
          p.status === "fulfilled" ? p.value : [],
        ),
        failures: pages.flatMap((p, i) =>
          p.status === "rejected"
            ? [
                {
                  source: providers[i].kind,
                  message:
                    p.reason instanceof Error
                      ? p.reason.message
                      : "Источник недоступен",
                },
              ]
            : [],
        ),
      };
    },
    async events({ calendar: ref, from, to }) {
      const provider = await providerFor(ref);
      const actual = (await provider.listCalendars()).find(
        (c) =>
          c.accountId === ref.accountId &&
          c.calendarId === ref.calendarId &&
          c.canRead,
      );
      if (!actual) throw new Error("Календарь недоступен для чтения");
      return {
        events: await attachMeetingLinks(
          await provider.listEvents(actual, { from, to }),
          (id, eventId, originalStart) => getMeetings().listLinksForEvent(id, eventId, originalStart),
        ),
      };
    },
    async getSeries({ calendar: ref, event }) {
      const { provider, actual } = await writable(ref, event);
      if (!provider.getSeries)
        throw new Error("Источник не поддерживает изменение серии");
      return { event: await provider.getSeries(actual, event) };
    },
    async create({ calendar: ref, draft }) {
      const { provider, actual } = await writable(ref);
      if (provider.createEventOutcome) return provider.createEventOutcome(actual, draft as EventDraft);
      try { return {status:'created' as const,event:await provider.createEvent(actual,draft as EventDraft)}; }
      catch { return {status:'uncertain' as const}; }
    },
    async update({ calendar: ref, event, changes }) {
      const { provider, actual } = await writable(ref, event);
      return {
        event: await provider.updateEvent(
          actual,
          event as CalendarEvent,
          changes as Partial<EventDraft>,
        ),
      };
    },
    async delete({ calendar: ref, event, mutation }) {
      const { provider, actual } = await writable(ref, event);
      await provider.deleteEvent(actual, event as CalendarEvent, mutation);
      return null;
    },
    transcript: ({ id }) => getMeetings().getTranscript(id),
    transcriptState: ({ id }) => getMeetings().getTranscriptState(id),
    meetingCard: ({ id }) => getMeetings().getCard(id),
    async resolveLink({ id, calendarEventKey, calendarId, eventId, originalStart }) {
      const existing = await getMeetings().getLink(id);
      if (
        !existing ||
        !["uncertain", "attempting"].includes(existing.state) ||
        existing.calendarEventKey !== calendarEventKey ||
        !eventId
      )
        throw new Error("Связь не ожидает ручного подтверждения");
      if (
        !(await targets()).some(
          ({ calendar }) =>
            meetingCalendarId(calendar) === calendarId && calendar.canRead,
        )
      )
        throw new Error("Выбранный календарь недоступен");
      await getMeetings().resolve(id, {
        calendarEventKey,
        calendarId,
        eventId,
        originalStart: originalStart ?? null,
      });
      return null;
    },
    uncertainLinks: () => getMeetings().listUncertainLinks(),
    startGoogleOAuth: (input) => signIn.start(input),
    async googleOAuthStatus({ flowId }) {
      const status = signIn.status(flowId);
      const accountId = signIn.accountId(flowId);
      if (accountId) {
        const current = await settings.get();
        if (
          current.googleAccountId !== accountId ||
          current.googleAuthSource !== "vault"
        ) {
          await settings.experimental_set({
            googleAccountId: accountId,
            googleAuthSource: "vault",
          });
          await refresh();
        }
      }
      return { status };
    },
    async calendarLinks() {
      return z
        .array(calendarLinkSchema)
        .parse((await bb.storage.kv.get("calendar-links")) ?? []);
    },
    async saveCalendarLinks(links) {
      await bb.storage.kv.set("calendar-links", links);
      return null;
    },
    async dismissedCalendarLinks() {
      return z
        .array(calendarLinkSchema)
        .parse((await bb.storage.kv.get("dismissed-calendar-links")) ?? []);
    },
    async saveDismissedCalendarLinks(links) {
      await bb.storage.kv.set("dismissed-calendar-links", links);
      return null;
    },
    async mailAccounts() {
      const info = await bb.sdk.plugins.callRpc({
        pluginId: "makosh-mail",
        method: "plugin_access_info",
        input: {},
        outputSchema: z.object({
          grants: z.array(
            z.object({ right: z.string(), accountId: z.string() }),
          ),
        }),
      });
      return mailAccountLabels(
        info.grants.filter((grant) => grant.right === "google.calendar").map(({ accountId }) => accountId),
        (accountId) => auth.mailToken(accountId, "google.calendar"),
      );
    },
    async requestMailAccess() {
      await bb.sdk.plugins.callRpc({
        pluginId: "makosh-mail",
        method: "plugin_access_request",
        input: {
          rights: ["google.calendar"],
          reason:
            "Доступ к календарю Google для отображения и изменения событий.",
        },
        outputSchema: z.object({ ok: z.literal(true) }),
      });
      return null;
    },
    async hiddenCalendars() {
      return z
        .array(z.string())
        .parse((await bb.storage.kv.get("hidden-calendars")) ?? []);
    },
    async saveHiddenCalendars(input) {
      await bb.storage.kv.set("hidden-calendars", input);
      return null;
    },
    async connectMac() {
      if (process.platform !== "darwin")
        throw new Error("Календарь Mac доступен только на macOS");
      const granted = await mac.requestAccess();
      if (granted) {
        await settings.experimental_set({ macEnabled: true, firstRun: false });
        await refresh();
      }
      return { granted };
    },
    preferences: () => settings.get(),
    async savePreferences(input) {
      if (
        input.meetingCalendar &&
        !(await targets()).some(
          ({ calendar }) =>
            calendar.canWrite &&
            meetingCalendarId(calendar) === input.meetingCalendar,
        )
      )
        throw new Error("Календарь недоступен для записи");
      if (input.googleAccountId) {
        const info = await bb.sdk.plugins.callRpc({
          pluginId: "makosh-mail",
          method: "plugin_access_info",
          input: {},
          outputSchema: z.object({
            grants: z.array(
              z.object({ right: z.string(), accountId: z.string() }),
            ),
          }),
        });
        if (
          !info.grants.some(
            (grant) =>
              grant.right === "google.calendar" &&
              grant.accountId === input.googleAccountId,
          )
        )
          throw new Error("Нет доступа к выбранному аккаунту Mail");
      }
      await settings.experimental_set({
        ...input,
        ...(input.googleAccountId !== undefined
          ? { googleAuthSource: "mail" }
          : {}),
      });
      await refresh();
      return null;
    },
  };
  bb.rpc.register(
    rpcContract,
    Object.fromEntries(
      Object.entries(handlers).map(([name, handler]) => [
        name,
        ownerOnly(handler as (input: unknown) => unknown),
      ]),
    ) as Handlers,
  );
}
