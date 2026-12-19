import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FeishuMention } from "../src/commands";
import { type BindingRow, normalizeHost, normalizeRepo } from "../src/utils";
import { assertValidCardV2, type FeishuCall, buildMessageEvent, mockFeishuFetch, parseCard, postJson, resetDb } from "./helpers";

const ORIGIN = "https://courier.example.com";
const EVENTS_URL = `${ORIGIN}/feishu/events`;
const sendCmd = (
  text: string,
  opts: { messageId: string; chatId?: string; senderOpenId?: string; mentions?: FeishuMention[]; envOverrides?: Partial<Env> },
) => postJson(EVENTS_URL, buildMessageEvent({ text, ...opts }), opts.envOverrides);
const dmCalls = (calls: FeishuCall[]) => calls.filter((c) => c.path === "/open-apis/im/v1/messages?receive_id_type=open_id");
const checkCard = (card: ReturnType<typeof parseCard>) => { assertValidCardV2(card); return card; };
const replyCardOf = (calls: FeishuCall[], messageId: string) =>
  checkCard(parseCard(calls.filter((c) => c.path === `/open-apis/im/v1/messages/${messageId}/reply`)[0]));
const dmCardOf = (call: FeishuCall) => checkCard(parseCard(call));
const listBindings = async () =>
  (await env.DB.prepare("SELECT * FROM bindings ORDER BY provider, repo_host, repo_full_name").all<BindingRow>()).results;

