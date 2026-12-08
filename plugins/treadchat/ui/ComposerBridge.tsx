import { useComposers } from "@get-bb/plugin-sdk/app";
import { useAnswerComposers } from "./answerSheet";

/**
 * Hands the thread composers on screen to their answer sheets. BB re-renders a
 * caller of `useComposers` on every draft change, so the call lives here, in a
 * component that draws nothing, and never in a surface with a tree under it:
 * a keystroke then re-renders this function and no more. Mount it beside the
 * blocks, banner or panel that stage answers; attaching is counted, so any
 * number of them is fine. It relies on BB re-rendering its subscribers when
 * a draft changes, including when the plugin's own `replace` changes it: the
 * sheet judges each draft it is shown against the one it last wrote.
 */
export function ComposerBridge(): null {
  useAnswerComposers(useComposers());
  return null;
}
