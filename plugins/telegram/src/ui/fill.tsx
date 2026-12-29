import { Fragment, type ReactNode } from "react";

/** Вставляет элементы на места {0}, {1} уже переведённой фразы: фраза в словаре остаётся целой. */
export const fill = (template: string, nodes: ReactNode[]) =>
  template.split(/\{(\d)\}/).map((part, index) => index % 2 ? <Fragment key={index}>{nodes[Number(part)]}</Fragment> : part);
