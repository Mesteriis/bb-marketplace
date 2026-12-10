import { z } from "zod";

export const key = z.string().trim().min(1).max(256);
const text = z.string().max(8000);
export const pinSchema = z.object({
  id: key,
  title: key,
  revision: z.number().int().positive(),
});
const pins = z.array(pinSchema).max(100);
const roleModel = z.object({ providerId: key, model: key });
const stage = z.object({
  name: key,
  adrs: pins,
  dependsOn: z.array(z.number().int().positive()).max(31).optional(),
});

export const briefSchema = z
  .object({
    outcome: text.trim().min(1, "Укажите ожидаемый результат"),
    scope: text,
    assumptions: text,
    criteria: text,
    questions: text,
    providerId: z.string().max(256),
    model: z.string().max(256),
    checks: z.array(key).max(32),
    adrs: pins,
    stages: z.array(stage).max(32),
    team: z.object({ worker: roleModel, reviewer: roleModel }).optional(),
  })
  .superRefine((brief, context) => {
    if (brief.team && !brief.stages.length)
      context.addIssue({
        code: "custom",
        path: ["stages"],
        message: "Добавьте хотя бы один этап для команды.",
      });
    brief.stages.forEach(({ dependsOn }, index) => {
      if (
        dependsOn &&
        (dependsOn.some((id) => id > index) ||
          new Set(dependsOn).size !== dependsOn.length)
      )
        context.addIssue({
          code: "custom",
          path: ["stages", index, "dependsOn"],
          message: "Выберите предшествующие этапы без повторов.",
        });
    });
  });
export type Brief = z.infer<typeof briefSchema>;
export type Pin = z.infer<typeof pinSchema>;
export const blankBrief = (): Brief => ({
  outcome: "",
  scope: "",
  assumptions: "",
  criteria: "",
  questions: "",
  stages: [],
  adrs: [],
  checks: [],
  providerId: "",
  model: "",
});
export const editionSchema = z.object({
  revision: z.number().int().positive(),
  brief: briefSchema,
});
export const rootInput = z.object({ threadId: key });
export const versionInput = rootInput.extend({
  revision: z.number().int().positive(),
});
export const editInput = rootInput.extend({
  expectedRevision: z.number().int().nonnegative(),
  brief: briefSchema,
});

export function pinKey(pin: Pin) {
  return JSON.stringify([pin.id, pin.revision]);
}
export function distinctPins(pins: Pin[]) {
  return [...new Map(pins.map((pin) => [pinKey(pin), pin])).values()];
}
