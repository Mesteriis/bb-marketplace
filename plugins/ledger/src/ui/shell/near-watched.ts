// A neighbour's card that marks its sum when it changes under the owner's eyes
// (docs/specs/2026-12-12-ui-motion-design.md). `subject` is what the sums on screen are about — a month, a contract:
// a sum that changes while it stays the same is marked; another subject's first sum is not.
import { createElement as h, type ComponentProps } from "react";
import { useChanged } from "../kit/changed.ts";
import { NearCard } from "./near.ts";

export function WatchedNearCard({ subject, ...card }: Omit<ComponentProps<typeof NearCard>, "changed" | "alsoChanged"> & { subject: string | undefined }) {
  const { data } = card;
  const changed = useChanged(data.status === "ready" ? data.value.value : undefined, subject);
  const alsoChanged = useChanged(data.status === "ready" ? data.value.also?.value : undefined, subject);
  return h(NearCard, { ...card, changed, alsoChanged });
}
