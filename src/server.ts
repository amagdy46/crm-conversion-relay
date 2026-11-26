import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { parseHighLevel } from "./highlevel.ts";
import type { Outbox } from "./outbox.ts";
import { accept, type Logger } from "./relay.ts";
import type { Rules } from "./rules.ts";

export interface ServerDeps {
  rules: Rules;
  outbox: Outbox;
  log: Logger;
  webhookToken: string;
  testEmailPattern?: RegExp;
  now?: () => Date;
}

const MAX_BODY_BYTES = 64 * 1024;

export function createRelayServer(deps: ServerDeps): Server {
  const now = deps.now ?? (() => new Date());

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (req.method === "GET" && url.pathname === "/healthz") return json(res, 200, { ok: true });
    if (req.method !== "POST" || url.pathname !== "/webhooks/highlevel") {
      return json(res, 404, { error: "not found" });
    }

    // Header if the workflow action can set one, query string otherwise.
    const token = req.headers["x-relay-token"] ?? url.searchParams.get("token") ?? "";
    if (!safeEqual(String(token), deps.webhookToken)) return json(res, 401, { error: "bad token" });

    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch (err) {
      return json(res, 400, { error: err instanceof BodyTooLarge ? "body too large" : "invalid JSON" });
    }

    const parsed = parseHighLevel(body, { now: now(), testEmailPattern: deps.testEmailPattern });
    if (!parsed.ok) {
      // 400 so the bad payload shows up in the workflow's execution log;
      // retrying the same body would not help.
      deps.log.warn("rejected webhook", { error: parsed.error });
      return json(res, 400, { error: parsed.error });
    }

    const outcome = accept(parsed.event, { rules: deps.rules, outbox: deps.outbox, now: now() });
    deps.log.info("webhook", { opportunityId: parsed.event.opportunityId, stage: parsed.event.stage, ...outcome });
    return json(res, outcome.action === "accepted" ? 202 : 200, outcome);
  });
}

class BodyTooLarge extends Error {}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new BodyTooLarge();
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}
