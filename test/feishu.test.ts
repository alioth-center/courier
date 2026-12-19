import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { feishuBaseUrl, getBotOpenId, resetFeishuCache, sendCard } from "../src/feishu";
import { buildMessageEvent, mockFeishuFetch, parseCard, postJson, resetDb } from "./helpers";

const EVENTS_URL = "https://courier.example.com/feishu/events";
const TOKEN_PATH = "/open-apis/auth/v3/tenant_access_token/internal";
const MSG_PATH = "/open-apis/im/v1/messages?receive_id_type=chat_id";

describe("feishu route and client", () => {
  let mock: { restore: () => void } | undefined;
  beforeEach(() => resetDb());
  afterEach(() => { mock?.restore(); mock = undefined; });

  it.each([
    ["missing token", { type: "url_verification", challenge: "c", token: "any" }, { FEISHU_VERIFICATION_TOKEN: "" }, 500, { ok: false }],
    ["invalid token", { type: "url_verification", challenge: "c", token: "wrong" }, {}, 401, { ok: false }],
    ["invalid JSON", "{not-json", {}, 400, { ok: false }],
    ["url_verification", { type: "url_verification", challenge: "chal_42", token: "test_verify_token" }, {}, 200, { challenge: "chal_42" }],
  ])("handles %s", async (_label, body, envOverrides, status, expected) => {
    const res = await postJson(EVENTS_URL, body, envOverrides);
    expect(res.status).toBe(status);
    await expect(res.json()).resolves.toMatchObject(expected);
  });

  it.each([
    ["top-level v1 token", { messageId: "om_v1", token: "wrong", topLevelToken: "test_verify_token" }],
    ["header.token fallback", { messageId: "om_v2", token: "test_verify_token", topLevelToken: "" }],
  ])("accepts %s", async (_label, opts) => {
    const feishu = mockFeishuFetch();
    mock = feishu;
    expect((await postJson(EVENTS_URL, buildMessageEvent({ text: "@_user_1 help", ...opts }))).status).toBe(200);
    expect(feishu.calls.filter((c) => c.path.endsWith("/reply"))).toHaveLength(1);
  });

  it.each([
    ["p2p", { messageId: "om_p2p", chatType: "p2p" }],
    ["non-text", { messageId: "om_img", messageType: "image" }],
  ])("ignores %s events without API calls", async (_label, overrides) => {
    const feishu = mockFeishuFetch();
    mock = feishu;
    expect((await postJson(EVENTS_URL, buildMessageEvent({ text: "@_user_1 help", ...overrides }))).status).toBe(200);
    expect(feishu.calls).toHaveLength(0);
  });

  it("caches tenant_access_token and botOpenId in memory", async () => {
    const feishu = mockFeishuFetch();
    mock = feishu;
    expect(await getBotOpenId(env)).toBe("ou_bot_courier");
    expect(await getBotOpenId(env)).toBe("ou_bot_courier");
    expect(feishu.calls.filter((c) => c.path === TOKEN_PATH)).toHaveLength(1);
    expect(feishu.calls.filter((c) => c.path === "/open-apis/bot/v3/info")).toHaveLength(1);
  });

  it.each([
    ["HTTP 401", () => Response.json({ code: 0, msg: "unauthorized" }, { status: 401 })],
    ["code 99991663", () => Response.json({ code: 99991663, msg: "expired" }, { status: 200 })],
  ])("clears cached token and retries once on %s", async (_label, errResp) => {
    let msgCount = 0;
    const feishu = mockFeishuFetch({ onMessage: () => (++msgCount === 2 ? errResp() : undefined) });
    mock = feishu;
    await sendCard(env, "chat_id", "oc_1", {});
    await sendCard(env, "chat_id", "oc_1", {});
    expect(feishu.calls.filter((c) => c.path === TOKEN_PATH)).toHaveLength(2);
    expect(feishu.calls.filter((c) => c.path === MSG_PATH).map((c) => c.headers.get("Authorization"))).toEqual([
      "Bearer t-test-1", "Bearer t-test-1", "Bearer t-test-2",
    ]);
  });

  it("stops after refreshing once when 401 persists", async () => {
    const feishu = mockFeishuFetch({ onMessage: () => Response.json({ code: 0, msg: "unauthorized" }, { status: 401 }) });
    mock = feishu;
    await expect(sendCard(env, "chat_id", "oc_1", {})).rejects.toThrow(/401/);
    expect(feishu.calls.filter((c) => c.path === TOKEN_PATH)).toHaveLength(2);
    expect(feishu.calls.filter((c) => c.path === MSG_PATH)).toHaveLength(2);
  });

  it("ignores non-bot mentions, deduplicates message_id, and handles waitUntil errors", async () => {
    let feishu = mockFeishuFetch();
    mock = feishu;
    await postJson(EVENTS_URL, buildMessageEvent({ messageId: "om_other", text: "@_user_1 help", mentions: [{ key: "@_user_1", id: { open_id: "ou_other" } }] }));
    expect(feishu.calls.filter((c) => c.path.startsWith("/open-apis/im/v1/messages"))).toHaveLength(0);
    const dup = buildMessageEvent({ messageId: "om_dup", text: "@_user_1 help" });
    await postJson(EVENTS_URL, dup);
    await postJson(EVENTS_URL, dup);
    expect(feishu.calls.filter((c) => c.path === "/open-apis/im/v1/messages/om_dup/reply")).toHaveLength(1);
    feishu.restore();

    resetFeishuCache();
    feishu = mockFeishuFetch({ onBotInfo: () => Response.json({ code: 500, msg: "upstream" }, { status: 500 }) });
    mock = feishu;
    await postJson(EVENTS_URL, buildMessageEvent({ messageId: "om_bot_fail", text: "@_user_1 list" }));
    expect(feishu.calls.filter((c) => c.path.startsWith("/open-apis/im/v1/messages"))).toHaveLength(0);
    feishu.restore();

    resetFeishuCache();
    let tries = 0;
    feishu = mockFeishuFetch({ onReply: () => (++tries === 1 ? Response.json({ code: 500, msg: "fail" }, { status: 500 }) : undefined) });
    mock = feishu;
    await postJson(EVENTS_URL, buildMessageEvent({ messageId: "om_fail", text: "@_user_1 list" }));
    const replies = feishu.calls.filter((c) => c.path === "/open-apis/im/v1/messages/om_fail/reply");
    expect(replies).toHaveLength(2);
    expect(parseCard(replies[1]).header).toMatchObject({ template: "red", title: { content: "处理失败" } });
  });

  it("resolves default and overridden FEISHU_API_BASE_URL", () => {
    expect(feishuBaseUrl(env)).toBe("https://open.feishu.cn");
    expect(feishuBaseUrl({ ...env, FEISHU_API_BASE_URL: "https://open.larksuite.com///" })).toBe("https://open.larksuite.com");
  });
});
