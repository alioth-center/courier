import { type Context, Hono } from "hono";
import { buildNoticeCard, buildPingCard, buildPrCard, buildReleaseCard } from "./cards";
import { type FeishuMention, handleCommand, parseCommand } from "./commands";
import { getBotOpenId, replyCard, sendCard } from "./feishu";
import { PROVIDERS } from "./providers";
import { type BindingRow, errMsg, log, type Provider, timingSafeEqualStr } from "./utils";

type AppContext = Context<{ Bindings: Env }>;
interface FeishuEventPayload {
  token?: string; type?: string; challenge?: unknown;
  header?: { token?: string; event_type?: string };
  event?: {
    sender?: { sender_type?: string; sender_id?: { open_id?: string } };
    message?: { message_id?: string; chat_id?: string; chat_type?: string; message_type?: string; content?: string; mentions?: FeishuMention[] };
  };
}

const isJsonObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const app = new Hono<{ Bindings: Env }>();

app.get("/healthz", (c) => c.json({ ok: true, service: "courier" }));

app.post("/feishu/events", async (c) => {
  if (!c.env.FEISHU_VERIFICATION_TOKEN) {
    log("error", "feishu_missing_verification_token");
    return c.json({ ok: false, error: "FEISHU_VERIFICATION_TOKEN is not configured" }, 500);
  }
  let payload: FeishuEventPayload;
  try {
    const parsed: unknown = await c.req.json();
    if (!isJsonObject(parsed)) throw new Error("expected object");
    payload = parsed as FeishuEventPayload;
  } catch {
    return c.json({ ok: false, error: "Invalid JSON payload" }, 400);
  }
  const token = (typeof payload.token === "string" && payload.token) || (typeof payload.header?.token === "string" ? payload.header.token : "");
  if (!(await timingSafeEqualStr(token, c.env.FEISHU_VERIFICATION_TOKEN))) {
    return c.json({ ok: false, error: "Invalid verification token" }, 401);
  }
  if (payload.type === "url_verification") return c.json({ challenge: payload.challenge });

  const sender = payload.event?.sender;
  const msg = payload.event?.message;
  const mentions = Array.isArray(msg?.mentions) ? msg.mentions : [];
  if (payload.header?.event_type !== "im.message.receive_v1" || sender?.sender_type !== "user" || msg?.chat_type !== "group" || msg.message_type !== "text" || mentions.length === 0) {
    return c.json({ code: 0 });
  }
  const messageId = msg.message_id ?? "";
  const chatId = msg.chat_id ?? "";
  const senderOpenId = sender.sender_id?.open_id ?? "";
  if (!messageId || !chatId || !senderOpenId) return c.json({ code: 0 });

  const dedup = await c.env.DB.prepare("INSERT OR IGNORE INTO processed_events (message_id, created_at) VALUES (?, ?)").bind(messageId, Math.floor(Date.now() / 1000)).run();
  if (dedup.meta.changes === 0) return c.json({ code: 0 });

  const requestOrigin = new URL(c.req.url).origin;
  c.executionCtx.waitUntil((async () => {
    let botOpenId: string;
    try {
      botOpenId = await getBotOpenId(c.env);
    } catch (err) {
      log("error", "feishu_bot_info_failed", { messageId, chatId, error: errMsg(err) });
      return;
    }
    if (!mentions.some((m) => m.id?.open_id === botOpenId)) return;
    try {
      const { text = "" } = JSON.parse(msg.content ?? "{}") as { text?: string };
      await handleCommand({ env: c.env, chatId, messageId, senderOpenId, requestOrigin }, parseCommand(text, mentions));
    } catch (err) {
      log("error", "feishu_command_failed", { messageId, chatId, error: errMsg(err) });
      try {
        await replyCard(c.env, messageId, buildNoticeCard("处理失败", "命令执行遇到异常，请稍后重试。", "red"));
      } catch (replyErr) {
        log("error", "feishu_error_reply_failed", { messageId, error: errMsg(replyErr) });
      }
    }
  })());
  return c.json({ code: 0 });
});

async function handleWebhook(c: AppContext, provider: Provider, rawHost: string, rawRepo: string): Promise<Response> {
  const host = rawHost.toLowerCase();
  const repo = rawRepo.toLowerCase();
  const binding = await c.env.DB.prepare("SELECT * FROM bindings WHERE provider = ? AND repo_host = ? AND repo_full_name = ?").bind(provider, host, repo).first<BindingRow>();
  if (!binding) return c.json({ ok: false, error: "Binding not found" }, 404);

  const adapter = PROVIDERS[provider];
  const rawBody = await c.req.arrayBuffer();
  if (!(await adapter.verify(c.req.raw.headers, rawBody, binding.webhook_secret))) {
    log("info", "webhook_invalid_signature", { provider, host, repo });
    return c.json({ ok: false, error: "Invalid signature" }, 401);
  }
  let payload: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(rawBody));
    if (!isJsonObject(parsed)) throw new Error("expected object");
    payload = parsed;
  } catch {
    log("error", "webhook_invalid_json", { provider, host, repo, contentType: c.req.header("content-type") ?? "" });
    return c.json({ ok: false, error: "Invalid JSON payload" }, 400);
  }
  const event = adapter.parse(c.req.raw.headers, payload);
  if (event.kind === "ignored") return c.json({ ok: true, ignored: true });

  const withRepo = { ...event, repo: event.repo || binding.repo_display_name };
  let card: Record<string, unknown>;
  if (withRepo.kind === "ping") card = buildPingCard(withRepo);
  else if (withRepo.kind === "pull_request") card = buildPrCard(withRepo);
  else card = buildReleaseCard(withRepo);

  try {
    await sendCard(c.env, "chat_id", binding.chat_id, card);
    return c.json({ ok: true });
  } catch (err) {
    log("error", "webhook_feishu_send_failed", { provider, host, repo, error: errMsg(err) });
    return c.json({ ok: false, error: "Failed to deliver notification to Feishu" }, 502);
  }
}

app.post("/webhooks/github/:owner/:repo", (c) => handleWebhook(c, "github", "github.com", `${c.req.param("owner")}/${c.req.param("repo")}`));
app.post("/webhooks/gitea/:host/:owner/:repo", (c) => handleWebhook(c, "gitea", c.req.param("host"), `${c.req.param("owner")}/${c.req.param("repo")}`));

app.onError((err, c) => {
  log("error", "unhandled_error", { method: c.req.method, path: new URL(c.req.url).pathname, error: errMsg(err) });
  return c.json({ ok: false, error: "Internal server error" }, 500);
});

export default app;
