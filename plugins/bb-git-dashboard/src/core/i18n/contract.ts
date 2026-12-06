import { z } from "zod";
import { answer } from "../answer.ts";

/** Interface settings the app changes itself (the language switch, the overview's view); BB's settings page shows the same. */
export const languageSetting = z.enum(["auto", "ru", "en"]);
export const overviewView = z.enum(["list", "board"]);
export const interfaceContract = {
  interfaceSet: {input: z.object({uiLanguage: languageSetting.optional(), overviewView: overviewView.optional()}), output: answer({})},
};

/** The background fetch's last cycle, as one line in the plugin's language (the app asks for it on the settings page). */
export const fetchStatusContract = {
  autoFetchStatus: {input: z.object({}), output: answer({lastAt: z.number().nullable(), errors: z.number().int(), fetched: z.number().int()})},
};
