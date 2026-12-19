import type { NormalizedPingEvent, NormalizedPrEvent, NormalizedReleaseEvent } from "./providers";
import { type BindingRow, buildWebhookUrl, type Provider } from "./utils";

type CardTemplate = "blue" | "green" | "orange" | "red" | "purple" | "grey";
type TagColor = "neutral" | "blue" | "green" | "orange" | "red" | "purple";
type HeaderTag = { label: string; color: TagColor };
type Card = Record<string, unknown>;
type BindingSummary = Pick<BindingRow, "provider" | "repo_host" | "repo_display_name">;

const MD_ESC: Record<string, string> = {
  "\\": "&#92;", "<": "&#60;", ">": "&#62;", "`": "&#96;",
  "*": "&#42;", "_": "&#95;", "~": "&#126;", "[": "&#91;", "]": "&#93;",
};
const escapeMd = (s: string): string => s.replace(/[\\<>`*_~[\]]/g, (ch) => MD_ESC[ch]);

const providerLabel = (p: Provider): string => (p === "github" ? "GitHub" : "Gitea");
const oneLine = (s: string): string => s.replace(/[\r\n]+/g, " ").trim();
const trunc = (s: string, max: number): string => {
  const cs = [...s.trim()];
  return cs.length > max ? `${cs.slice(0, max).join("")}…` : cs.join("");
};
const clip = (s: string, max: number): string => escapeMd(trunc(oneLine(s), max));

const inlineCode = (raw: string): string => {
  const clean = trunc(oneLine(raw), 100).replace(/`/g, "'");
  return clean ? `\`${clean}\`` : "-";
};

const muted = (text: string): string =>
  text.replace(/`[^`]+`|[^`]+/g, (part) =>
    part.startsWith("`") || !part.trim() ? part : `<font color='grey'>${part}</font>`,
  );

const md = (content: string, textSize?: "heading" | "notation"): Card => ({
  tag: "markdown",
  content,
  ...(textSize ? { text_size: textSize } : {}),
});

