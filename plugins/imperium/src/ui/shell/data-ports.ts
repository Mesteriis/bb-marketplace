// Порты данных и команд панели, которые подставляет `app.tsx` (P4-03b, P4-04b, P4-05b, форма P5-09).
import type { CampaignFormPort } from "../campaigns/campaign-form.tsx";
import type { BoardActionsPort, BoardPort, ProjectsPort, StepPort } from "../ports.ts";
import type { Refresh } from "../state/refresh.ts";

export interface DataPorts {
  readonly board: BoardPort;
  readonly actions: BoardActionsPort;
  readonly projects: ProjectsPort;
  readonly campaign: CampaignFormPort;
  /** The button of the step on the card and in the panel «Задача» (P4-14); without it there is none. */
  readonly steps?: StepPort;
  /** «Обновить» и возврат на вкладку (D1113); без порта их нет. */
  readonly refresh?: Refresh;
}
