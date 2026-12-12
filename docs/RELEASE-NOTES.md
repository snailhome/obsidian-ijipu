# 爱记谱 iJipu 0.53.3

> **修补版（PATCH）**：嵌入版重出 —— 命令行手册示例里的版本号跟着 iJipu **0.87.1** 一起更新。

## 变更

- **嵌入版重出**：`0.87.1`（示例输出里的 `iJipu 0.87.1` 与 `"generator": "ijipu 0.87.1"` 已同步）。
- 插件代码与设置无改动。

### English

- **Embedded app rebuilt** from iJipu 0.87.1 so the CLI examples show `iJipu 0.87.1`.
- No plugin code or settings changes.

# 爱记谱 iJipu 0.53.2

> **修补版（PATCH）**：只把**嵌入版**跟到 iJipu **0.87.1**（修官网英文顶栏被挤爆）。插件自身界面无改动。

## 变更

- **嵌入版重出**：`0.87.1`。
- 插件代码、设置项、语言目录与 0.53.1 完全相同。

### English

- **Embedded app rebuilt** from iJipu 0.87.1 (landing-page header fix on the English site).
- Plugin code, settings and translations are unchanged from 0.53.1.

# 爱记谱 iJipu 0.53.1

> **修补版（PATCH）**：设置页改成「名称/说明在上、控件在下」的竖排（用户 2026-12-12 截图要求）；英文界面几处回落中文修掉（关于页、设置页诊断、预览工具条的显示模式）；设置页「诊断」整页英文化。嵌入版同步升到 **0.87.0**。

## 变更

- **设置页竖排**：每个设置项的标题与说明占整行，下拉框/输入框放到下一行并靠左 —— 说明文字不再被挤压成窄条，长说明（如「导出范围」「图像分辨率」）能完整读。
- **预览工具条的显示模式**：「整页 / 满宽 / 谱面」是动态查表的**短词**，提取脚本看不见 ⇒ 目录里显式补了三条，主按钮与「跟随视图（…）」菜单项都跟着变。
- **设置页「诊断」整页英文化**：最近运行记录、完整诊断报告、按钮与说明全部走目录；中文界面下仍显示中文原文。
- **提示条**：右上角提示渲染时再查一次目录，启动早期弹出、当时按中文存下的提示也会跟着语言显示。
- **首次启动按系统语言**：没存过语言时，中文系统 ⇒ 中文，其它系统 ⇒ 英文（之前一律中文）。
- **嵌入版**：随应用 0.87.0 重出（官网/文档/工具页双语、仓库 README 双语）。

### English

- **Settings layout**: each setting now uses two rows — name and description span the full width, the control sits below and left-aligned, so long descriptions are readable.
- **Bilingual leftovers**: the about page, the diagnostic report and the view-mode short words ("Full page / Full width / Score") now follow the UI language again.
- **First run**: with no saved language, Chinese systems get Chinese and everything else gets English.
- **Embedded app**: rebuilt with iJipu 0.87.0 (bilingual website, docs and tool pages).

### 说明

- 0.53.0 提到"诊断页有意保留中文"已作废：诊断页现在也跟随界面语言（见上）。
- 谱面文件名「未命名谱面」仍不跟界面语言走（否则同一份谱在两种语言下会存成两个文件）。



# 爱记谱 iJipu 0.53.0

> **新增版（MINOR）**：插件界面支持中英双语，语言选择放在「设置 → 语言」，并且**与嵌入版 iJipu 的「全局设置 → 语言」是同一项**（同一个 `ijipu.locale`，改一处两边都变）。嵌入版同步升到 **0.86.0**。

## 多语言

- **简体中文 / English**：插件自己的界面（设置页、命令、菜单、提示、对话框、侧栏提示）全部走同一套 `t()` 目录；缺条目回落中文，不会出现空白或键名。
- **一处切换、两边跟随**：语言值存在与嵌入版共用的 `ijipu.locale`（插件落在 `data.json` 的 `embedKv`）。在插件设置里改 ⇒ 已打开的嵌入版立即切换；在嵌入版「全局设置 → 语言」里改 ⇒ 插件界面立即切换。**不是两份设置，也不需要同步逻辑**。
- **结构上可扩展**：键 = 中文原文（gettext 风格）+ 一份 `src/i18n.en.ts` 目录；新增语言只需加目录 + 在 `LOCALES` 加一项。工具脚本 `scripts/i18n-extract.mjs` / `i18n-build-en.mjs` 负责抽取键与合并分片译文。

## 说明

- 设置 → 诊断页的调试信息（最近运行记录、完整诊断报告）**有意保留中文**：它们是给开发者排障用的原文数据，翻译反而不好对照。
- 谱面文件名「未命名谱面」不跟界面语言走（否则同一份谱在两种语言下会存成两个文件）。

## 嵌入版

- 嵌入版 iJipu 升到 **0.86.0**，含应用侧的「全局设置 → 语言」（与上同一条存储键）。

---

# 爱记谱 iJipu 0.52.2

> **修复 + 清理版（PATCH）**：发布附件签发不再被静默跳过；构建信息去掉提交与日期（没有 `.git` 的源码包也能重建出同一份 `main.js`）；调试日志从控制台收进诊断页；清掉一批废弃 API 与多余断言。嵌入版仍是 0.85.0。

## 发布可靠性

- **attestation 不再被吞**：CI 里去掉了该步骤的 `continue-on-error: true`。上次 GitHub tlog 返回 502 时它"看起来是绿的"，实际没签出附件。
- **构建可复现**：删掉 `scripts/gen-build-info.mjs` 与 `src/gen/buildInfo.ts`，设置页与诊断里只保留「插件版本 / 嵌入版 iJipu」两行。原来那串要从 `.git` 读提交时间/哈希，无 `.git` 时只能写 `未知日期 @dev`，重建必然对不上。

