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
