import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Provider } from "../src/utils";
import { assertValidCardV2, dispatchWorker, type FeishuCall, mockFeishuFetch, parseCard, resetDb, signPayload } from "./helpers";

const GH_SECRET = "gh_webhook_secret_test";
const GT_SECRET = "gitea_webhook_secret_test";
const GT_HOST = "git.example.com";
const GH_PATH = "/webhooks/github/Alioth-Center/Courier";
const GT_PATH = `/webhooks/gitea/${GT_HOST}/Alioth-Center/Courier`;
const PROVIDERS = [
  { provider: "github" as const, label: "GitHub", path: GH_PATH, secret: GH_SECRET, chatId: "oc_gh", tag: "v1.2.3", preTag: "v1.2.3-rc.1" },
  { provider: "gitea" as const, label: "Gitea", path: GT_PATH, secret: GT_SECRET, chatId: "oc_gt", tag: "v2.0.0", preTag: "v2.0.0-beta.1" },
];

let mock: ReturnType<typeof mockFeishuFetch> | undefined;
async function seed(provider: Provider) {
  const gh = provider === "github";
  await env.DB.prepare(
    "INSERT INTO bindings (id, provider, repo_host, repo_full_name, repo_display_name, chat_id, webhook_secret, created_by_open_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(gh ? "b-gh" : "b-gt", provider, gh ? "github.com" : GT_HOST, "alioth-center/courier", "Alioth-Center/Courier", gh ? "oc_gh" : "oc_gt", gh ? GH_SECRET : GT_SECRET, "ou_creator").run();
}

async function postHook(provider: Provider, path: string, event: string | null, body: string, secret: string | null, extra: Record<string, string> = {}) {
  const headers = new Headers({ "Content-Type": "application/json", ...extra });
  if (event !== null) headers.set(provider === "github" ? "X-GitHub-Event" : "X-Gitea-Event", event);
  const hasSig = provider === "github" ? headers.has("X-Hub-Signature-256") : headers.has("X-Gitea-Signature") || headers.has("X-Hub-Signature-256");
  if (secret !== null && !hasSig) {
    const sig = await signPayload(secret, body);
    headers.set(provider === "github" ? "X-Hub-Signature-256" : "X-Gitea-Signature", provider === "github" ? `sha256=${sig}` : sig);
  }
  return dispatchWorker(new Request(`https://courier.example.com${path}`, { method: "POST", headers, body }));
}

const msgCalls = (): FeishuCall[] => (mock?.calls ?? []).filter((c) => c.path === "/open-apis/im/v1/messages?receive_id_type=chat_id");
const sentCard = (i = 0) => {
  const call = msgCalls()[i];
  const card = parseCard(call);
  assertValidCardV2(card);
  return { receiveId: String(call.body?.receive_id ?? ""), raw: String(call.body?.content ?? ""), card };
};
const prBody = (overrides: Record<string, unknown> = {}, pr: Record<string, unknown> = {}) => JSON.stringify({
  action: "opened", repository: { full_name: "Alioth-Center/Courier" }, sender: { login: "octocat" },
  pull_request: {
    number: 42, title: "Add tests", html_url: "https://example.com/org/repo/pull/42",
    draft: false, merged: false, user: { login: "alice" }, head: { ref: "feat/tests" }, base: { ref: "main" }, body: "Coverage.", ...pr,
  }, ...overrides,
});
const relBody = (overrides: Record<string, unknown> = {}, rel: Record<string, unknown> = {}) => JSON.stringify({
  action: "published", repository: { full_name: "Alioth-Center/Courier" }, sender: { login: "releaser" },
  release: { tag_name: "v1.2.3", name: "Release v1.2.3", html_url: "https://example.com/org/repo/releases/tag/v1.2.3", prerelease: false, author: { login: "bob" }, body: "Fixes.", ...rel }, ...overrides,
});

beforeEach(() => resetDb());
afterEach(() => { mock?.restore(); mock = undefined; });

describe("health and webhook validation", () => {
  it("handles /healthz, 404, 401, and 400", async () => {
    const health = await dispatchWorker(new Request("https://courier.example.com/healthz"));
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, service: "courier" });

    mock = mockFeishuFetch();
    const zen = JSON.stringify({ zen: "test" });
    expect((await postHook("github", "/webhooks/github/no/repo", "ping", zen, GH_SECRET)).status).toBe(404);
    expect((await postHook("gitea", `/webhooks/gitea/${GT_HOST}/no/repo`, "pull_request", zen, GT_SECRET)).status).toBe(404);
    await seed("github");
    await seed("gitea");
    expect((await postHook("github", GH_PATH, "ping", zen, null)).status).toBe(401);
    expect((await postHook("github", GH_PATH, "ping", zen, GH_SECRET, { "X-Hub-Signature-256": `sha256=${"0".repeat(64)}` })).status).toBe(401);
    expect((await postHook("gitea", GT_PATH, "push", zen, null)).status).toBe(401);
    expect((await postHook("gitea", GT_PATH, "push", zen, GT_SECRET, { "X-Gitea-Signature": "f".repeat(64) })).status).toBe(401);
    expect((await postHook("github", GH_PATH, "ping", "{not-json", GH_SECRET)).status).toBe(400);
    expect((await postHook("gitea", GT_PATH, "push", "[]", GT_SECRET)).status).toBe(400);
    expect(msgCalls()).toHaveLength(0);
  });
});

