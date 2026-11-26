import { z } from "zod";

const optional = z.preprocess((v) => (v === "" ? undefined : v), z.string().optional());

const envSchema = z.object({
  PORT: z.coerce.number().int().default(8080),
  DATABASE_PATH: z.string().default("./relay.db"),
  RULES_PATH: z.string().default("./rules.json"),
  WEBHOOK_TOKEN: z.string().min(24, "use a long random token"),
  // Safe by default: nothing leaves the process until this is set to "false".
  DRY_RUN: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  TEST_EMAIL_PATTERN: optional,
  FLUSH_INTERVAL_MS: z.coerce.number().int().positive().default(5_000),

  GOOGLE_ADS_API_VERSION: z.string().default("v24"),
  GOOGLE_ADS_CUSTOMER_ID: optional,
  GOOGLE_ADS_LOGIN_CUSTOMER_ID: optional,
  GOOGLE_ADS_DEVELOPER_TOKEN: optional,
  GOOGLE_OAUTH_CLIENT_ID: optional,
  GOOGLE_OAUTH_CLIENT_SECRET: optional,
  GOOGLE_OAUTH_REFRESH_TOKEN: optional,

  META_API_VERSION: z.string().default("v25.0"),
  META_PIXEL_ID: optional,
  META_ACCESS_TOKEN: optional,
  META_TEST_EVENT_CODE: optional,
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${lines.join("\n")}`);
  }
  return parsed.data;
}
