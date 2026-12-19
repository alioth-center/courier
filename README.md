# Courier

运行在 Cloudflare Workers + D1 上的开源工具，在 **飞书 / Lark** 与 **GitHub / Gitea** 之间转发 Pull Request 与 Release 通知。

- 兼容飞书国内版（默认 `open.feishu.cn`）与 Lark 国际版（通过 `FEISHU_API_BASE_URL` 配置）
- 可读 Webhook 路由：GitHub `POST /webhooks/github/:owner/:repo`、Gitea `POST /webhooks/gitea/:host/:owner/:repo`
- 独立 32 字节随机密钥 + 强制 HMAC-SHA256 验签；Secret 仅私聊发起人，私聊失败自动回滚绑定
- 仅使用 Web Standard 与 Web Crypto API，无需 `nodejs_compat`；健康检查 `GET /healthz`
- 通知使用飞书 Card JSON 2.0（需飞书 / Lark 客户端 7.20 及以上版本正常渲染）

## 架构流程

```text
飞书 @Courier ──► POST /feishu/events ──► D1 (bindings / processed_events)
                          └─► waitUntil() ─► 飞书 Open API（私聊 Secret / 回复卡片）
GitHub / Gitea ──► POST /webhooks/:provider/... ──► D1 查绑定 + HMAC 验签 ──► 飞书群卡片
```

`tenant_access_token` 与机器人 `open_id` 缓存在 Worker 实例内存中，无需额外 D1 表。

## 群聊命令

一仓库仅绑一群聊，一群聊可绑多仓库（重置 Secret 请先 `unbind` 再 `bind`）：

| 命令 | 示例 | 说明 |
| --- | --- | --- |
| `bind` | `@Courier bind github org/repo` | 绑定 GitHub 仓库；群内发 URL，私聊发起人发 Secret |
| `bind` | `@Courier bind gitea org/repo [host]` | 绑定 Gitea 仓库；省略 `[host]` 取 `DEFAULT_GITEA_HOST` |
| `unbind` | `@Courier unbind github org/repo` / `gitea org/repo [host]` | 解绑当前群仓库，原 Webhook 地址失效（`404`） |
| `list` | `@Courier list` | 列出当前群绑定的仓库与 Webhook URL（不含 Secret） |
| `help` | `@Courier help`（或仅 `@Courier`） | 查看命令帮助卡片 |

> **已知限制**：无角色权限控制，适用内部互信团队，群内所有成员均可执行 `bind` / `unbind` 等全部命令（可抢占未绑定仓库名，也可在所属群解绑/重绑）。

## 飞书自建应用配置

1. 创建企业自建应用，开启 **机器人** 能力并发布版本。
2. 开通权限：`im:message`、`im:message.group_at_msg:readonly`、`im:message:send_as_bot`。
3. 确保执行 `bind` 的成员在 **机器人可用范围** 内，否则私聊 Secret 失败会触发回滚。
4. 在 **事件与回调** 中配置请求地址 `https://<你的域名>/feishu/events`，订阅 `im.message.receive_v1`，记录 **Verification Token**。
5. **不要配置 Encrypt Key（保持留空）**，本应用不支持事件加密；若配置了 Encrypt Key，所有回调都会被拒为 `401`。

## Cloudflare 部署初始化

```bash
npm ci
npx wrangler d1 create courier
# 将 wrangler.jsonc 中的占位 database_id 替换为真实 ID（勿提交个人 ID 到公开仓库）
npx wrangler d1 migrations apply courier --remote
npx wrangler secret put FEISHU_APP_ID
npx wrangler secret put FEISHU_APP_SECRET
npx wrangler secret put FEISHU_VERIFICATION_TOKEN
npx wrangler deploy
```

## 环境变量

| 名称 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `FEISHU_APP_ID` | Secret | 是 | 飞书 / Lark 自建应用 App ID |
| `FEISHU_APP_SECRET` | Secret | 是 | 飞书 / Lark 自建应用 App Secret |
| `FEISHU_VERIFICATION_TOKEN` | Secret | 是 | 飞书事件回调 Verification Token |
| `FEISHU_API_BASE_URL` | Var | 否 | 默认 `https://open.feishu.cn`；Lark 国际版填 `https://open.larksuite.com` |
| `DEFAULT_GITEA_HOST` | Var | 否 | `bind gitea` 省略 `[host]` 时的默认 hostname |

## Webhook 配置与支持事件

- **Payload URL**：群内绑定成功卡片返回的 URL（自动取请求 `origin`）；**Content type**：`application/json`
- **Secret**：私聊收到的 64 位十六进制密钥；**事件**：勾选 `Pull requests` 与 `Releases`
- **GitHub**：`ping`、`pull_request`（`opened` / `reopened` / `ready_for_review` / `closed`，区分 `draft`、`merged`）、`release`（仅 `published`，区分 `prerelease`）
- **Gitea**：`pull_request`（`opened` / `reopened` / `closed`，区分 `draft`、`merged`）、`release`（仅 `published`，区分 `prerelease`）

> **Gitea Test Delivery**：Gitea 无 `ping` 事件，测试推送会发送合成 `push`；Courier 验签后返回 `200 { "ok": true, "ignored": true }`，看到绿色对勾即连通正常。

## Release 自动部署（GitHub Actions）

正式 GitHub Release（`published`，跳过 pre-release）或 `workflow_dispatch` 会触发 `.github/workflows/release-deploy.yml`。请在 **Settings → Secrets and variables → Actions** 配置 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_D1_DATABASE_ID`；**缺少任意一项时 workflow 会直接报错失败**（不会静默跳过）。

## 排障与手动运维

- `400`：JSON 解析失败，检查 `Content type` 是否为 `application/json`
- `401`：Webhook 签名不匹配、`FEISHU_VERIFICATION_TOKEN` 错误，或误配了飞书 Encrypt Key
- `404`：仓库未绑定，或 URL 中 `host` / `owner` / `repo` 有误
- `502`：飞书发送失败；查看 Workers Logs 后在 Recent Deliveries 手动 Redeliver

原群解散无法 `unbind` 时，在 D1 控制台执行（Gitea 将 `provider`/`repo_host` 改为 `'gitea'` 与小写域名）：

```sql
DELETE FROM bindings
WHERE provider = 'github' AND repo_host = 'github.com' AND repo_full_name = 'org/repo';
```

## 本地开发与测试

复制 `.dev.vars.example` 为 `.dev.vars` 并填入变量后：

```bash
npx wrangler d1 migrations apply courier --local
npm run dev && npm run typecheck && npm test && npx wrangler deploy --dry-run
```

License: [MIT](./LICENSE)
