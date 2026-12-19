import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { expect, vi } from "vitest";
import type { FeishuMention } from "../src/commands";
import { resetFeishuCache } from "../src/feishu";
import worker from "../src/index";
import { hmacSha256Hex } from "../src/utils";

export interface FeishuCardElement {
  tag: string;
  content?: string;
  text_size?: string;
  text?: { tag: string; content: string };
  type?: string;
  behaviors?: Array<{ type: string; default_url?: string }>;
}
export interface FeishuCard {
  schema: string;
  config: { update_multi: boolean; width_mode?: string; summary?: { content: string } };
  header: {
    title: { tag: string; content: string };
    subtitle?: { tag: string; content: string };
    text_tag_list?: Array<{ tag: string; text: { tag: string; content: string }; color: string }>;
    template: string;
    padding?: string;
  };
  body: {
    direction?: string;
    padding?: string;
    vertical_spacing?: string;
    elements: FeishuCardElement[];
  };
}
export function assertValidCardV2(card: FeishuCard): void {
  expect(card.schema).toBe("2.0");
  expect(card.config?.update_multi).toBe(true);
  expect(Array.isArray(card.body?.elements)).toBe(true);
  expect((card as unknown as Record<string, unknown>).elements).toBeUndefined();
  const raw = JSON.stringify(card);
  expect(raw).not.toContain('"tag":"lark_md"');
  expect(raw).not.toContain('"tag":"action"');
}
export interface FeishuCall {
  method: string; url: string; path: string; headers: Headers; body: Record<string, unknown> | null;
}
export interface FeishuMockOptions {
  botOpenId?: string; tokenValue?: string; tokenExpire?: number;
  onBotInfo?: (call: FeishuCall) => Response | void;
  onMessage?: (call: FeishuCall) => Response | void;
  onReply?: (call: FeishuCall) => Response | void;
  onToken?: (call: FeishuCall) => Response | void;
}

export function mockFeishuFetch(options: FeishuMockOptions = {}) {
  const calls: FeishuCall[] = [];
  const botOpenId = options.botOpenId ?? "ou_bot_courier";
  let tokenCount = 0;

  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const raw = req.body ? await req.text() : "";
    const call: FeishuCall = {
      method: req.method, url: req.url, path: `${url.pathname}${url.search}`,
      headers: req.headers, body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null,
    };
    calls.push(call);
    if (url.pathname === "/open-apis/auth/v3/tenant_access_token/internal") {
      return options.onToken?.(call) ?? Response.json({
        code: 0, msg: "ok", tenant_access_token: options.tokenValue ?? `t-test-${++tokenCount}`, expire: options.tokenExpire ?? 7200,
      });
    }
    if (url.pathname === "/open-apis/bot/v3/info") {
      return options.onBotInfo?.(call) ?? Response.json({ code: 0, msg: "ok", bot: { open_id: botOpenId, app_name: "Courier" } });
    }
    if (url.pathname === "/open-apis/im/v1/messages") {
      return options.onMessage?.(call) ?? Response.json({ code: 0, msg: "ok", data: { message_id: "om_sent_1" } });
    }
    if (/^\/open-apis\/im\/v1\/messages\/[^/]+\/reply$/.test(url.pathname)) {
      return options.onReply?.(call) ?? Response.json({ code: 0, msg: "ok", data: { message_id: "om_reply_1" } });
    }
    return new Response(`Unexpected fetch: ${req.method} ${req.url}`, { status: 500 });
  });
  return { calls, restore: () => spy.mockRestore() };
}

export const parseCard = (call: FeishuCall): FeishuCard => JSON.parse(String(call.body?.content ?? "{}")) as FeishuCard;

export function buildMessageEvent(options: {
  text: string; messageId?: string; chatId?: string; chatType?: string; messageType?: string;
  senderOpenId?: string; senderType?: string; token?: string; topLevelToken?: string; mentions?: FeishuMention[];
}): Record<string, unknown> {
  const messageId = options.messageId ?? "om_msg_1";
  const payload: Record<string, unknown> = {
    schema: "2.0",
    header: { event_id: `ev_${messageId}`, event_type: "im.message.receive_v1", token: options.token ?? env.FEISHU_VERIFICATION_TOKEN },
    event: {
      sender: { sender_type: options.senderType ?? "user", sender_id: { open_id: options.senderOpenId ?? "ou_user_1" } },
      message: {
        message_id: messageId, chat_id: options.chatId ?? "oc_chat_1", chat_type: options.chatType ?? "group",
        message_type: options.messageType ?? "text", content: JSON.stringify({ text: options.text }),
        mentions: options.mentions ?? [{ key: "@_user_1", id: { open_id: "ou_bot_courier" }, name: "Courier" }],
      },
    },
  };
  if (options.topLevelToken !== undefined) payload.token = options.topLevelToken;
  return payload;
}

export async function dispatchWorker(request: Request, envOverrides: Partial<Env> = {}): Promise<Response> {
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, { ...env, ...envOverrides }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

export const postJson = (url: string, body: unknown, envOverrides: Partial<Env> = {}): Promise<Response> =>
  dispatchWorker(new Request(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }), envOverrides);

export const signPayload = (secret: string, body: string): Promise<string> =>
  hmacSha256Hex(secret, new TextEncoder().encode(body));

export async function resetDb(): Promise<void> {
  resetFeishuCache();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM bindings"),
    env.DB.prepare("DELETE FROM processed_events"),
  ]);
}
