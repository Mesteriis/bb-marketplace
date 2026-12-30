// @vitest-environment jsdom
// «Переслано от» и «Был(а) в сети» с именем или временем — одна фраза, а не склейка из кусков.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { ForwardedFrom } from "../src/ui/forwarded-from.tsx";
import { PeerPresence } from "../src/ui/peer-presence.tsx";

afterEach(cleanup);

test.each([["en", "Forwarded from Source"], ["ru", "Переслано от Source"]] as const)(
  "names the forwarding source in one phrase (%s)", (language, text) => {
  const view = render(<TelegramLocaleProvider preference={language}><ForwardedFrom name="Source" from={{} as never} /></TelegramLocaleProvider>);
  expect(view.container.querySelector(".mtg-forwarded")!.textContent).toBe(text);
});

test.each([["en", "Last seen "], ["ru", "Был(а) в сети "]] as const)(
  "tells when a person was last seen in one phrase (%s)", async (language, before) => {
  render(<TelegramLocaleProvider preference={language}><PeerPresence id="1"
    load={async () => ({ state: "offline", lastSeen: 0 })} subscribe={() => () => {}} /></TelegramLocaleProvider>);
  const time = await screen.findByText((_, element) => element?.tagName === "TIME");
  expect(time.parentElement!.textContent).toBe(before + time.textContent);
});
