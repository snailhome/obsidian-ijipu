# 爱记谱 iJipu 0.53.5

> **修补版（PATCH）**：嵌入版重出 —— 应用内三本手册按界面语言取文档（`adj1345`，iJipu **0.87.3**）。

## 变更

- **嵌入版重出**：`0.87.3`。英文界面打开「帮助」时，操作手册 / 脚本语法说明 / 命令行手册
  改为按需加载 `docs/en/*.en.md`（独立 chunk），不再显示中文正文；中文界面不变。
- 顺带修正构建信息：仓库引用被打包（`packed-refs`）后，版本串不再退化成 `未知日期 @dev`。
- 插件代码与设置无改动。

### English

- **Embedded app rebuilt** from iJipu 0.87.3. In English the in-app help now loads the English manuals
  (`docs/en/*.en.md`) on demand instead of showing Chinese; the Chinese UI is unchanged. Build info no
  longer degrades to `unknown date @dev` when git refs are packed. No plugin-code or settings changes.

# 爱记谱 iJipu 0.53.4

> **修补版（PATCH）**：嵌入版重出 —— 官网语言与深浅主题可以跨站跟随（`adj1344`，iJipu **0.87.2**）。

## 变更

- **嵌入版重出**：`0.87.2`。嵌入版里的站点页（帮助/语法之外的那几页）与应用页同享新的**跨站交接**：
  带 `?lang=&theme=` 打开时语言与深浅主题直接生效；`/app/` 还会把主题同步到应用自己的设置。
- 插件代码与设置无改动。

### English

- **Embedded app rebuilt** from iJipu 0.87.2. The embedded pages now honour the cross-site
  handoff (`?lang=` / `?theme=`) and `/app/` also applies the theme to the app's own settings.
- No plugin code or settings changes.

# 爱记谱 iJipu 0.53.3

> **修补版（PATCH）**：嵌入版重出 —— 命令行手册示例里的版本号跟着 iJipu **0.87.1** 一起更新。

## 变更

- **嵌入版重出**：`0.87.1`（示例输出里的 `iJipu 0.87.1` 与 `"generator": "ijipu 0.87.1"` 已同步）。
- 插件代码与设置无改动。

### English

- **Embedded app rebuilt** from iJipu 0.87.1 so the CLI examples show `iJipu 0.87.1`.
- No plugin code or settings changes.
