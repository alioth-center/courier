import type { NormalizedPingEvent, NormalizedPrEvent, NormalizedReleaseEvent } from "./providers";
import { type BindingRow, buildWebhookUrl, type Provider } from "./utils";

type CardTemplate = "blue" | "green" | "orange" | "red" | "purple" | "grey";
type Card = Record<string, unknown>;
type BindingSummary = Pick<BindingRow, "provider" | "repo_host" | "repo_display_name">;

const escapeLarkMd = (s: string): string => s.replace(/</g, "&lt;").replace(/>/g, "&gt;");
const providerLabel = (p: Provider): string => (p === "github" ? "GitHub" : "Gitea");
const trunc = (s: string, max: number): string => {
  const cs = [...s.trim()];
  return cs.length > max ? `${cs.slice(0, max).join("")}…` : cs.join("");
};
const clip = (s: string, max: number): string => escapeLarkMd(trunc(s, max));

const makeCard = (title: string, template: CardTemplate, elements: Card[]): Card => ({
  header: { title: { tag: "plain_text", content: trunc(title, 100) }, template },
  elements,
});
const mdDiv = (content: string): Card => ({ tag: "div", text: { tag: "lark_md", content } });

function buildEventCard(opts: { header: string; template: CardTemplate; heading: string; meta: string[]; action: { label: string; url: string } }): Card {
  const elements: Card[] = [mdDiv(`**${clip(opts.heading, 150)}**`), mdDiv(opts.meta.join("\n"))];
  if (opts.action.url) {
    elements.push({
      tag: "action",
      actions: [{ tag: "button", text: { tag: "plain_text", content: opts.action.label }, type: "primary", url: opts.action.url }],
    });
  }
  return makeCard(opts.header, opts.template, elements);
}

function bindingLines(b: BindingSummary, webhookUrl: string, secret?: string): string[] {
  const lines = [`**来源**：${providerLabel(b.provider)}`, `**实例**：${b.repo_host}`, `**仓库**：${b.repo_display_name}`, `**Webhook URL**：\n${webhookUrl}`];
  if (secret !== undefined) lines.push(`**Webhook Secret**：\n\`${secret}\``);
  return lines;
}

function prActionMeta(event: NormalizedPrEvent): { label: string; template: CardTemplate } {
  switch (event.action) {
    case "opened": return event.draft ? { label: "Draft PR 已创建", template: "grey" } : { label: "PR 已创建", template: "blue" };
    case "reopened": return { label: "PR 已重新打开", template: "blue" };
    case "ready_for_review": return { label: "PR 已就绪", template: "green" };
    case "merged": return { label: "PR 已合并", template: "purple" };
    case "closed": return { label: "PR 已关闭", template: "red" };
  }
}

export function buildPrCard(event: NormalizedPrEvent): Card {
  const { label, template } = prActionMeta(event);
  return buildEventCard({
    header: `[${providerLabel(event.provider)}] ${label} #${event.number}`,
    template,
    heading: event.title,
    meta: [`**仓库**：${clip(event.repo, 100)}`, `**作者**：${clip(event.author, 100)}`, `**分支**：\`${clip(event.headRef, 100)}\` → \`${clip(event.baseRef, 100)}\``],
    action: { label: "查看 PR", url: event.url },
  });
}

export function buildReleaseCard(event: NormalizedReleaseEvent): Card {
  const label = event.prerelease ? "预发布版本" : "新版本发布";
  return buildEventCard({
    header: `[${providerLabel(event.provider)}] ${label} ${event.tagName}`,
    template: event.prerelease ? "orange" : "green",
    heading: event.name.trim() || event.tagName,
    meta: [`**仓库**：${clip(event.repo, 100)}`, `**Tag**：\`${clip(event.tagName, 100)}\``, `**发布者**：${clip(event.author, 100)}`, `**类型**：${event.prerelease ? "Pre-release" : "Release"}`],
    action: { label: "查看 Release", url: event.url },
  });
}

export function buildPingCard(event: NormalizedPingEvent): Card {
  const lines = [`**仓库**：${event.repo}`, `**实例**：${event.host}`, "Webhook 连接验证成功，Courier 已就绪。"];
  if (event.zen?.trim()) lines.push(`> ${clip(event.zen, 200)}`);
  return makeCard(`[${providerLabel(event.provider)}] Webhook 连接成功`, "green", [mdDiv(lines.join("\n"))]);
}

export const buildBindGroupCard = (b: BindingSummary, webhookUrl: string): Card =>
  makeCard(`绑定成功：${b.repo_display_name}`, "green", [
    mdDiv(bindingLines(b, webhookUrl).join("\n")),
    { tag: "hr" },
    mdDiv("**配置提醒**\n- Content-Type 必须选择 `application/json`\n- 勾选事件：`Pull requests`、`Releases`\n- Webhook Secret 已通过私聊发送给发起人，请勿在群聊中泄露。"),
  ]);

export const buildBindSecretDmCard = (b: BindingSummary, webhookUrl: string, secret: string): Card =>
  makeCard(`Webhook Secret：${b.repo_display_name}`, "blue", [
    mdDiv(bindingLines(b, webhookUrl, secret).join("\n")),
    { tag: "hr" },
    mdDiv("**配置步骤**\n1. 在仓库 Webhook 设置中填入上方 URL 与 Secret。\n2. Content-Type 选择 `application/json`。\n3. 勾选 `Pull requests` 与 `Releases` 事件并保存。\n如需重置 Secret，请先在群聊执行 `unbind`，再重新 `bind`。"),
  ]);

export function buildListCard(bindings: BindingRow[], baseUrl: string): Card {
  if (bindings.length === 0) {
    return makeCard("当前群绑定列表（0）", "blue", [mdDiv("当前群尚未绑定任何仓库。\n使用 `@Courier bind github org/repo` 或 `@Courier bind gitea org/repo [host]` 开始绑定。")]);
  }
  const entries = bindings.map((b) => `**${b.repo_display_name}**（${providerLabel(b.provider)} · ${b.repo_host}）\n${buildWebhookUrl(baseUrl, b)}`);
  return makeCard(`当前群绑定列表（${bindings.length}）`, "blue", [mdDiv(entries.join("\n\n"))]);
}

export const buildHelpCard = (): Card =>
  makeCard("Courier 使用说明", "blue", [
    mdDiv([
      "`@Courier bind github org/repo` — 绑定 GitHub 仓库到当前群",
      "`@Courier bind gitea org/repo [host]` — 绑定 Gitea 仓库（省略 `host` 时使用 `DEFAULT_GITEA_HOST`）",
      "`@Courier unbind github org/repo` — 解绑当前群的 GitHub 仓库",
      "`@Courier unbind gitea org/repo [host]` — 解绑当前群的 Gitea 仓库",
      "`@Courier list` — 查看当前群绑定的仓库与 Webhook URL",
      "`@Courier help` — 显示本帮助卡片",
      "",
      "绑定成功后，Webhook Secret 会通过私聊发送给发起人；如需重置 Secret，请先 `unbind` 再 `bind`。",
    ].join("\n")),
  ]);

export const buildNoticeCard = (title: string, content: string, template: "blue" | "green" | "orange" | "red" = "blue"): Card =>
  makeCard(title, template, [mdDiv(escapeLarkMd(content))]);
