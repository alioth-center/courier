# AGENTS.md

## Git Commit & PR 规范

1. **格式**：遵循 Conventional Commits，`<type>(<scope>): <subject>`。
   - Commit subject 使用英文祈使句（不加句号）。
   - PR 标题使用中文（保留 `<type>(<scope>): <中文摘要>` 格式）。
2. **禁止多余 commit message**：仅保留单行 subject、一个空行和单个 `Co-Authored-By` trailer，禁止携带多余的正文或补充说明。
3. **`Co-Authored-By` trailer**：
   - 必须附带且**仅允许一个** `Co-Authored-By` trailer，禁止添加多个。
   - 必须使用**实际模型名称**与**对应厂商 noreply 邮箱**，格式：`Co-Authored-By: <模型名称> <厂商 noreply 邮箱>`（例如 Google 模型使用 `noreply@google.com`，禁止把其他厂商模型写死成 Google 邮箱）。
   - 禁止使用 `Antigravity`、`Orchestrator` 等泛称代替模型名称。
4. **不确定时主动询问**：若不清楚 commit author（`Name <email>`）、准确的模型名称或对应厂商邮箱，**必须先主动询问用户**，禁止擅自猜测或沿用环境默认身份。
5. **Rebase 优先**：同步最新 `main` 或解决分支冲突时使用 `rebase`（而非 `merge`）。

示例：

```text
feat(hotkeys): support left/right single modifiers and double-tap

Co-Authored-By: <模型名称> <厂商 noreply 邮箱>
```