describe.each(PROVIDERS)("$label shared webhook events", ({ provider, label, path, secret, chatId, tag, preTag }) => {
  beforeEach(async () => { await seed(provider); mock = mockFeishuFetch(); });

  it.each([
    ["opened", prBody({ action: "opened" }), "PR 已创建 #42", "blue"],
    ["draft", prBody({ action: "opened" }, { draft: true }), "Draft PR 已创建 #42", "grey"],
    ["reopened", prBody({ action: "reopened" }), "PR 已重新打开 #42", "blue"],
    ["closed", prBody({ action: "closed" }, { merged: false }), "PR 已关闭 #42", "red"],
    ["merged", prBody({ action: "closed" }, { merged: true }), "PR 已合并 #42", "purple"],
  ])("sends pull_request %s card", async (_name, body, title, template) => {
    expect((await postHook(provider, path, "pull_request", body, secret)).status).toBe(200);
    const { receiveId, card } = sentCard();
    expect(receiveId).toBe(chatId);
    expect(card.header).toMatchObject({
      title: { content: title },
      subtitle: { content: "Alioth-Center/Courier" },
      text_tag_list: [{ tag: "text_tag", text: { content: label }, color: "neutral" }],
      template,
    });
    expect(card.body.elements.some((e) => e.tag === "hr")).toBe(false);
    expect(card.body.elements[1]?.content).toContain("`feat/tests` → `main`");
    expect(card.body.elements[2]).toMatchObject({
      tag: "button",
      type: "primary_filled",
      behaviors: [{ type: "open_url", default_url: "https://example.com/org/repo/pull/42" }],
    });
  });

  it.each([
    [
      "stable",
      relBody({}, { tag_name: tag, name: `Release ${tag}`, body: "Should not appear" }),
      `新版本发布 ${tag}`,
      "green",
      "Release",
      tag,
    ],
    [
      "prerelease",
      relBody({}, { tag_name: preTag, name: preTag, prerelease: true, body: "Should not appear" }),
      `预发布版本 ${preTag}`,
      "orange",
      "Pre-release",
      preTag,
    ],
  ])("sends published %s release card", async (_name, body, title, template, kind, expectedTag) => {
    expect((await postHook(provider, path, "release", body, secret)).status).toBe(200);
    const { receiveId, raw, card } = sentCard();
    expect(receiveId).toBe(chatId);
    expect(card.header).toMatchObject({
      title: { content: title },
      subtitle: { content: "Alioth-Center/Courier" },
      template,
      text_tag_list: [
        { tag: "text_tag", text: { content: label }, color: "neutral" },
        { tag: "text_tag", text: { content: kind }, color: template },
      ],
    });
    const meta = card.body.elements[1]?.content ?? "";
    expect(meta).toContain(`\`${expectedTag}\``);
    expect(meta).toContain("bob");
    expect(card.body.elements[2]).toMatchObject({
      tag: "button",
      type: "primary_filled",
      behaviors: [{ type: "open_url", default_url: "https://example.com/org/repo/releases/tag/v1.2.3" }],
    });
    expect(raw).not.toContain("Should not appear");
    expect(card.body.elements.some((e) => e.tag === "hr")).toBe(false);
  });
});

