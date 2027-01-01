# 爱记谱 iJipu 0.54.2

> **跟随版（嵌入版 iJipu 0.92.0，引擎 0.52.0）**（PATCH）：字体墨迹只算数字真实墨迹、节奏音 X 单独占宽，最小墨迹间隙默认恢复 1px，工作台过滤按文件名正序；插件自身代码不变，变化在嵌入版产物与引擎快照。

## 变更

- **嵌入版 iJipu 0.92.0**（含 `adj1361` 后续）：修复默认字体下部分谱面（如《月亮啊你莫走》）多出一行折行的问题——去掉数字槽宽里的节奏音 X 与每侧安全余量，槽宽只在真实数字墨迹与 0.62em 间取大；节奏音 X 超出部分单独占宽；最小墨迹间隙默认值按用户要求恢复 1px；工作台打开目录过滤结果按文件名正序（中文按拼音、数字按数值）。
- **引擎同步 0.52.0**：插件预览用的引擎跟着应用升级，`vendor/engine` 93 个文件与源逐字节一致。

### English

- **Embedded iJipu is now 0.92.0** (`adj1361` follow-up): fixes extra wrapping in some scores under the default font (e.g. 月亮啊你莫走) by excluding the rhythm glyph `X` and the raster-safety margin from the digit slot; the `X` overhang gets its own width; the default minimum ink gap is restored to 1px at the user's request; workspace folder filtering sorts hits by filename (pinyin for Chinese, numeric for digits).
- **Engine synced to 0.52.0**: the preview engine follows the app; `vendor/engine` matches all 93 source files byte for byte.

# 爱记谱 iJipu 0.54.1

> **跟随版（嵌入版 iJipu 0.91.2，引擎 0.51.1）**（PATCH）：嵌入版升到 0.91.2，带上谱面元素按真实字体墨迹排开、多声部上下对齐、播放色块按实测墨迹、试听停止再播、共享音色库目录等改进；插件自身代码与 0.54.0 相同，变化在嵌入版产物与引擎快照。

## 变更

- **嵌入版 iJipu 0.91.2**（含 `adj1358`～`adj1361`）：谱面布局改为按字体的实测墨迹排布（数字墨迹宽、左右边带、尾墨），多声部与段层按「时值格起点对齐、同时值右边界对齐」统一；播放色块按实测墨迹夹紧；另含试听停止再播（时间基准）、共享音色库目录等应用侧改进。
- **引擎同步 0.51.1**：插件预览用的引擎跟着应用升级，墨迹宽度与对齐结果与应用一致；`vendor/engine` 93 个文件与源逐字节一致。

### English

- **Embedded iJipu is now 0.91.2** (`adj1358`–`adj1361`): score layout now uses the font's real ink metrics (digit ink width, left/right bearings, trailing ink), multi-voice and section layers share beat-cell starts and equal-duration right edges, playback highlight blocks clamp to measured ink, and the update also includes the playback stop/replay timing fix and shared soundfont directory changes from the app.
- **Engine synced to 0.51.1**: the preview engine follows the app so ink widths and alignment match; `vendor/engine` matches all 93 source files byte for byte.

# 爱记谱 iJipu 0.54.0

> **功能版（MINOR）**：嵌入版 iJipu 升到 0.90.0 —— 谱尾说明 `S:` 支持逐行左/中/右对齐，并带上试听停止再播修复。

## 变更

- **嵌入版 iJipu 0.90.0**（含 `adj1357`）：`S:` 谱尾说明每一行行首可写 `<` 左对齐、`^` 居中、`>` 右对齐；不写方向符的行仍默认右对齐，旧谱不受影响。方向符本身不显示，超宽换行时每个子行沿用该行对齐方式；居中行以左右边距中点为中线，左对齐行贴左边距。预览里拖动说明文字也不再因对齐方式跳位。
- **试听修复（`E-2026-635`）**：嵌入版同时带上应用 0.90.0 的试听时间基准修复，停止后再播不再因主线程定时器抖动而变速。
- **引擎同步 0.51.0**：插件预览用的引擎跟着应用升级，`S:` 说明的逐行对齐结果与应用一致；插件自身逻辑与 0.53.9 相同，变化仅在引擎与嵌入版产物。

### English

- **Embedded iJipu is now 0.90.0** (`adj1357`): each `S:` footer-note line can start with `<` for left alignment, `^` for center, or `>` for right; unmarked lines stay right-aligned, so existing scores are unchanged. Markers are hidden, each wrapped sub-line follows its source line's alignment, centered lines use the midpoint between the margins, and left-aligned lines start at the left margin. Dragging a note in the preview also no longer jumps because of its alignment.
- **Playback fix (`E-2026-635`)**: the embedded app also includes the 0.90.0 audio-clock scheduling fix, so playback speed no longer drifts after stopping and replaying because of main-thread timer jitter.
- **Engine synced to 0.51.0**: the plugin preview engine follows the app so per-line `S:` alignment matches the app; plugin logic is unchanged from 0.53.9 apart from the engine and embedded-app artifacts.

