import type { ButtonHTMLAttributes, Ref } from "react";
import "./button.css";

export type ButtonRank = "primary" | "secondary" | "quiet";

/** Three ranks: one primary action per screen, secondary actions, quiet row actions. */
export function Button({ rank = "secondary", type = "button", className, ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { rank?: ButtonRank; ref?: Ref<HTMLButtonElement> }) {
  return <button {...props} type={type} className={["ledger-button", className].filter(Boolean).join(" ")} data-rank={rank} />;
}
