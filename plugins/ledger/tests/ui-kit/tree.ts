// Element trees of state-free parts: the plugin has no react-dom of its own.
import { isValidElement, type ReactNode } from "react";

export interface TreeNode { type: string; props: Record<string, unknown>; text: string }

/** Every host element of a tree, depth first, with its own text. */
export function elements(node: ReactNode, out: TreeNode[] = []): TreeNode[] {
  if (Array.isArray(node)) { for (const child of node) elements(child, out); return out; }
  if (!isValidElement(node)) return out;
  const { children, ...props } = node.props as { children?: ReactNode } & Record<string, unknown>;
  if (typeof node.type === "function") return elements((node.type as (props: unknown) => ReactNode)(node.props), out);
  const own = (Array.isArray(children) ? children : [children]).filter(child => typeof child === "string" || typeof child === "number").join("");
  out.push({ type: String(node.type), props, text: own });
  return elements(children, out);
}