const linkButton = (label: string, url: string): Card => ({
  tag: "button",
  text: { tag: "plain_text", content: label },
  type: "primary_filled",
  size: "medium",
  width: "default",
  margin: "4px 0px 0px 0px",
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
  const subtitle = opts.subtitle ? trunc(oneLine(opts.subtitle), 100) : "";
  return {
    schema: "2.0",
    config: {
      update_multi: true,
      width_mode: "default",
      summary: { content: trunc(oneLine(opts.summary ?? opts.title), 100) },
    },
    header: {
      title: { tag: "plain_text", content: trunc(oneLine(opts.title), 100) },
      ...(subtitle ? { subtitle: { tag: "plain_text", content: subtitle } } : {}),
      ...(opts.tags?.length
        ? {
            text_tag_list: opts.tags.map((t) => ({
              tag: "text_tag",
              text: { tag: "plain_text", content: t.label },
              color: t.color,
            })),
          }
        : {}),
      template: opts.template,
      padding: "12px 12px 12px 12px",
    },
    body: {
      direction: "vertical",
      padding: "12px 12px 12px 12px",
      vertical_spacing: "8px",
      elements: opts.elements,
    },
  };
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
  const heading = clip(event.title, 150) || "(无标题)";
  const elements: Card[] = [
    md(`**${heading}**`, "heading"),
    md([
      `${muted("作者：")}${clip(event.author, 100)}`,
      `${muted("分支：")}${inlineCode(event.headRef)} → ${inlineCode(event.baseRef)}`,
    ].join("\n")),
  ];
  if (event.url) elements.push(linkButton("查看 PR", event.url));
  return makeCard({
    title: `${label} #${event.number}`,
    subtitle: event.repo,
    tags: [{ label: providerLabel(event.provider), color: "neutral" }],
    template,
    summary: `[${providerLabel(event.provider)}] ${label} #${event.number} · ${oneLine(event.title)}`,
    elements,
  });
}

export function buildReleaseCard(event: NormalizedReleaseEvent): Card {
  const label = event.prerelease ? "预发布版本" : "新版本发布";
  const template: CardTemplate = event.prerelease ? "orange" : "green";
  const heading = clip(event.name.trim() || event.tagName, 150) || "(无标题)";
  const elements: Card[] = [
    md(`**${heading}**`, "heading"),
    md([
      `${muted("Tag：")}${inlineCode(event.tagName)}`,
      `${muted("发布者：")}${clip(event.author, 100)}`,
    ].join("\n")),
  ];
  if (event.url) elements.push(linkButton("查看 Release", event.url));
  return makeCard({
    title: `${label} ${trunc(oneLine(event.tagName), 60)}`,
    subtitle: event.repo,
    tags: [
      { label: providerLabel(event.provider), color: "neutral" },
      { label: event.prerelease ? "Pre-release" : "Release", color: template },
    ],
    template,
    summary: `[${providerLabel(event.provider)}] ${label} ${event.tagName} · ${event.repo}`,
    elements,
  });
}

export function buildPingCard(event: NormalizedPingEvent): Card {
  const elements: Card[] = [
    md(`Webhook 连接验证成功，Courier 已就绪。\n${muted("实例：")}\`${trunc(oneLine(event.host), 100)}\``),
  ];
  if (event.zen?.trim()) {
    const zen = escapeMd(trunc(event.zen.replace(/\r\n?/g, "\n"), 200));
    elements.push(md(zen.split("\n").map((line) => `> ${line}`).join("\n")));
  }
  return makeCard({
    title: "Webhook 连接成功",
    subtitle: event.repo,
    tags: [{ label: providerLabel(event.provider), color: "neutral" }],
    template: "green",
    summary: `[${providerLabel(event.provider)}] ${event.repo} Webhook 连接成功`,
    elements,
  });
}

export const buildBindGroupCard = (b: BindingSummary, webhookUrl: string): Card =>
  makeCard({
    title: "绑定成功",
    subtitle: b.repo_display_name,
    tags: [{ label: providerLabel(b.provider), color: "neutral" }],
    template: "green",
    summary: `已绑定 ${b.repo_display_name}`,
    elements: [
      md(`${muted("来源：")}${providerLabel(b.provider)}\n${muted("实例：")}\`${b.repo_host}\``),
      md(`**Webhook URL**\n\`\`\`\n${webhookUrl}\n\`\`\``),
      { tag: "hr" },
      md([
        "**配置提醒**",
        "",
        "- Content-Type 选择 `application/json`",
        "- 勾选 `Pull requests` 与 `Releases` 事件",
      ].join("\n")),
      md(muted("Webhook Secret 已通过私聊发送给发起人，请勿在群聊中泄露。"), "notation"),
    ],
  });

export const buildBindSecretDmCard = (b: BindingSummary, webhookUrl: string, secret: string): Card =>
  makeCard({
    title: "Webhook Secret",
    subtitle: b.repo_display_name,
    tags: [{ label: providerLabel(b.provider), color: "neutral" }],
    template: "blue",
    summary: `${b.repo_display_name} 的 Webhook Secret`,
    elements: [
      md(`${muted("来源：")}${providerLabel(b.provider)}\n${muted("实例：")}\`${b.repo_host}\``),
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
      md(muted("如需重置 Secret，请先在群聊执行 `unbind`，再重新 `bind`。"), "notation"),
    ],
  });

export const buildAlreadyBoundCard = (b: BindingSummary, webhookUrl: string): Card =>
  makeCard({
    title: "仓库已绑定",
    subtitle: b.repo_display_name,
    tags: [{ label: providerLabel(b.provider), color: "neutral" }],
    template: "blue",
    summary: `当前群聊已绑定 ${b.repo_display_name}`,
    elements: [
      md(`当前群聊已绑定 **${clip(b.repo_display_name, 100)}**。`),
      md(`**Webhook URL**\n\`\`\`\n${webhookUrl}\n\`\`\``),
      { tag: "hr" },
      md(muted("如需重置 Webhook Secret，请先执行 `unbind` 后再重新 `bind`。"), "notation"),
    ],
  });

export function buildListCard(bindings: BindingRow[], baseUrl: string): Card {
  const headerOpts = {
    tags: [{ label: `${bindings.length} 个仓库`, color: (bindings.length ? "blue" : "neutral") as TagColor }],
    summary: `当前群已绑定 ${bindings.length} 个仓库`,
  };
  if (bindings.length === 0) {
    return makeCard({
      title: "当前群绑定列表",
      template: "blue",
      ...headerOpts,
      elements: [
        md("当前群尚未绑定任何仓库。"),
        md([
          muted("使用以下命令开始绑定："),
          "",
          "- `@Courier bind github org/repo`",
          "- `@Courier bind gitea org/repo [host]`",
        ].join("\n")),
      ],
    });
  }
  const elements: Card[] = [];
  bindings.forEach((b, i) => {
    if (i > 0) elements.push({ tag: "hr" });
    elements.push(
      md([
        `**${clip(b.repo_display_name, 100)}** <text_tag color='neutral'>${providerLabel(b.provider)}</text_tag>`,
        `${muted("实例：")}\`${b.repo_host}\``,
        "```",
        buildWebhookUrl(baseUrl, b),
        "```",
      ].join("\n")),
    );
  });
  return makeCard({ title: "当前群绑定列表", template: "blue", ...headerOpts, elements });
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
        `- \`@Courier bind github org/repo\`<br/>${muted("绑定 GitHub 仓库到当前群")}`,
        `- \`@Courier bind gitea org/repo [host]\`<br/>${muted("绑定 Gitea 仓库（省略 `host` 时使用 `DEFAULT_GITEA_HOST`）")}`,
        `- \`@Courier unbind github org/repo\`<br/>${muted("解绑当前群的 GitHub 仓库")}`,
        `- \`@Courier unbind gitea org/repo [host]\`<br/>${muted("解绑当前群的 Gitea 仓库")}`,
        "",
        "**查询与帮助**",
        "",
        `- \`@Courier list\`<br/>${muted("查看当前群绑定的仓库与 Webhook URL")}`,
        `- \`@Courier help\`<br/>${muted("显示本帮助卡片")}`,
      ].join("\n")),
      { tag: "hr" },
      md(muted("绑定成功后，Webhook Secret 会通过私聊发送给发起人；如需重置 Secret，请先 `unbind` 再 `bind`。"), "notation"),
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
      ? [md(escapeMd(content)), { tag: "hr" }, md(muted(hint), "notation")]
      : [md(escapeMd(content))],
  });
