import { z } from "zod";
import { answer } from "../answer.ts";

/** Interface settings the app changes itself (the language switch, the overview's view); BB's settings page shows the same. */
export const languageSetting = z.enum(["auto", "ru", "en"]);
export const overviewView = z.enum(["list", "board"]);
export const interfaceContract = {
  interfaceSet: {input: z.object({uiLanguage: languageSetting.optional(), overviewView: overviewView.optional()}), output: answer({})},
};

/** The background server check's last cycle and the copies it leaves out, for the settings page. */
export const serverCheckContract = {
  serverCheckStatus: {input: z.object({}), output: answer({lastAt: z.number().nullable(), errors: z.number().int(), checked: z.number().int(),
    skipped: z.array(z.object({copyId: z.string(), name: z.string(), code: z.string()}))})},
};