## 诊断

- `console.info/log` 改为**内存环形记录**（最多 20 条），显示在「诊断 → 最近运行记录」；「一键复制全部」与「生成完整诊断报告」都包含它。

## 清理（社区审核建议）

- `workspace.activeLeaf` → `getActiveViewOfType(MarkdownView)`；`notice.noticeEl` → `notice.messageEl`；`closest(...) as HTMLElement` → `instanceof` 判定；`options!` → `options?.`；IndexedDB 的 `reject(req.error)` 补默认 `Error`；去掉多处多余 `as` 与未用变量。
- **保留 `fetch`**：音色库下载属于 AGENTS 里登记的已知豁免（`requestUrl` 会让冒烟与离线场景没法打桩）。

## 验证

- `npm run build` 通过；`npm run smoke` **848 passed, 0 failed**。
- `vendor/engine` 同步到应用提交 `d81072f`（引擎 0.49.1）；嵌入版 0.85.0 未变。

---

# 爱记谱 iJipu 0.52.1

> **修复版（PATCH）**：只改设置页文案与检查断言，不动引擎、不动嵌入版（仍是 0.85.0）。修掉 Obsidian 设置页里被原样显示的 Markdown 记号，并纠正几处写错的入口与数字。

## 设置页文案勘误

- **Markdown 记号不再原样显示**：`**加粗**` 与反引号在 Obsidian 的设置说明里不会被渲染，之前会直接看到星号；设置、嵌入版、说明、诊断四页的用户文案已全部改纯文本。
- **「谱面设置」入口写对**：改成嵌入版顶栏「菜单 → 谱面设置…」（原来写成并不存在的"谱面工具条『设置』按钮"）。
- **音色库只讲实际用的那一份**：插件试听固定用 GeneralUser GS（约 32 MB），Fluid R3（148 MB）明确写成"只在嵌入版里可选、不会自动下载"；大小由代码里的 `sizeBytes` 算、状态用 `readSoundfont()` 实读。
- **构建信息不再重复 commit**：改成三行「构建（含日期）@commit / 插件版本 / 嵌入版版本」。
- **打开 .jps 的方式**补上"手机端会改在右侧栏打开"。

## 验证

- `npm run build` 通过；`npm run smoke` **848 passed, 0 failed**（新增三条实测断言：设置页说明无 `**`/反引号、音色库无 148 MB、commit 只出现一次）。
- 嵌入版未变（0.85.0），`vendor/engine` 未变。

---

# 爱记谱 iJipu 0.52.0

> **跟随版（内嵌应用 0.85.0）**（MINOR）：内嵌应用重新生成，把 0.85.0 的**试听色块/跳跳球统一**带进 Obsidian；`vendor/engine` 同步到应用 0.49.0 引擎（89 个文件，与应用逐字节一致）。插件页内试听补上了**跳跳球**，外观与桌面版、出片同一份引擎实现。

## 内嵌应用 0.84.1 → 0.85.0

- **色块分界按墨迹**：`36[5/]` 里 `3` 的色块右界不再画到主音 `6` 的格线起点，而是到前倚音 `5` 的最左墨迹；首块的左界也按墨迹夹紧（时值优先布局下不再从更靠左的格子起点提前起亮）。
- **试听时机对齐音频**：色块与跳跳球的时钟从 `performance.now()` 换成音频上下文的 `audioNowMs()`，并支持负起点——开头不再"画面先走、声音后到"，长曲也不缓漂；去掉色块的 CSS `transition`，位置逐帧直达。
- **跳跳球补上**：插件预览原来只有色块在动；现在有与应用相同的球（径向渐变立体球、落地压扁、按落点表跳）。
- **球的立体形状与色块圆角进引擎**：圆角 3px、填充 30%、描边 55%，球的渐变/光晕/落点表统一由 `engine/playback/playheadLook.ts`、`ballAnchorsOf` 提供，三端共用。
- 内嵌应用版本 `0.85.0`（`WEBAPP_META.appVersion`）。单文件 HTML 1,868.2 KB（1,777,674 字符），51 个资产（49 个图标）/ 166.0 KB。

## 插件自身

- **跳跳球光晕改成同一实现**：原来用一颗实心圆加固定透明度当光晕，边缘是硬的、像贴纸；现在与应用/出片一致，用**边缘透明的径向渐变**（中心 0.7 → 中间 0.22 → 边缘 0），并去掉那颗多余的硬边白色高光点（原来与球体自带高光叠成"双高光"）。

## 引擎

- `vendor/engine` 同步到应用 `0.49.0` 引擎：**89 个文件，与应用 `packages/ijipu-engine/src/engine` 逐字节一致**。
- 新增 `playback/playheadLook.ts`（色块/球的外观常量与渐变描述）、`ballAnchorsOf`（落点表）、时钟 `start(atMs)` 负起点；色块右界取 `m.inkLeftX ?? m.x`。

## 验证

- `npm run build` 通过（`tsc -noEmit -skipLibCheck` 0 错误）。
- `npm run smoke`：**840 passed, 0 failed**（含 `adj733` 嵌入版产物 == 应用 `APP_VERSION` 0.85.0、`adj770` vendor 逐字节一致）。
- 未在真实 Obsidian 里重载本版验证；装上 0.52.0 后建议看一眼笔记内试听：色块右界、球的光晕过渡是否自然。
