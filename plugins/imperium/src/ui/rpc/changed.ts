// P4-05b: «после команды владельца данные перечитываются». Пока сверка ревизии не подключена (P4-02c), порт сам двигает
// ревизию ui-store: по ней перезапрашивают себя доска, список проектов и кнопка «Создать».
import type { UiStore } from "../state/view-state.ts";
import type { BoardShared } from "./board-port.ts";

export const commandChanged = (store: UiStore, shared: BoardShared) => (): void => {
  shared.stale();
  store.setRevision((store.get().revision ?? 0) + 1, false);
};
