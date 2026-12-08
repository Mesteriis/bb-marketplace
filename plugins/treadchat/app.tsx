// bb-plugin-genui frontend. Agents write ```ui and ```app blocks in their
// replies. BB hands those fences to SlotFence through the code-fence renderer slot.
// The `::ui{id="…"}` directive keeps UIs stored by the show_ui pilot rendering.
// The TreadChat Gallery page renders the example specs in gallery/.
//
// Compiled by `bb plugin build` into dist/app.js + dist/app.css. React and
// @get-bb/plugin-sdk/app are provided by the BB app at load time (never
// bundled), so this file must be loaded by BB, not imported directly.
import "./app.css";
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { FENCE_LANGUAGES, SlotFence } from "./ui/SlotFence";
import { GalleryPanel } from "./ui/GalleryPanel";
import { UiDirective } from "./ui/UiDirective";
import { AskInteraction, ASK_RENDERER } from "./zone/ask-interaction";
import { ZoneActionButton } from "./zone/action-button";
import { ZoneBanner } from "./zone/banner";
import { REVIEW_TAB, REVIEW_TITLE, ZONE_TAB, ZONE_TITLE } from "./zone/panel-tab";
import { ZonePanel } from "./zone/panel";
import { ReviewButton, ReviewPanel } from "./zone/review-button";

export default definePluginApp((app) => {
  app.slots.experimental_codeFenceRenderer({ id: "genui", languages: FENCE_LANGUAGES, component: SlotFence });
  app.slots.messageDirective({ id: "ui", component: UiDirective });
  // Everything waiting for the owner, above the composer and in the side panel.
  app.composer.customize({
    id: "zone",
    scopes: ["thread"],
    // The banner draws its own frame as the top of the composer block; the button in the action row opens and folds it.
    banners: [{ id: "zone", chrome: "bare", component: ZoneBanner }],
    actions: [{ id: "zone-waiting", component: ZoneActionButton }],
  });
  app.slots.experimental_tab({ ...ZONE_TAB, title: ZONE_TITLE, icon: "makosh-treadchat/plugin", layout: "flush", component: ZonePanel });
  // "Review" under every agent reply opens a card in the side panel: the question, the files the turn changed, and the answer buttons.
  app.slots.experimental_messageMetadata({ id: "review", placement: "actionRow", component: ReviewButton });
  app.slots.experimental_tab({ ...REVIEW_TAB, title: REVIEW_TITLE, icon: "makosh-treadchat/plugin", layout: "flush", component: ReviewPanel });
  // A question the agent cannot go on without (ask_owner with wait: true) replaces the composer.
  app.slots.pendingInteraction({ id: ASK_RENDERER, component: AskInteraction });
  app.slots.navPanel({ id: "gallery", title: "TreadChat Gallery", icon: "makosh-treadchat/plugin", path: "gallery", component: GalleryPanel });
});