describe("provider-specific webhooks, escaping, truncation, and errors", () => {
  beforeEach(async () => { await seed("github"); await seed("gitea"); mock = mockFeishuFetch(); });

  it("handles GitHub ping, ready_for_review, and ignored actions", async () => {
    const ping = JSON.stringify({ zen: "Simple.\r\nKeep it clear.", repository: { full_name: "Alioth-Center/Courier" } });
    expect((await postHook("github", GH_PATH, "ping", ping, GH_SECRET)).status).toBe(200);
    expect(sentCard(0).card.header).toMatchObject({
      title: { content: "Webhook 连接成功" },
      subtitle: { content: "Alioth-Center/Courier" },
      text_tag_list: [{ tag: "text_tag", text: { content: "GitHub" }, color: "neutral" }],
      template: "green",
    });
    expect(sentCard(0).card.body.elements[1]?.content).toBe("> Simple.\n> Keep it clear.");
    const readyBody = prBody({ action: "ready_for_review" }, { draft: true });
    expect((await postHook("github", GH_PATH, "pull_request", readyBody, GH_SECRET)).status).toBe(200);
    expect(sentCard(1).card.header).toMatchObject({ title: { content: "PR 已就绪 #42" }, template: "green" });
    const ignoredCases = [
      ["pull_request", prBody({ action: "synchronize" })],
      ["release", relBody({ action: "released" })],
      ["release", relBody({ action: "prereleased" })],
    ];
    for (const [ev, body] of ignoredCases) {
      expect(await (await postHook("github", GH_PATH, ev, body, GH_SECRET)).json()).toEqual({ ok: true, ignored: true });
    }
    expect(msgCalls()).toHaveLength(2);
  });

  it("handles Gitea ignored events, signature fallback isolation, and case-insensitive routing", async () => {
    for (const [ev, body, extra] of [
      ["pull_request", prBody({ action: "ready_for_review" }), {}],
      ["release", relBody({ action: "updated" }), {}],
      ["push", JSON.stringify({ ref: "refs/heads/main" }), {}],
      [null, JSON.stringify({ zen: "ignored" }), { "X-GitHub-Event": "ping" }],
    ] as const) {
      expect(await (await postHook("gitea", GT_PATH, ev, body, GT_SECRET, extra)).json()).toEqual({ ok: true, ignored: true });
    }
    const body = prBody({ action: "opened" });
    const hub = `sha256=${await signPayload(GT_SECRET, body)}`;
    expect((await postHook("gitea", GT_PATH, "pull_request", body, GT_SECRET, { "X-Hub-Signature-256": hub })).status).toBe(200);
    const badSig = { "X-Gitea-Signature": "a".repeat(64), "X-Hub-Signature-256": hub };
    expect((await postHook("gitea", GT_PATH, "pull_request", body, GT_SECRET, badSig)).status).toBe(401);
    const upperPath = "/webhooks/gitea/GIT.EXAMPLE.COM/Alioth-Center/Courier";
    expect((await postHook("gitea", upperPath, "pull_request", body, GT_SECRET)).status).toBe(200);
    const portPath = "/webhooks/gitea/git.example.com:8443/alioth-center/courier";
    expect((await postHook("gitea", portPath, "pull_request", body, GT_SECRET)).status).toBe(404);
    expect(msgCalls()).toHaveLength(2);
  });

  it("escapes <at> tags and markdown syntax, handles empty fields, clips UTF-8, and returns 502", async () => {
    const dirtyTitle = `Ping <at id=all></at> *bold* _italic_ \`code\` ${"中文🚀".repeat(100)}`;
    const res = await postHook("github", GH_PATH, "pull_request", prBody({}, { title: dirtyTitle, body: "Should not appear" }), GH_SECRET);
    expect(res.status).toBe(200);
    const { raw, card } = sentCard();
    const bodyJson = JSON.stringify(card.body.elements);
    expect(bodyJson).not.toContain("<at");
    for (const esc of ["&#60;at id=all&#62;&#60;/at&#62;", "&#42;bold&#42;", "&#95;italic&#95;", "&#96;code&#96;"]) {
      expect(bodyJson).toContain(esc);
    }
    expect(raw).not.toContain("\uFFFD");
    expect(raw).not.toContain("Should not appear");
    expect(card.body.elements.some((e) => e.tag === "hr")).toBe(false);
    expect(card.body.elements[0]).toMatchObject({ tag: "markdown", text_size: "heading" });
    const heading = card.body.elements[0]?.content ?? "";
    expect(heading.startsWith("**") && heading.endsWith("…**")).toBe(true);
    expect([...heading.slice(2, -2).replace(/&#(60|62|42|95|96);/g, "x")].length).toBe(151);

    const emptyPr = prBody({}, { title: "   ", head: { ref: "" }, base: { ref: "" } });
    expect((await postHook("github", GH_PATH, "pull_request", emptyPr, GH_SECRET)).status).toBe(200);
    expect(sentCard(1).card.body.elements[0]?.content).toBe("**(无标题)**");
    expect(sentCard(1).card.body.elements[1]?.content).toContain("- → -");

    mock?.restore();
    mock = mockFeishuFetch({ onMessage: () => Response.json({ code: 9999, msg: "fail" }, { status: 500 }) });
    expect((await postHook("github", GH_PATH, "pull_request", prBody(), GH_SECRET)).status).toBe(502);
  });
});
