import { log } from "./utils";

const TOKEN_EXPIRED_CODE = 99991663;
const TOKEN_MARGIN_MS = 300_000;
const TOKEN_PATH = "/open-apis/auth/v3/tenant_access_token/internal";

let tokenCache: { token: string; exp: number } | undefined;
let botOpenIdCache: string | undefined;

export function resetFeishuCache(): void {
  tokenCache = undefined;
  botOpenIdCache = undefined;
}

export const feishuBaseUrl = (env: Env): string =>
  (env.FEISHU_API_BASE_URL?.trim() || "https://open.feishu.cn").replace(/\/+$/, "");

interface FeishuResp { code?: number; msg?: string; tenant_access_token?: string; expire?: number; bot?: { open_id?: string } }

async function getToken(env: Env): Promise<string> {
  if (tokenCache && tokenCache.exp > Date.now()) return tokenCache.token;
  const res = await fetch(`${feishuBaseUrl(env)}${TOKEN_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: env.FEISHU_APP_ID, app_secret: env.FEISHU_APP_SECRET }),
  });
  const data = (await res.json().catch(() => null)) as FeishuResp | null;
  if (!res.ok || data?.code !== 0 || !data.tenant_access_token) {
    log("error", "feishu_token_error", { status: res.status, code: data?.code, msg: data?.msg });
    throw new Error(`Feishu API error (${TOKEN_PATH}, status=${res.status}, code=${data?.code}): ${data?.msg ?? "token fetch failed"}`);
  }
  tokenCache = { token: data.tenant_access_token, exp: Date.now() + (data.expire ?? 7200) * 1000 - TOKEN_MARGIN_MS };
  return tokenCache.token;
}

async function feishuRequest(env: Env, method: string, path: string, body?: unknown): Promise<FeishuResp> {
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  const send = async () => {
    const headers: Record<string, string> = { Authorization: `Bearer ${await getToken(env)}` };
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${feishuBaseUrl(env)}${path}`, { method, headers, body: payload });
    return { res, data: (await res.json().catch(() => null)) as FeishuResp | null };
  };

  let { res, data } = await send();
  if (res.status === 401 || data?.code === TOKEN_EXPIRED_CODE) {
    tokenCache = undefined;
    ({ res, data } = await send());
  }
  if (!res.ok || data?.code !== 0) {
    log("error", "feishu_api_error", { path, status: res.status, code: data?.code, msg: data?.msg });
    throw new Error(`Feishu API error (${path}, status=${res.status}, code=${data?.code}): ${data?.msg ?? "request failed"}`);
  }
  return data;
}

export async function getBotOpenId(env: Env): Promise<string> {
  if (botOpenIdCache) return botOpenIdCache;
  const data = await feishuRequest(env, "GET", "/open-apis/bot/v3/info");
  const openId = data.bot?.open_id;
  if (!openId) throw new Error("Feishu API error (/open-apis/bot/v3/info, status=200, code=0): Missing bot.open_id");
  botOpenIdCache = openId;
  return openId;
}

export async function sendCard(env: Env, receiveIdType: "chat_id" | "open_id", receiveId: string, card: Record<string, unknown>): Promise<void> {
  await feishuRequest(env, "POST", `/open-apis/im/v1/messages?receive_id_type=${receiveIdType}`, {
    receive_id: receiveId,
    msg_type: "interactive",
    content: JSON.stringify(card),
  });
}

export async function replyCard(env: Env, messageId: string, card: Record<string, unknown>): Promise<void> {
  await feishuRequest(env, "POST", `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`, {
    msg_type: "interactive",
    content: JSON.stringify(card),
  });
}
