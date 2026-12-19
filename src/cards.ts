import type { NormalizedPingEvent, NormalizedPrEvent, NormalizedReleaseEvent } from "./providers";
import { type BindingRow, buildWebhookUrl, type Provider } from "./utils";

type CardTemplate = "blue" | "green" | "orange" | "red" | "purple" | "grey";
type TagColor = "neutral" | "blue" | "green" | "orange" | "red" | "purple";
type HeaderTag = { label: string; color: TagColor };
type Card = Record<string, unknown>;
type BindingSummary = Pick<BindingRow, "provider" | "repo_host" | "repo_display_name">;

const escapeMd = (s: string): string => s.replace(/</g, "&lt;").replace(/>/g, "&gt;");
const providerLabel = (p: Provider): string => (p === "github" ? "GitHub" : "Gitea");
const oneLine = (s: string): string => s.replace(/[\r\n]+/g, " ").trim();
const trunc = (s: string, max: number): string => {
  const cs = [...s.trim()];
  return cs.length > max ? `${cs.slice(0, max).join("")}…` : cs.join("");
};
const clip = (s: string, max: number): string => escapeMd(trunc(oneLine(s), max));
const grey = (s: string): string => `<font color='grey'>${s}</font>`;

const md = (content: string, textSize?: "heading" | "notation"): Card => ({
  tag: "markdown",
  content,
  ...(textSize ? { text_size: textSize } : {}),
});

const linkButton = (label: string, url: string): Card => ({
  tag: "button",
  text: { tag: "plain_text", content: label },
  type: "primary_filled",
  behaviors: [{ type: "open_url", default_url: url }],
});

function makeCard(opts: {
  title: string;
  subtitle?: string;
  tags?: HeaderTag[];
  template: CardTemplate;
  summary?: string;
  elements: Card[];
}): Card {
  const header: Card = {
    title: { tag: "plain_text", content: trunc(oneLine(opts.title), 100) },
    template: opts.template,
  };
  if (opts.subtitle) {
    header.subtitle = { tag: "plain_text", content: trunc(oneLine(opts.subtitle), 100) };
  }
  if (opts.tags?.length) {
    header.text_tag_list = opts.tags.map((t) => ({
      tag: "text_tag",
      text: { tag: "plain_text", content: t.label },
      color: t.color,
    }));
  }
  const card: Card = { schema: "2.0", header, body: { elements: opts.elements } };
  const summary = opts.summary ?? (opts.subtitle ? `${opts.title} · ${opts.subtitle}` : "");
  if (summary) card.config = { summary: { content: trunc(oneLine(summary), 100) } };
  return card;
}

function prActionMeta(event: NormalizedPrEvent): { label: string; template: CardTemplate } {
  switch (event.action) {
    case "opened":
      return event.draft
        ? { label: "Draft PR 已创建", template: "grey" }
        : { label: "PR 已创建", template: "blue" };
    case "reopened": return { label: "PR 已重新打开", template: "blue" };
    case "ready_for_review": return { label: "PR 已就绪", template: "green" };
    case "merged": return { label: "PR 已合并", template: "purple" };
    case "closed": return { label: "PR 已关闭", template: "red" };
  }
}

export function buildPrCard(event: NormalizedPrEvent): Card {
  const { label, template } = prActionMeta(event);
  const elements: Card[] = [
    md(`**${clip(event.title, 150)}**`, "heading"),
    md(`${grey("作者：")}${clip(event.author, 100)}\n${grey("分支：")}\`${clip(event.headRef, 100)}\` → \`${clip(event.baseRef, 100)}\``),
  ];
  if (event.url) elements.push(linkButton("查看 PR", event.url));
  return makeCard({
    title: `${label} #${event.number}`,
    subtitle: event.repo,
    tags: [{ label: providerLabel(event.provider), color: "neutral" }],
    template,
    summary: `${label} #${event.number} · ${event.repo} · ${event.title}`,
    elements,
  });
}

export function buildReleaseCard(event: NormalizedReleaseEvent): Card {
  const label = event.prerelease ? "预发布版本" : "新版本发布";
  const template: CardTemplate = event.prerelease ? "orange" : "green";
  const elements: Card[] = [
    md(`**${clip(event.name.trim() || event.tagName, 150)}**`, "heading"),
    md(`${grey("发布者：")}${clip(event.author, 100)}`),
  ];
  if (event.url) elements.push(linkButton("查看 Release", event.url));
  return makeCard({
    title: `${label} ${event.tagName}`,
    subtitle: event.repo,
    tags: [
      { label: providerLabel(event.provider), color: "neutral" },
      { label: event.prerelease ? "Pre-release" : "Release", color: template },
    ],
    template,
    elements,
  });
}

export function buildPingCard(event: NormalizedPingEvent): Card {
  const elements: Card[] = [
    md(`Webhook 连接验证成功，Courier 已就绪。\n${grey("实例：")}\`${event.host}\``),
  ];
  if (event.zen?.trim()) elements.push(md(`> ${clip(event.zen, 200)}`));
  return makeCard({
    title: "Webhook 连接成功",
    subtitle: event.repo,
    tags: [{ label: providerLabel(event.provider), color: "neutral" }],
    template: "green",
    elements,
  });
}