describe("feishu bot commands", () => {
  let mock: { calls: FeishuCall[]; restore: () => void } | undefined;
  beforeEach(() => resetDb());
  afterEach(() => { mock?.restore(); mock = undefined; });

  it("validates hosts and repos in normalizeHost and normalizeRepo", () => {
    expect(normalizeHost("https://git.example.com/")).toBe("git.example.com");
    expect(normalizeHost("GIT.Example.COM")).toBe("git.example.com");
    for (const bad of ["ftp://git.example.com", "git example.com", "git_bad.example.com", ".."]) expect(normalizeHost(bad)).toBeNull();
    expect(normalizeRepo("Alioth-Center/Courier")).toEqual({ fullName: "alioth-center/courier", displayName: "Alioth-Center/Courier" });
    for (const bad of ["../repo", "org/..", "org/repo/extra", "org/repo$bad"]) expect(normalizeRepo(bad)).toBeNull();
  });

  it("binds a github repo, DMs the secret, omits secret from group card, and preserves casing", async () => {
    mock = mockFeishuFetch();
    const res = await sendCmd("@_user_1 bind github Alioth-Center/Courier", { messageId: "om_gh", chatId: "oc_1", senderOpenId: "ou_1" });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ code: 0 });
    const [b] = await listBindings();
    expect(b).toMatchObject({ provider: "github", repo_host: "github.com", repo_full_name: "alioth-center/courier", repo_display_name: "Alioth-Center/Courier", chat_id: "oc_1", created_by_open_id: "ou_1" });
    expect(b.webhook_secret).toMatch(/^[0-9a-f]{64}$/);
    const url = `${ORIGIN}/webhooks/github/alioth-center/courier`;
    const dms = dmCalls(mock.calls);
    expect(dms).toHaveLength(1);
    expect(dms[0].body).toMatchObject({ receive_id: "ou_1", msg_type: "interactive" });
    const dmCard = dmCardOf(dms[0]);
    expect(dmCard.header).toMatchObject({
      template: "blue",
      title: { content: "Webhook Secret" },
      subtitle: { content: "Alioth-Center/Courier" },
      text_tag_list: [{ tag: "text_tag", text: { content: "GitHub" }, color: "neutral" }],
    });
    const dmEls = dmCard.body.elements;
    expect(dmEls[1]?.content).toContain(`\`\`\`\n${url}\n\`\`\``);
    expect(dmEls[2]?.content).toContain(`\`\`\`\n${b.webhook_secret}\n\`\`\``);
    expect(dmEls[3]?.tag).toBe("hr");
    for (const step of ["1. ", "2. ", "3. "]) expect(dmEls[4]?.content).toContain(step);
    expect(dmEls[5]).toMatchObject({ tag: "markdown", text_size: "notation" });
    expect(dmEls[5]?.content).toContain("`unbind`");

    const card = replyCardOf(mock.calls, "om_gh");
    expect(card.header).toMatchObject({
      template: "green",
      title: { content: "绑定成功" },
      subtitle: { content: "Alioth-Center/Courier" },
      text_tag_list: [{ tag: "text_tag", text: { content: "GitHub" }, color: "neutral" }],
    });
    const els = card.body.elements;
    expect(els[1]?.content).toContain(`\`\`\`\n${url}\n\`\`\``);
    expect(els[2]?.tag).toBe("hr");
    expect(els[3]?.content).toContain("- Content-Type 选择 `application/json`");
    expect(els[4]).toMatchObject({ tag: "markdown", text_size: "notation" });
    expect(JSON.stringify(card)).not.toContain(b.webhook_secret);
  });

  it("handles multiple mentions when the bot is not first", async () => {
    mock = mockFeishuFetch();
    const res = await sendCmd("@_user_1 @_user_2 bind github org/repo", {
      messageId: "om_multi",
      mentions: [
        { key: "@_user_1", id: { open_id: "ou_alice" } },
        { key: "@_user_2", id: { open_id: "ou_bot_courier" } },
      ],
    });
    expect(res.status).toBe(200);
    expect((await listBindings())[0].repo_full_name).toBe("org/repo");
    expect(replyCardOf(mock.calls, "om_multi").header).toMatchObject({
      template: "green",
      title: { content: "绑定成功" },
      subtitle: { content: "org/repo" },
    });
  });

  it.each([
    ["explicit host", "@_user_1 bind gitea org/repo git.example.com", "git.example.com", {}],
    ["DEFAULT_GITEA_HOST", "@_user_1 bind gitea org/repo", "gitea.internal", { DEFAULT_GITEA_HOST: "https://gitea.internal/" }],
  ])("binds a gitea repo with %s", async (_label, cmd, host, envOverrides) => {
    mock = mockFeishuFetch();
    expect((await sendCmd(cmd, { messageId: `om_gt_${host}`, envOverrides })).status).toBe(200);
    const [b] = await listBindings();
    expect(b).toMatchObject({ provider: "gitea", repo_host: host });
    const url = `${ORIGIN}/webhooks/gitea/${host}/org/repo`;
    expect(JSON.stringify(dmCardOf(dmCalls(mock.calls)[0]))).toContain(b.webhook_secret);
    const groupCard = replyCardOf(mock.calls, `om_gt_${host}`);
    expect(JSON.stringify(groupCard)).toContain(url);
    expect(JSON.stringify(groupCard)).not.toContain(b.webhook_secret);
  });

  it.each([
    ["gitea bind without host", "om_rej_nohost", "@_user_1 bind gitea org/repo", "DEFAULT&#95;GITEA&#95;HOST"],
    ["github bind with host", "om_rej_ghhost", "@_user_1 bind github org/repo github.com", "不需要传入 host"],
  ])("rejects %s", async (_label, messageId, cmd, needle) => {
    mock = mockFeishuFetch();
    expect((await sendCmd(cmd, { messageId })).status).toBe(200);
    expect(await listBindings()).toHaveLength(0);
    expect(dmCalls(mock.calls)).toHaveLength(0);
    const card = replyCardOf(mock.calls, messageId);
    expect(card.header).toMatchObject({ template: "orange", title: { content: "命令格式有误" } });
    expect(JSON.stringify(card.body.elements)).toContain(needle);
    expect(card.body.elements.at(-1)).toMatchObject({
      tag: "markdown",
      text_size: "notation",
      content: "<font color='grey'>发送 </font>`@Courier help`<font color='grey'> 查看用法。</font>",
    });
  });

  it("handles same-chat duplicate bind and cross-chat conflict without mutating binding", async () => {
    mock = mockFeishuFetch();
    await sendCmd("@_user_1 bind github org/repo", { messageId: "om_d1", chatId: "oc_1" });
    const [orig] = await listBindings();
    await sendCmd("@_user_1 bind github org/repo", { messageId: "om_d2", chatId: "oc_1" });
    const same = replyCardOf(mock.calls, "om_d2");
    expect(same.header).toMatchObject({
      template: "blue",
      title: { content: "仓库已绑定" },
      subtitle: { content: "org/repo" },
      text_tag_list: [{ tag: "text_tag", text: { content: "GitHub" }, color: "neutral" }],
    });
    expect(same.body.elements[1]?.content).toContain(`\`\`\`\n${ORIGIN}/webhooks/github/org/repo\n\`\`\``);
    expect(same.body.elements.at(-1)).toMatchObject({ tag: "markdown", text_size: "notation" });
    expect(JSON.stringify(same.body.elements)).not.toContain(orig.webhook_secret);

    await sendCmd("@_user_1 bind github org/repo", { messageId: "om_c2", chatId: "oc_2", senderOpenId: "ou_2" });
    const conflict = replyCardOf(mock.calls, "om_c2");
    expect(conflict.header).toMatchObject({ template: "orange", title: { content: "仓库已被绑定" } });
    expect(conflict.body.elements.at(-1)).toMatchObject({
      tag: "markdown",
      text_size: "notation",
      content: "<font color='grey'>请先在原群聊执行 </font>`unbind`<font color='grey'> 后再绑定。</font>",
    });
    expect(await listBindings()).toHaveLength(1);
    expect(dmCalls(mock.calls)).toHaveLength(1);
  });

  it("rolls back binding and replies red card when DM fails", async () => {
    mock = mockFeishuFetch({ onMessage: () => Response.json({ code: 230001, msg: "unreachable" }, { status: 400 }) });
    expect((await sendCmd("@_user_1 bind github org/repo", { messageId: "om_dm_fail" })).status).toBe(200);
    expect(await listBindings()).toHaveLength(0);
    expect(replyCardOf(mock.calls, "om_dm_fail").header).toMatchObject({ template: "red", title: { content: "绑定已回滚" } });
  });

  it("allows unbind only from owning chat and lists only current chat bindings without secrets", async () => {
    mock = mockFeishuFetch();
    await sendCmd("@_user_1 list", { messageId: "om_empty", chatId: "oc_1" });
    const emptyCard = replyCardOf(mock.calls, "om_empty");
    expect(emptyCard.header).toMatchObject({
      template: "blue",
      title: { content: "当前群绑定列表" },
      text_tag_list: [{ tag: "text_tag", text: { content: "0 个仓库" }, color: "neutral" }],
    });
    expect(JSON.stringify(emptyCard.body.elements)).toContain("`@Courier bind github org/repo`");

    await sendCmd("@_user_1 bind github org/repo-a", { messageId: "om_l1", chatId: "oc_1" });
    await sendCmd("@_user_1 bind gitea org/repo-b git.example.com", { messageId: "om_l2", chatId: "oc_1" });
    await sendCmd("@_user_1 bind github org/other", { messageId: "om_l3", chatId: "oc_2" });
    const rows = await listBindings();

    await sendCmd("@_user_1 list", { messageId: "om_list", chatId: "oc_1" });
    const listCard = replyCardOf(mock.calls, "om_list");
    expect(listCard.header).toMatchObject({
      template: "blue",
      title: { content: "当前群绑定列表" },
      text_tag_list: [{ tag: "text_tag", text: { content: "2 个仓库" }, color: "blue" }],
    });
    const text = JSON.stringify(listCard);
    expect(text).toContain("<text_tag color='neutral'>GitHub</text_tag>");
    expect(text).toContain("<text_tag color='neutral'>Gitea</text_tag>");
    expect(listCard.body.elements[0]?.content).toContain(`\`\`\`\n${ORIGIN}/webhooks/gitea/git.example.com/org/repo-b\n\`\`\``);
    expect(listCard.body.elements[2]?.content).toContain(`\`\`\`\n${ORIGIN}/webhooks/github/org/repo-a\n\`\`\``);
    expect(text).not.toContain("org/other");
    for (const row of rows) expect(text).not.toContain(row.webhook_secret);

    await sendCmd("@_user_1 unbind github org/repo-a", { messageId: "om_u1", chatId: "oc_2" });
    expect(replyCardOf(mock.calls, "om_u1").header).toMatchObject({ template: "orange", title: { content: "未找到绑定" } });
    await sendCmd("@_user_1 unbind github org/repo-a", { messageId: "om_u2", chatId: "oc_1" });
    expect(replyCardOf(mock.calls, "om_u2").header).toMatchObject({ template: "green", title: { content: "解绑成功" } });
    expect((await listBindings()).map((r) => r.repo_full_name)).toEqual(["org/repo-b", "org/other"]);
  });

  it("replies with help card and escapes invalid command notice", async () => {
    mock = mockFeishuFetch();
    for (const [id, cmd] of [["om_h1", "@_user_1 help"], ["om_h2", "@_user_1"]] as const) {
      await sendCmd(cmd, { messageId: id });
      const help = replyCardOf(mock.calls, id);
      expect(help.header).toMatchObject({
        template: "blue",
        title: { content: "Courier 使用说明" },
        subtitle: { content: "在飞书群聊中管理 GitHub / Gitea 仓库通知" },
      });
      expect(help.body.elements[0]?.tag).toBe("markdown");
      expect(help.body.elements[0]?.content).toContain("<br/>");
      expect(help.body.elements[1]?.tag).toBe("hr");
      expect(help.body.elements[2]).toMatchObject({ tag: "markdown", text_size: "notation" });
    }
    await sendCmd("@_user_1 <at id=all></at>*bad*", { messageId: "om_bad" });
    const bad = replyCardOf(mock.calls, "om_bad");
    expect(bad.header).toMatchObject({ template: "orange", title: { content: "命令格式有误" } });
    expect(JSON.stringify(bad.body.elements)).not.toContain("<at");
    expect(JSON.stringify(bad.body.elements)).toContain("未知命令：&#60;at");
    expect(bad.body.elements.at(-1)).toMatchObject({ tag: "markdown", text_size: "notation" });

    await sendCmd("@_user_1 unknown*cmd_1", { messageId: "om_bad2" });
    expect(JSON.stringify(replyCardOf(mock.calls, "om_bad2").body.elements)).toContain("未知命令：unknown&#42;cmd&#95;1");
  });
});
