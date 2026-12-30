export interface GraphNodeBox {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface GraphLayout {
  readonly width: number;
  readonly height: number;
  readonly nodes: readonly GraphNodeBox[];
}

/** Координаты в единой системе для стрелок и кнопок. */
export type CodeGraphLayout = (keys: readonly string[]) => GraphLayout;

export const gridCodeGraph: CodeGraphLayout = keys => {
  const columns = Math.min(4, Math.max(1, keys.length));
  return {
    width: columns * 260,
    height: Math.max(1, Math.ceil(keys.length / columns)) * 92,
    nodes: keys.map((key, index) => ({
      key,
      x: (index % columns) * 260 + 24,
      y: Math.floor(index / columns) * 92 + 18,
      width: 212,
      height: 56,
    })),
  };
};
