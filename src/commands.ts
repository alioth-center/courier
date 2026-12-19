import { buildAlreadyBoundCard, buildBindGroupCard, buildBindSecretDmCard, buildHelpCard, buildListCard, buildNoticeCard } from "./cards";
import { replyCard, sendCard } from "./feishu";
import { type BindingRow, buildWebhookUrl, errMsg, log, normalizeHost, normalizeRepo, type Provider, randomHex } from "./utils";

export interface FeishuMention { key?: string; id?: { open_id?: string }; name?: string }
export type ParsedCommand =
  | { type: "help" }
  | { type: "list" }
  | { type: "bind" | "unbind"; providerRaw: string; repoRaw: string; hostRaw?: string }
  | { type: "invalid"; reason: string };
export interface CommandContext { env: Env; chatId: string; messageId: string; senderOpenId: string; requestOrigin: string }

export function parseCommand(rawText: string, mentions: FeishuMention[] = []): ParsedCommand {
  let cleaned = rawText;
  for (const m of mentions) {
    if (m.key) cleaned = cleaned.replaceAll(m.key, " ");
  }
  const tokens = cleaned.replace(/@_user_\d+/g, " ").trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { type: "help" };
  const action = tokens[0].toLowerCase();
  if (action === "help" || action === "list") return { type: action };
  if (action === "bind" || action === "unbind") {
    const args = tokens.slice(1);
    if (args.length < 2 || args.length > 3) return { type: "invalid", reason: `${action} 命令格式：${action} <github|gitea> <org/repo> [host]` };
    return { type: action, providerRaw: args[0], repoRaw: args[1], hostRaw: args[2] };
  }
  return { type: "invalid", reason: `未知命令：${tokens[0]}` };
}

function resolveTarget(env: Env, providerRaw: string, repoRaw: string, hostRaw?: string):
  | { ok: true; provider: Provider; repo: { fullName: string; displayName: string }; repoHost: string }
  | { ok: false; reason: string } {
  const p = providerRaw.trim().toLowerCase();
  if (p !== "github" && p !== "gitea") return { ok: false, reason: "仅支持 github 或 gitea" };
  const repo = normalizeRepo(repoRaw);
  if (!repo) return { ok: false, reason: "仓库格式应为 org/repo" };
  if (p === "github") {
    return hostRaw !== undefined ? { ok: false, reason: "GitHub 绑定不需要传入 host" } : { ok: true, provider: p, repo, repoHost: "github.com" };
  }
  const repoHost = normalizeHost(hostRaw ?? env.DEFAULT_GITEA_HOST ?? "");
  return repoHost ? { ok: true, provider: p, repo, repoHost } : { ok: false, reason: "Gitea 绑定必须提供实例域名 [host]，或在环境变量中配置 DEFAULT_GITEA_HOST" };
}

export async function handleCommand(ctx: CommandContext, command: ParsedCommand): Promise<void> {
  const baseUrl = ctx.requestOrigin;
  const notice = (title: string, content: string, template: "blue" | "green" | "orange" | "red", hint?: string) =>
    replyCard(ctx.env, ctx.messageId, buildNoticeCard(title, content, template, hint));
  const helpHint = "发送 `@Courier help` 查看用法。";

  if (command.type === "help") { await replyCard(ctx.env, ctx.messageId, buildHelpCard()); return; }
  if (command.type === "invalid") { await notice("命令格式有误", command.reason, "orange", helpHint); return; }
  if (command.type === "list") {
    const { results } = await ctx.env.DB.prepare("SELECT * FROM bindings WHERE chat_id = ? ORDER BY provider, repo_host, repo_full_name").bind(ctx.chatId).all<BindingRow>();
    await replyCard(ctx.env, ctx.messageId, buildListCard(results, baseUrl));
    return;
  }

  const target = resolveTarget(ctx.env, command.providerRaw, command.repoRaw, command.hostRaw);
  if (!target.ok) { await notice("命令格式有误", target.reason, "orange", helpHint); return; }
  const { provider, repo, repoHost } = target;

  if (command.type === "unbind") {
    const res = await ctx.env.DB.prepare("DELETE FROM bindings WHERE chat_id = ? AND provider = ? AND repo_host = ? AND repo_full_name = ?").bind(ctx.chatId, provider, repoHost, repo.fullName).run();
    if (res.meta.changes > 0) await notice("解绑成功", `已解绑 ${repo.displayName}，原 Webhook 地址已失效。`, "green");
    else await notice("未找到绑定", `当前群聊未绑定 ${repo.displayName}。`, "orange");
    return;
  }

  const id = crypto.randomUUID();
  const webhookSecret = randomHex(32);
  try {
    await ctx.env.DB
      .prepare("INSERT INTO bindings (id, provider, repo_host, repo_full_name, repo_display_name, chat_id, webhook_secret, created_by_open_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, provider, repoHost, repo.fullName, repo.displayName, ctx.chatId, webhookSecret, ctx.senderOpenId)
      .run();
  } catch (err) {
    const msg = errMsg(err);
    if (!msg.includes("UNIQUE constraint failed") && !msg.includes("SQLITE_CONSTRAINT_UNIQUE")) throw err;
    const existing = await ctx.env.DB.prepare("SELECT * FROM bindings WHERE provider = ? AND repo_host = ? AND repo_full_name = ?").bind(provider, repoHost, repo.fullName).first<BindingRow>();
    if (existing?.chat_id === ctx.chatId) {
      await replyCard(ctx.env, ctx.messageId, buildAlreadyBoundCard(existing, buildWebhookUrl(baseUrl, existing)));
    } else {
      await notice("仓库已被绑定", "该仓库已被其他群聊绑定。", "orange", "请先在原群聊执行 `unbind` 后再绑定。");
    }
    return;
  }

  const summary = { provider, repo_host: repoHost, repo_display_name: repo.displayName };
  const webhookUrl = buildWebhookUrl(baseUrl, { provider, repo_host: repoHost, repo_full_name: repo.fullName });
  try {
    await sendCard(ctx.env, "open_id", ctx.senderOpenId, buildBindSecretDmCard(summary, webhookUrl, webhookSecret));
  } catch (err) {
    await ctx.env.DB.prepare("DELETE FROM bindings WHERE id = ?").bind(id).run();
    log("error", "bind_secret_dm_failed", { provider, repoHost, repoFullName: repo.fullName, chatId: ctx.chatId, error: errMsg(err) });
    await notice("绑定已回滚", "无法通过私聊发送 Webhook Secret，绑定已自动取消。请确认你处于机器人可用范围内，然后重试。", "red");
    return;
  }
  await replyCard(ctx.env, ctx.messageId, buildBindGroupCard(summary, webhookUrl));
}
