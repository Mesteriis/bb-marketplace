import { Component, createRef, type ReactNode } from "react";

interface Props {
  readonly children: ReactNode;
  /** The sibling that takes the focus; the area's heading when omitted. */
  readonly to?: string;
}

const HEADING = "[data-area-heading]";

/** Keeps focus in its area: when what held it is hidden or removed, the area's heading takes it (T067). */
// A class for getSnapshotBeforeUpdate: a removed node takes focus to body before any effect could see it.
export class FocusKeeper extends Component<Props> {
  private readonly box = createRef<HTMLDivElement>();

  // The headings are siblings of the box and are replaced on collapse and expand: focus on them counts too.
  override getSnapshotBeforeUpdate(): boolean {
    const box = this.box.current;
    const active = document.activeElement;
    if (!box?.parentElement?.contains(active)) return false;
    return box.contains(active) || active!.matches(this.props.to ?? HEADING);
  }

  override componentDidUpdate(_props: Props, _state: unknown, hadFocus?: boolean): void {
    if (!hadFocus) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body && active.closest("[hidden]") === null) return;
    // The heading is a sibling; a section ref of the parent is not attached yet at this point.
    this.box.current?.parentElement?.querySelector<HTMLElement>(this.props.to ?? HEADING)?.focus();
  }

  override render() {
    return <div ref={this.box} data-part="area-body">{this.props.children}</div>;
  }
}
