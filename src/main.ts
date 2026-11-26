import { loadConfig } from "./config.ts";
import { googleAccessToken, googleAdsSender } from "./google-ads.ts";
import { metaSender } from "./meta-capi.ts";
import { Outbox } from "./outbox.ts";
import { flush, type Logger, type Senders } from "./relay.ts";
import { loadRules } from "./rules.ts";
import { createRelayServer } from "./server.ts";

const log: Logger = {
  info: (msg, fields) => console.log(JSON.stringify({ level: "info", msg, ...fields })),
  warn: (msg, fields) => console.warn(JSON.stringify({ level: "warn", msg, ...fields })),
};

const config = loadConfig();
const rules = loadRules(config.RULES_PATH);
const outbox = new Outbox(config.DATABASE_PATH);

const senders: Senders = {};
if (
  config.GOOGLE_ADS_CUSTOMER_ID &&
  config.GOOGLE_ADS_DEVELOPER_TOKEN &&
  config.GOOGLE_OAUTH_CLIENT_ID &&
  config.GOOGLE_OAUTH_CLIENT_SECRET &&
  config.GOOGLE_OAUTH_REFRESH_TOKEN
) {
  senders.google_ads = googleAdsSender({
    apiVersion: config.GOOGLE_ADS_API_VERSION,
    customerId: config.GOOGLE_ADS_CUSTOMER_ID.replaceAll("-", ""),
    loginCustomerId: config.GOOGLE_ADS_LOGIN_CUSTOMER_ID?.replaceAll("-", ""),
    developerToken: config.GOOGLE_ADS_DEVELOPER_TOKEN,
    getAccessToken: googleAccessToken({
      clientId: config.GOOGLE_OAUTH_CLIENT_ID,
      clientSecret: config.GOOGLE_OAUTH_CLIENT_SECRET,
      refreshToken: config.GOOGLE_OAUTH_REFRESH_TOKEN,
    }),
  });
}
if (config.META_PIXEL_ID && config.META_ACCESS_TOKEN) {
  senders.meta = metaSender({
    apiVersion: config.META_API_VERSION,
    pixelId: config.META_PIXEL_ID,
    accessToken: config.META_ACCESS_TOKEN,
    testEventCode: config.META_TEST_EVENT_CODE,
  });
}

const server = createRelayServer({
  rules,
  outbox,
  log,
  webhookToken: config.WEBHOOK_TOKEN,
  testEmailPattern: config.TEST_EMAIL_PATTERN ? new RegExp(config.TEST_EMAIL_PATTERN, "i") : undefined,
});

let flushing = false;
const timer = setInterval(async () => {
  if (flushing) return; // one flush at a time, so a slow API cannot cause a double send
  flushing = true;
  try {
    await flush({ outbox, senders, log, now: () => new Date(), dryRun: config.DRY_RUN });
  } finally {
    flushing = false;
  }
}, config.FLUSH_INTERVAL_MS);

server.listen(config.PORT, () =>
  log.info("listening", {
    port: config.PORT,
    dryRun: config.DRY_RUN,
    destinations: Object.keys(senders),
  }),
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    clearInterval(timer);
    server.close(() => {
      outbox.close();
      process.exit(0);
    });
  });
}
