// BB owns the group, its counts, virtualization and keyboard interactions.
// Unknown titles and new row kinds are deliberately left to the host.
const GROUP = '[data-timeline-row-id*=":work-summary:"]';
const HEADER = ':scope > div > .group\\/timeline-row > button[aria-expanded]';

export function isRoutineGroup(title: string, rows: readonly string[]): boolean {
  const count = /^(?:Ran|Running) (\d+) commands$/i.exec(title)?.[1];
  return rows.length >= 2 && Number(count) === rows.length &&
    rows.every(id => /^thr_[^:]+:command:[^:]+$/.test(id));
}

export function mountCommandGroups(): () => void {
  const manual = new Set<string>();
  const folded = new Set<string>();
  const pending = new Set<Element>();
  let frame = 0;
  let clicking = false;

  function toggle(button: HTMLButtonElement) {
    clicking = true;
    try { button.click(); } finally { clicking = false; }
  }

  function inspect(group: Element) {
    const id = group.getAttribute("data-timeline-row-id");
    if (!id || manual.has(id) || !group.isConnected) return;
    const button = group.querySelector<HTMLButtonElement>(HEADER);
    if (!button || button.disabled) return;
    const title = button.querySelector("[title]")?.getAttribute("title") ?? "";
    const expanded = button.getAttribute("aria-expanded") === "true";
    if (folded.has(id)) {
      // Restore details if a group we folded later signals a failure or a new kind of activity.
      if (!/^(?:Ran|Running) \d+ commands$/i.test(title)) {
        folded.delete(id);
        if (!expanded) toggle(button);
      }
      return;
    }
    if (!expanded || group.contains(document.activeElement)) return;
    const bundle = group.querySelector('[data-timeline-row-list="bundle"]');
    if (!bundle || bundle.querySelector('[role="alert"],[role="dialog"],form')) return;
    const rows = Array.from(bundle.querySelectorAll("[data-timeline-row-id]"))
      .filter(row => row.closest("[data-timeline-row-list]") === bundle);
    const ids = rows.map(row => row.getAttribute("data-timeline-row-id") ?? "");
    if (!isRoutineGroup(title, ids)) return;
    folded.add(id);
    toggle(button);
  }

  function schedule() {
    if (frame || !pending.size) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      for (const group of pending) inspect(group);
      pending.clear();
    });
  }

  function collect(node: Element) {
    if (node.matches(GROUP)) pending.add(node);
    node.querySelectorAll(GROUP).forEach(group => pending.add(group));
  }

  function manualClick(event: MouseEvent) {
    if (clicking || !(event.target instanceof Element)) return;
    const group = event.target.closest(GROUP);
    const button = group?.querySelector(HEADER);
    if (!group || !button?.contains(event.target)) return;
    const id = group.getAttribute("data-timeline-row-id")!;
    folded.delete(id);
    manual.add(id);
  }
  document.addEventListener("click", manualClick, true);
  const observer = new MutationObserver(records => {
    for (const record of records) {
      const owner = record.target instanceof Element ? record.target.closest(GROUP) : record.target.parentElement?.closest(GROUP);
      if (owner) pending.add(owner);
      for (const node of Array.from(record.addedNodes)) if (node instanceof Element) collect(node);
      for (const node of Array.from(record.removedNodes)) {
        if (!(node instanceof Element) || !folded.size) continue;
        // Mounted windows can move; only retire state when its row really leaves the document.
        const forget = (row:Element) => { if (!row.isConnected) folded.delete(row.getAttribute("data-timeline-row-id")!); };
        if (node.matches(GROUP)) forget(node);
        node.querySelectorAll(GROUP).forEach(forget);
      }
    }
    schedule();
  });
  observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:["title","aria-expanded","data-timeline-row-id"]});
  collect(document.body);
  schedule();
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    document.removeEventListener("click",manualClick,true);
    document.querySelectorAll(GROUP).forEach(group => {
      const button = group.querySelector<HTMLButtonElement>(HEADER);
      if (folded.has(group.getAttribute("data-timeline-row-id")!) && button?.getAttribute("aria-expanded") === "false") toggle(button);
    });
  };
}
