import { useTelegramLocale } from "./i18n/index.tsx";
import { useEffect, useState } from "react";

type Setting = { enabled: boolean; editable: boolean };
export type GroupModerationActions = {
  load: (id: string) => Promise<Setting | null>;
  save: (id: string, enabled: boolean, expected: boolean) => Promise<"saved" | "changed" | "unavailable">;
};

const settings = {
  forum: {
    title: "Forum topics",
    loadFailed: "Could not load forum topics.",
    changed: "Forum topics changed in Telegram.",
    notSaved: "Telegram did not save forum topics.",
    unconfirmed: "Could not confirm the change to forum topics.",
    loading: "Loading forum topics…",
    missing: "This chat does not expose forum topics settings.",
    reload: "Reload forum topics",
    on: "The group uses forum topics.", off: "The group uses a single conversation.",
    enable: "Enable topics", disable: "Disable topics",
    enabled: "Forum topics enabled.", disabled: "Forum topics disabled.",
  },
  approval: {
    title: "Approve new members",
    loadFailed: "Could not load join approval.",
    changed: "Approve new members changed in Telegram.",
    notSaved: "Telegram did not save join approval.",
    unconfirmed: "Could not confirm the change to join approval.",
    loading: "Loading join approval…",
    missing: "This chat does not expose join approval settings.",
    reload: "Reload join approval",
    on: "Administrators approve direct join requests.", off: "Direct joins do not require approval.",
    enable: "Require approval to join", disable: "Allow direct joins",
    enabled: "Join approval enabled.", disabled: "Join approval disabled.",
  },
  joinToSend: {
    title: "Join to send messages",
    loadFailed: "Could not load join-to-send.",
    changed: "Join to send messages changed in Telegram.",
    notSaved: "Telegram did not save join-to-send.",
    unconfirmed: "Could not confirm the change to join-to-send.",
    loading: "Loading join-to-send…",
    missing: "This chat does not expose join-to-send settings.",
    reload: "Reload join-to-send",
    on: "People must join the discussion group before posting.", off: "Joining is not required to post in discussions.",
    enable: "Require joining to post", disable: "Allow posting without joining",
    enabled: "Joining is required to post.", disabled: "Joining is no longer required to post.",
  },
  members: {
    title: "Member visibility",
    loadFailed: "Could not load member visibility.",
    changed: "Member visibility changed in Telegram.",
    notSaved: "Telegram did not save member visibility.",
    unconfirmed: "Could not confirm the change to member visibility.",
    loading: "Loading member visibility…",
    missing: "This chat does not expose member visibility settings.",
    reload: "Reload member visibility",
    on: "Only administrators and bots are visible to non-admins.", off: "The member list is visible.",
    enable: "Hide member list", disable: "Show member list", enabled: "Member list hidden.", disabled: "Member list shown.",
  },
  spam: {
    title: "Aggressive anti-spam",
    loadFailed: "Could not load aggressive anti-spam.",
    changed: "Aggressive anti-spam changed in Telegram.",
    notSaved: "Telegram did not save aggressive anti-spam.",
    unconfirmed: "Could not confirm the change to aggressive anti-spam.",
    loading: "Loading aggressive anti-spam…",
    missing: "This chat does not expose aggressive anti-spam settings.",
    reload: "Reload aggressive anti-spam",
    on: "Aggressive anti-spam is on.", off: "Aggressive anti-spam is off.",
    enable: "Enable aggressive anti-spam", disable: "Disable aggressive anti-spam",
    enabled: "Aggressive anti-spam enabled.", disabled: "Aggressive anti-spam disabled.",
  },
  history: {
    title: "History for new members",
    loadFailed: "Could not load history visibility.",
    changed: "History for new members changed in Telegram.",
    notSaved: "Telegram did not save history visibility.",
    unconfirmed: "Could not confirm the change to history visibility.",
    loading: "Loading history visibility…",
    missing: "This chat does not expose history visibility settings.",
    reload: "Reload history visibility",
    on: "New members can see older messages.", off: "Older messages are hidden from new members.",
    enable: "Show history to new members", disable: "Hide history from new members",
    enabled: "History shown to new members.", disabled: "History hidden from new members.",
  },
  content: {
    title: "Content protection",
    loadFailed: "Could not load content protection.",
    changed: "Content protection changed in Telegram.",
    notSaved: "Telegram did not save content protection.",
    unconfirmed: "Could not confirm the change to content protection.",
    loading: "Loading content protection…",
    missing: "This chat does not expose content protection settings.",
    reload: "Reload content protection",
    on: "Telegram restricts saving, forwarding, and copying materials from this chat.",
    off: "Content protection is off.",
    enable: "Enable content protection", disable: "Disable content protection",
    enabled: "Content protection enabled.", disabled: "Content protection disabled.",
  },
};

export function GroupModerationSetting({ chatId, actions, kind, onSaved }: {
  chatId: string;
  actions: GroupModerationActions;
  kind: keyof typeof settings;
  onSaved?: (enabled: boolean) => void;
}) {
  const { t: tr } = useTelegramLocale();
  const labels = settings[kind];
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<Setting | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setView(undefined);
    setError("");
    setNotice("");
    void actions.load(chatId).then((result) => {
      if (active) setView(result);
    }, () => { if (active) setError(labels.loadFailed); });
    return () => { active = false; };
  }, [actions, chatId, labels, open, revision]);

  async function toggle() {
    if (!view?.editable || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await actions.save(chatId, !view.enabled, view.enabled);
      if (result === "saved") {
        setView({ ...view, enabled: !view.enabled });
        setNotice(view.enabled ? labels.disabled : labels.enabled);
        onSaved?.(!view.enabled);
      } else {
        setView(undefined);
        setError(result === "changed" ? labels.changed : labels.notSaved);
      }
    } catch {
      setView(undefined);
      setError(labels.unconfirmed);
    } finally {
      setBusy(false);
    }
  }

  return <details onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{tr(labels.title)}</summary>
    {open && <>
      {view === undefined && !error && <p role="status">{tr(labels.loading)}</p>}
      {view === null && <p>{tr(labels.missing)}</p>}
      {view && <p>{tr(view.enabled ? labels.on : labels.off)}</p>}
      {view?.editable && <button type="button" className="mtg-action" disabled={busy} onClick={() => void toggle()}>
        {tr(view.enabled ? labels.disable : labels.enable)}
      </button>}
      {error && <p role="alert">{tr(error)} <button type="button" className="mtg-action" disabled={busy}
        onClick={() => setRevision((value) => value + 1)}>{tr(labels.reload)}</button></p>}
      {notice && <p role="status">{tr(notice)}</p>}
    </>}
  </details>;
}
