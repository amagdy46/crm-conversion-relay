import { readFileSync } from "node:fs";
import { z } from "zod";
import { normalizeStage } from "./event.ts";

/**
 * Which stage changes count as which conversion. Kept in a JSON file per
 * client account so a new stage or conversion action is a config change,
 * not a deploy.
 */
const ruleSchema = z
  .object({
    google: z
      .object({
        /** Resource name: customers/{customerId}/conversionActions/{id} */
        conversionAction: z.string().regex(/^customers\/\d+\/conversionActions\/\d+$/),
        /** Used when the CRM sends no value. */
        defaultValue: z.number().nonnegative().optional(),
      })
      .optional(),
    meta: z
      .object({
        eventName: z.string().min(1),
        defaultValue: z.number().nonnegative().optional(),
      })
      .optional(),
  })
  .refine((r) => r.google || r.meta, "a rule needs at least one destination");

const rulesFileSchema = z.object({
  defaultCurrency: z.string().length(3).toUpperCase(),
  stages: z.record(z.string(), ruleSchema),
});

export type Rule = z.infer<typeof ruleSchema>;

export interface Rules {
  defaultCurrency: string;
  forStage(stage: string): Rule | undefined;
}

export function parseRules(json: unknown): Rules {
  const file = rulesFileSchema.parse(json);
  const byStage = new Map(
    Object.entries(file.stages).map(([stage, rule]) => [normalizeStage(stage), rule]),
  );
  return {
    defaultCurrency: file.defaultCurrency,
    forStage: (stage) => byStage.get(normalizeStage(stage)),
  };
}

export function loadRules(path: string): Rules {
  return parseRules(JSON.parse(readFileSync(path, "utf8")));
}
