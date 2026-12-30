import { Component, createElement, createRef, type ReactNode } from "react";

export function motion(from: string | undefined, to: string, reduced: boolean) {
  return from === undefined || from === to ? "stay" : reduced ? "mark" : "move";
}

type Props = { children: ReactNode; mode?: string; launches?: Map<string,DOMRect>; className?: string };
function positions(root: HTMLElement) {
  return new Map(
    Array.from(root.querySelectorAll<HTMLElement>("[data-pipe-card]"), (node) => {
      const rect = node.getBoundingClientRect();
      const box = node.parentElement!.getBoundingClientRect();
      return [
        node.dataset.pipeCard!,
        {
          node,
          rect,
          column:node.closest<HTMLElement>("[data-column]")?.dataset.column,
          focused: node.contains(document.activeElement),
          visible: rect.bottom > box.top && rect.top < box.bottom,
          status: node.dataset.status!,
        },
      ];
    }),
  );
}

// Снимок перед изменением DOM учитывает и прокрутку отдельных колонок, и размер окна.
export class MovingColumns extends Component<Props> {
  private root = createRef<HTMLDivElement>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private postponed = new Map<string, () => void>();
  private whenFree(id: string, node: HTMLElement, action: () => void) {
    this.postponed.get(id)?.();
    const lane = node.closest(".ip-lane");
    if (!lane || !lane.matches("[data-pointing],:focus-within")) {
      action();
      return;
    }
    const check = () =>
      queueMicrotask(() => {
        if (this.postponed.get(id) !== clear || lane.matches("[data-pointing],:focus-within")) return;
        clear();
        if (node.isConnected) action();
      });
    const clear = () => {
      lane.removeEventListener("pointerleave", check);
      lane.removeEventListener("focusout", check);
      this.postponed.delete(id);
    };
    lane.addEventListener("pointerleave", check);
    lane.addEventListener("focusout", check);
    this.postponed.set(id, clear);
  }
  private expand(id: string, node: HTMLElement) {
    clearTimeout(this.timers.get(id));
    node.dataset.fresh = "";
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        this.whenFree(id, node, () => {
          delete node.dataset.fresh;
        });
      }, 5000),
    );
  }
  private active = new Set<Animation>();
  private flights = new Map<string, { copy: HTMLElement; stop: () => void }>();
  private cancel() {
    this.flights.forEach((flight) => flight.stop());
    this.active.forEach((a) => a.cancel());
    this.active.clear();
  }
  componentWillUnmount() {
    this.cancel();
    this.timers.forEach((timer) => clearTimeout(timer));
    this.timers.clear();
    this.postponed.forEach((clear) => clear());
  }
  getSnapshotBeforeUpdate() {
    const root=this.root.current!;
    const answer=root.querySelector<HTMLElement>("[data-answer-for]:focus")?.dataset.answerFor;
    return {before:positions(root),answer};
  }
  componentDidUpdate(previous: Props, _state: unknown, {before,answer:answered}: ReturnType<MovingColumns["getSnapshotBeforeUpdate"]>) {
    const root = this.root.current!;
    if (document.hidden || root.closest('[hidden],[inert],[aria-hidden="true"]')) { this.cancel(); return; }
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const node of Array.from(root.querySelectorAll<HTMLElement>("[data-pipe-card]"))) {
      const id = node.dataset.pipeCard!;
      const old = before.get(id);
      if (answered===id || (old?.focused && old.node !== node)) (node.matches("button") ? node : node.querySelector("button"))?.focus({ preventScroll: true });
      if (previous.mode === this.props.mode && (old ? old.status !== node.dataset.status : before.size > 0)) this.whenFree(id, node, () => this.expand(id, node));
    }
    const after = positions(root);
    for(const [id,old] of before){
      if(!old.focused || after.has(id)) continue;
      const answer=Array.from(root.querySelectorAll<HTMLElement>("[data-answer-for]")).find(el=>el.dataset.answerFor===id);
      if(answer){
        const row=answer.closest<HTMLElement>(".if-banner");
        if(row)row.hidden=false;
        answer.focus();
      }else{
        const lane=Array.from(root.querySelectorAll<HTMLElement>("[data-column]")).find(el=>el.dataset.column===old.column);
        (lane?.querySelector<HTMLElement>("h3,.if-head button") ?? root.querySelector<HTMLElement>("h2"))?.focus();
      }
    }
    if (
      previous.mode === this.props.mode && ![...after].some(([id, item]) => motion(before.get(id)?.status, item.status, reduced) !== "stay") &&
      before.size === after.size &&
      [...after.keys()].every((id) => before.has(id))
    )
      return;
    // Снимок DOM указывает на место посадки. При новом перелёте нужна позиция летящей копии.
    const interrupted = new Map<string, DOMRect>();
    for (const [id, flight] of this.flights) {
      const old = before.get(id);
      const target = after.get(id);
      if (!reduced && old && target?.visible && old.node === target.node &&
          old.rect.left === target.rect.left && old.rect.top === target.rect.top) continue;
      interrupted.set(id, flight.copy.getBoundingClientRect());
      flight.stop();
    }
    let index = 0;
    for (const [id, { node, rect, status, visible }] of after) {
      const run = node.dataset.run;
      const source = run && this.props.launches?.get(run);
      if (source && run) this.props.launches?.delete(run);
      const old = before.get(id) ?? (source ? {rect:source,status:"backlog",visible:true,node:null} : null);
      if (!old || !visible || !node.animate) continue;
      const flying = interrupted.get(id);
      if (!flying && old.node === node && node.getAnimations().some((a) => this.active.has(a))) continue;
      const change = motion(old.status, status, reduced);
      const start = flying ?? old.rect;
      const x = start.left - rect.left,
        y = start.top - rect.top;
      if (change !== "stay") {
        const mark = { outline: "2px solid var(--timeline-accent, currentColor)", outlineOffset: "-3px" };
        this.track(node.animate([mark, mark], { duration: 400 }));
      }
      if (reduced || (!flying && !old.visible) || (!x && !y)) continue;
      if (change !== "stay") {
        const arrow = node.closest(".if-track")?.previousElementSibling?.querySelector("h3 i");
        if (arrow) this.track(arrow.animate([{color:"var(--timeline-accent)"},{color:getComputedStyle(arrow).color}],{duration:420}));
      }
      const frames = [{ transform: "translate(" + x + "px," + y + "px)" }, { transform: "none" }];
      if (node.querySelector("[data-state=rework]") && x>0)
        frames.splice(1,0,{transform:"translate("+x/2+"px,"+(y/2-36)+"px)"});
      // Соседние колонки сдвигаются, когда пустая полоса раскрылась. Копия нужна только для смены родителя.
      if ((!x || old.node === node) && !flying) {
        this.track(node.animate(frames, { duration: 325, easing: "ease-out" }));
        continue;
      }
      // Копия за пределами прокручиваемых колонок не обрезается их границами.
      const copy = node.cloneNode(true) as HTMLElement;
      copy.inert = true;
      copy.dataset.flight = change === "stay" ? "layout" : "";
      delete copy.dataset.fresh;
      copy.removeAttribute("data-pipe-card");
      Object.assign(copy.style, {
        position: "fixed",
        left: rect.left + "px",
        top: rect.top + "px",
        width: rect.width + "px",
        pointerEvents: "none",
        zIndex: "1000",
        background: "var(--card, var(--background))",
        opacity: "1",
      });
      root.append(copy);
      const delay = flying ? 0 : 10 * Math.min(index++, 4);
      const flight = copy.animate(frames, { delay, duration: 380, fill: "backwards", easing: "cubic-bezier(.42,0,.24,1)" });
      const hidden = node.animate([{ opacity: 0 }, { opacity: 0 }], { duration: delay + 380 });
      const stop = () => {
        if (this.flights.get(id)?.copy !== copy) return;
        this.flights.delete(id);
        flight.onfinish = flight.oncancel = null;
        copy.remove();
        flight.cancel();
        hidden.cancel();
      };
      this.flights.set(id, { copy, stop });
      flight.onfinish = flight.oncancel = stop;
    }
  }
  private track(animation: Animation) {
    this.active.add(animation);
    animation.onfinish = animation.oncancel = () => {
      this.active.delete(animation);
    };
  }
  render() {
    return createElement("div", { ref: this.root, className: this.props.mode ? "if-view" : "ip-columns" }, this.props.children);
  }
}
