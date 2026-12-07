import type { BbPluginApi } from "@get-bb/plugin-sdk";
export default function plugin(bb: BbPluginApi) {
  // Native BB recorder owns capture, credentials and transcription.
  bb.settings.define({
    sendDuringTranscription: {
      type: "boolean",
      label: "Enter during transcription sends",
      description: "After you finish recording, pressing Enter while the transcription spinner is showing sends the message as soon as the transcript lands in the draft, just like Enter while holding Space. When off, Enter is ignored until transcription finishes and the transcript stays in the draft.",
      default: false,
    },
  });
}