export const buildBindGroupCard = (b: BindingSummary, webhookUrl: string): Card =>
  makeCard({
    title: "绑定成功",
    subtitle: b.repo_display_name,
    tags: [{ label: providerLabel(b.provider), color: "neutral" }],
    template: "green",
    elements: [
      md(`${grey("实例：")}\`${b.repo_host}\``),
      md(`**Webhook URL**\n\`\`\`\n${webhookUrl}\n\`\`\``),
      { tag: "hr" },
      md("**配置提醒**\n\n- Content-Type 选择 `application/json`\n- 勾选 `Pull requests` 与 `Releases` 事件"),
      md("Webhook Secret 已通过私聊发送给发起人，请勿在群聊中泄露。", "notation"),
    ],
  });

export const buildBindSecretDmCard = (b: BindingSummary, webhookUrl: string, secret: string): Card =>
  makeCard({
    title: "Webhook Secret",
    subtitle: b.repo_display_name,
    tags: [{ label: providerLabel(b.provider), color: "neutral" }],
    template: "blue",
    elements: [
      md(`${grey("实例：")}\`${b.repo_host}\``),
      md(`**Webhook URL**\n\`\`\`\n${webhookUrl}\n\`\`\``),
      md(`**Webhook Secret**\n\`\`\`\n${secret}\n\`\`\``),
      { tag: "hr" },
      md([
        "**配置步骤**",
        "",
        "1. 在仓库 Webhook 设置中填入上方 URL 与 Secret。",
        "2. Content-Type 选择 `application/json`。",
        "3. 勾选 `Pull requests` 与 `Releases` 事件并保存。",
      ].join("\n")),
      md("如需重置 Secret，请先在群聊执行 `unbind`，再重新 `bind`。", "notation"),
    ],
  });

export const buildAlreadyBoundCard = (b: BindingSummary, webhookUrl: string): Card =>
  makeCard({
    title: "仓库已绑定",
    subtitle: b.repo_display_name,
    tags: [{ label: providerLabel(b.provider), color: "neutral" }],
    template: "blue",
    elements: [
      md(`当前群聊已绑定 **${b.repo_display_name}**。`),
      md(`**Webhook URL**\n\`\`\`\n${webhookUrl}\n\`\`\``),
      { tag: "hr" },
      md("如需重置 Webhook Secret，请先执行 `unbind` 后再重新 `bind`。", "notation"),
    ],
  });

export function buildListCard(bindings: BindingRow[], baseUrl: string): Card {
  const color: TagColor = bindings.length ? "blue" : "neutral";
  const tags: HeaderTag[] = [{ label: `${bindings.length} 个仓库`, color }];
  if (bindings.length === 0) {
    return makeCard({
      title: "当前群绑定列表",
      template: "blue",
      tags,
      elements: [
        md("当前群尚未绑定任何仓库。\n\n- `@Courier bind github org/repo`\n- `@Courier bind gitea org/repo [host]`"),
      ],
    });
  }
  const elements: Card[] = [];
  bindings.forEach((b, i) => {
    if (i > 0) elements.push({ tag: "hr" });
    elements.push(md([
      `**${b.repo_display_name}** <text_tag color='neutral'>${providerLabel(b.provider)}</text_tag>`,
      `${grey("实例：")}\`${b.repo_host}\``,
      "```",
      buildWebhookUrl(baseUrl, b),
      "```",
    ].join("\n")));
  });
  return makeCard({ title: "当前群绑定列表", template: "blue", tags, elements });
}

export const buildHelpCard = (): Card =>
  makeCard({
    title: "Courier 使用说明",
    subtitle: "在飞书群聊中管理 GitHub / Gitea 仓库通知",
    template: "blue",
    elements: [
      md([
        "**仓库绑定**",
        "",
        "- `@Courier bind github org/repo` — 绑定 GitHub 仓库到当前群",
        "- `@Courier bind gitea org/repo [host]` — 绑定 Gitea 仓库（省略 `host` 取 `DEFAULT_GITEA_HOST`）",
        "- `@Courier unbind github org/repo` — 解绑当前群的 GitHub 仓库",
        "- `@Courier unbind gitea org/repo [host]` — 解绑当前群的 Gitea 仓库",
        "",
        "**查询与帮助**",
        "",
        "- `@Courier list` — 查看当前群绑定的仓库与 Webhook URL",
        "- `@Courier help` — 显示本帮助卡片",
      ].join("\n")),
      { tag: "hr" },
      md("绑定成功后，Webhook Secret 会通过私聊发送给发起人；如需重置 Secret，请先 `unbind` 再 `bind`。", "notation"),
    ],
  });

export const buildNoticeCard = (
  title: string,
  content: string,
  template: "blue" | "green" | "orange" | "red" = "blue",
  hint?: string,
): Card =>
  makeCard({
    title,
    template,
    elements: hint
      ? [md(escapeMd(content)), { tag: "hr" }, md(hint, "notation")]
      : [md(escapeMd(content))],
  });