# 爱记谱 iJipu 0.53.9

> **修补版（PATCH）**：嵌入版 iJipu 升到 0.88.0 —— 歌词重排补空格、格式化/重排菜单快捷键，桌面谱面可选本机字体。

## 变更

- **嵌入版 iJipu 0.88.0**（含 `adj1352`～`adj1354`）：歌词重排时在歌词字之间补空格；菜单新增「格式化(&L)」（Ctrl+L），「重排脚本(&R)」改用 Ctrl+R；桌面版「谱面 → 字体」可选本机字体，其它端保持原字体列表，缺少所选字体时回落到默认字体栈。
- **引擎同步 0.50.0**：插件预览用的引擎跟着应用升级，重排歌词空格等排版结果与应用一致；插件自身代码与 0.53.8 相同。

### English

- **Embedded iJipu is now 0.88.0** (`adj1352`–`adj1354`): lyric reflow now inserts spaces between lyric characters; the menu gains "格式化(&L)" (Ctrl+L), and "重排脚本(&R)" uses Ctrl+R; desktop score font settings can pick local fonts, other hosts keep the preset list and fall back to the default stack when the chosen font is missing.
- **Engine synced to 0.50.0**: the plugin preview engine follows the app, so lyric spacing and other layout results stay identical; plugin source logic is unchanged from 0.53.8.

# 爱记谱 iJipu 0.53.8

> **修补版（PATCH）**：嵌入版 iJipu 升到 0.87.5 —— 右栏三个按钮改成"图标显示下一档"。

## 变更

- **嵌入版 iJipu 0.87.5**（含 `adj1351`）：右栏顶部三个按钮（宽度档 / 页签位置 / 插入⇄浮动）原来画的是
  **当前状态**（宽栏时画宽栏，点下去却变窄栏），现在一律画**下一档**，与首页语言按钮的口径一致；
  提示改成「宽度变宽栏（当前窄栏，320px）」，先说结果、不带"点击："前缀。
  同时修掉英文里 "Width becomes Width" 的撞键（宽度档名由单字「宽/窄」改成「宽栏/窄栏」）。
- 插件自身代码与 0.53.7 相同（`main.js` 除嵌入版产物外无逻辑改动）。

### English

- **Embedded iJipu is now 0.87.5** (`adj1351`): the three buttons at the top of the right dock
  (width / tab position / insert⇄float) now show the **next** state instead of the current one,
  matching the website language toggle; their tooltips read "Width becomes Wide (now Narrow, 320px)"
  with no "Click:" prefix. Also fixes the English "Width becomes Width" collision by renaming the
  width labels.
- Plugin logic is unchanged from 0.53.7 apart from the embedded build.

# 爱记谱 iJipu 0.53.7

> **修补版（PATCH）**：嵌入版 iJipu 升到 0.87.4 —— 谱面页「在应用里编辑」点进去是空应用的问题已修。

## 变更

- **嵌入版 iJipu 0.87.4**（含 `adj1350`）：乐谱库谱面页的「在应用里编辑」链接是 `/app/?src=<谱地址>`，
  站点的出站脚本会把 `href` 整条重写成 `?lang=…&theme=…`，`?src=` 被抹掉 ⇒ 点进去是**空应用**。
  现在只追加/覆盖 `lang`、`theme` 两个参数，谱照旧带过去；同源「打开应用」链接也会带上这两项。
- 插件自身代码与 0.53.6 相同（`main.js` 除嵌入版产物外无逻辑改动）。

### English

- **Embedded iJipu is now 0.87.4** (`adj1350`): "Edit in app" on a score page (which links to
  `/app/?src=<score>`) used to open an empty app because the site's outbound hook rewrote the whole
  `href` and dropped `?src=`. It now only sets `lang` and `theme`, so the score still travels.
- Plugin logic is unchanged from 0.53.6 apart from the embedded build.

# 爱记谱 iJipu 0.53.6

> **修补版（PATCH）**：英文界面里设置页签不再露中文（`adj1349`）。

## 变更

- **设置页签翻译补上**：英文界面里 `嵌入版` / `说明` / `诊断` 三个页签原来显示中文
  （页签 id 是中文常量，`t(id)` 传的是变量，提取脚本抓不到这些键，英文目录里从来没有它们）。现在按字面量取词；
  同时把「整页 / 满宽 / 谱面」三个动态短词钉进目录（`pinned.json`），重建目录不会再丢。
- 其它文字没动。插件行为、设置项、嵌入版都与 0.53.5 相同。

### English

- **Settings tabs now translate**: in English the `Embedded` / `About` / `Diagnostics` tabs no longer
  fall back to Chinese (their ids are Chinese constants, so the key extractor never saw them and the
  English catalog lacked them). Dynamic short labels such as full page / full width / score are pinned
  so a catalog rebuild cannot drop them. No behaviour or setting changes.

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
