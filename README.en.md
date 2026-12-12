# iJipu（爱记谱）— Obsidian Plugin

**English** · [中文](README.md)

In an Obsidian note, write a ` ```jps ` code block (**good for one-line / fragment scores**), or save a `.jps` file and link or embed it inline —
either way, **.jps numbered-notation scripts render as visual numbered notation (SVG)**, with **audition**;
you can also click the ribbon icon (or open a `.jps` from the vault) to edit the score in the plugin's **full embedded iJipu editor**.
The render engine reuses `@ijipu/engine` (the same as the iJipu app), and settings share the same lineage.
Website: <https://ijipu.pages.dev>

> Write the code, the score appears.

## Installation

> **Both desktop and mobile are supported** (Windows / macOS / Linux / Android / iOS; `isDesktopOnly: false` in `manifest.json`).
>
> The only difference between the two is the "**embedded full iJipu editor**":
> it needs a local service (relying on Node.js APIs that only desktop Obsidian provides), so it is available on **desktop** only;
> on **mobile**, the host's own editor opens the `.jps` source instead (with iJipu's syntax coloring and syntax-error hints),
> and tapping "View score" returns to the score preview — rendering, audition, formatting, and ` ```jps ` code blocks are **identical on both**.

**Install from the community directory (recommended)**

1. Open Obsidian → **Settings → Community plugins → Browse**;
2. Search for **iJipu**, then click Install → Enable.

**Manual installation**

1. Download `main.js`, `manifest.json`, and `styles.css` from [Releases](https://github.com/snailhome/obsidian-ijipu/releases);
2. Put them in `<your vault>/.obsidian/plugins/ijipu/` (the folder name must be `ijipu`, matching the `id` in `manifest.json`);
3. Enable **iJipu** under **Settings → Community plugins** (reopen Obsidian if it does not appear).

## Usage

In any note, write a `jps` code block (**still one of the recommended ways**, especially for **one-line / fragment scores** —
a few phrases go straight into the note without a separate `.jps` file; for the trade-offs between the two, see "Code block or `.jps` file?" below):

````markdown
```jps
V: 1.0
B: 两只老虎
Z: 法国童谣 词曲
D: C
P: 4/4
J: 120
Q: 1 2 3 1 | 1 2 3 1 | 3 4 5 - | 3 4 5 - |
C: 两只老虎 两只老虎 跑得快 跑得快
```
````

- The render area shows the numbered notation (auto-paginated across pages), with **▶ Audition / ⏹ Stop** at the top right (Web Audio synthesis, no audio files needed).
- If syntax parsing fails, an error message is shown and the note body is not blocked.
- **"No blank space" display by default**: the default "Score" view is cropped to the **actual content bounding box** — only inked parts are shown (no full white page, no blank space inside the margins), with just **2px** around.
- **Action buttons hidden by default**: the toolbar floats at the **top-left outside the score block** (right above the block, left-aligned, not covering the score) and fades in on hover — so Obsidian's "Export to PDF / Print" does not bring the UI into the output; always visible on touch devices.
- **Edit source**: the **`</>` at the top-right of the score block** (same position and look as Obsidian's own "Edit this block") — clicking it **switches back to the note source** (reading view first switches to live preview) and places the cursor inside this code block, to be edited with Obsidian's own editor (native syntax highlighting, undo stack, consistent with other code blocks); when the cursor leaves the block you are back in the score. **No** separate textarea is opened in preview anymore.
- **Display mode** (three icon buttons): **Full page** (the whole page including margins) / **Full width** (fill the note width) / **Score** (crop margins, show only inked parts; default); hover shows a tooltip.
- **Layout** (grid icon, the same shape as in the iJipu app top bar): **show/hide layout guide lines** — once shown, **drag the dashed lines directly** to adjust the layout, and **on release the change is written into that score's source `# jps-config` line** (same as iJipu; dragging only previews). To make the margins visible, turning it on switches to "Full page" automatically, and turning it off restores the previous view.
- **Settings** (slider icon): opens a dialog to set values precisely field by field (fonts / sizes / line spacing / render switches and other **non-draggable items**), grouped by **tab** (Page / Font / Line spacing / Rendering + Help, same as "Settings → iJipu"), with three destinations: "Save to score" (writes `# jps-config`), "Freeze into score (for sharing)", and "Save as plugin default".
  The top of the dialog lists the **N settings the score carries itself** (from the source `# jps-config`) — so you can see at a glance which settings this score defines.

### Draggable guide lines

| Guide line | Field adjusted by dragging |
|---|---|
| Top / bottom / left / right page margin | `margin_top` / `margin_bottom` / `margin_left` / `margin_right` |
| Description header bottom line | `descAreaH` (height of the description header content area; the lighter center line is annotation only) |
| First music-body row line | `body_margin_top` (spacing between the music body and the description header) |
| 2nd+ voice row lines inside a multi-voice block | `height_shengbu` (voice row spacing) |
| Other music-body row lines | previous row has lyrics → `height_ciqu_lyric`; otherwise → `height_ciqu` |
| Lyric row lines | row 1 → `height_quci` (melody–lyric spacing); later rows → `height_cici` (lyric–lyric spacing) |

## `.jps` files and embedding

Once the plugin is enabled, Obsidian recognizes **`.jps` as a score file**:

| Usage | Effect |
|---|---|
| `[[我的谱.jps]]` | the link opens directly → in the **score view** (audition / display mode / layout / ⇄ source editing), no more "cannot open" message |
| `![[我的谱.jps]]` | **renders the score inline** in the note (compact toolbar, audition available); saving layout edits the `.jps` file directly |
| Double-click `xxx.jps` in the file tree | opens the score view as above; the "✎ Source" toolbar button switches to plain-text editing (changes saved automatically, `Ctrl+S` saves immediately) |
| **Right-click a folder** in the file tree → "New JPS file" | creates a **`.jps` (default template)** in that folder and opens it; on a name clash it auto-names `未命名.jps` → `未命名 1.jps` → … (the same as Obsidian's own "New note") |
| Click `[[谱名.jps]]` (the **file does not exist yet**) | **auto-creates `谱名.jps`** from the default template (not `谱名.jps.md`) and opens it: created in **the same folder as the note holding the link**; `[[子/谱.jps]]` creates the subfolder too, and `[[/谱库/我的谱.jps]]` counts from the vault root |

Links support `#subheading` and `|alias` forms (`![[谱.jps|我的谱]]`, `![[谱.jps#第2段]]`); when a file is missing, a hint is shown in place rather than a blank.

### Code block or `.jps` file? (both are **kept long-term**)

**A ` ```jps ` code block is not a stopgap; it covers a scenario a `.jps` file cannot:**

| Scenario | Which to use | Why |
|---|---|---|
| **One-line / fragment score** (e.g. show just `1 2 3 1 \| 3 4 5 - \|` in a note) | **Code block** | a dozen bytes of source **right in the note**; no separate file for a single phrase |
| Teaching / tutorial: a phrase of score plus explanation, interleaved | **Code block** | source and explanation in one note — easy to copy, rewrite, and compare |
| **Multiple fragments** in one note, each trying different layout settings | **Code block** | the same source can be copied several times; embedded `.jps` can only mean "multiple files" |
| **A complete piece** (long-term maintenance, repeated editing) | **`.jps` file** | its own file; **opens straight into the full editor on desktop** (embedded iJipu; on mobile you see the **score preview** first, then tap "Edit" at the far right of the toolbar); referenceable from many notes |
| Maintain in one place, reference from many | **`.jps` file** | edit the file and every reference updates; a code block is one copy per note |
| The vault already has many ` ```jps ` notes | **Leave them as they are** | the code-block path **stays maintained** and will not break |

> The two **do not interfere**: both `.jps` files and ` ```jps ` code blocks **only read the `# jps-config` carried by the score itself** (see the next section).

## Settings precedence

```
引擎默认(defaultPageConfig)  <  插件设置（设置面板里的全局默认）  <  谱面源码内的 # jps-config 行
```

> **Where settings live: in the score itself** — a single `# jps-config:{…}` line carries the settings for this score (change them with the toolbar's "Settings" button and the plugin writes that line back automatically).
> This way **every score is self-contained**: copy the source (or the whole `.jps` file) to someone else and the layout looks the same.
> ⚠ **The note frontmatter (`ijipu_*`) layer has been removed** (0.32.0, a user decision): it is useless for `.jps` files,
> too coarse for "several ` ```jps ` blocks in one note" (it is per note), and **does not travel with the score**; the in-score `# jps-config` can be written **per block**.

- **`# jps-config:{...}` in the score source has the highest precedence** (same as the iJipu app: "each score uses its own settings"). When you click "Save settings" in iJipu the config is written into that source line, so **copying a .jps from iJipu straight into Obsidian renders the same as in iJipu**; plugin settings apply only to **keys not written in the source**.
- **Diff-only writes**: the settings line records only the items that differ from the engine defaults (it writes `{}` when everything is default).
- **"Save to score" semantics (settled by the user on 2026-10-15)**: walk through the items already in the score — an item that is **default** in the dialog is **removed** from the score; then **every non-default** item in the dialog is **written into the score**. ⇒ only "non-default values" remain in the score, **regardless of whether you touched them in the dialog** (so non-default plugin settings and items you changed back to default no longer produce "not saved / reverted"). The old, semantically redundant "Freeze into score (for sharing)" button has been removed.
- **Fonts**: all candidates are cross-platform font stacks (ending with a fallback such as `'SimHei', sans-serif`), so switching devices never falls back to an unsuitable default font; bare font names in old scores get the fallback appended when read.
- **Editor font/size are not score settings** (they are local preferences, adjusted in plugin settings) — someone else opening your .jps is not affected; old `editorFont*` keys written into the source are detected and reported as "no longer saved with the score".

- The preview toolbar's "⚙ Settings" dialog lists the "**N settings the score carries itself**" (which items the source `# jps-config` defines and their values).
- **The plugin's default-value system matches the app's**: the vault-level default layer (`code default ← plugin settings`) is treated as "the app's code default" ⇒ it **does not count as "not carried with the score"** (no pointless warnings).
- Each item in plugin settings is the **global default** (used when the score carries no setting of its own); after a change, open scores re-render immediately.
- **The settings panel is grouped by tabs** (`Page / Font / Line spacing / Rendering / Soundfonts / Help`), one group per screen, so no long scrolling;
  the "Help" tab explains "**where settings live**": `# jps-config` in the score (travels with the score, **writable per block**), and the toolbar "Settings" button for visual editing that writes back automatically.
- **Favorite instruments are a categorized, streamed list** (the same 14 GM categories as the iJipu app's "Soundfonts"): collapsed by category, each category with "select this group / clear this group",
  "Select all / Clear all / Invert + search" at the top, and "selected N / 128" live at the top right.
- **Note that "effective value" and "global default" are two layers**: the score toolbar's "⚙ Settings" shows **this score's effective values**
  (including the source `# jps-config`); it is normal for them to differ from the **global defaults** under "Settings → iJipu".
  Clicking "Save as plugin default" in the dialog **records only the items you actually changed** (it does not turn one score's in-source values into vault-wide defaults).
- **Changes take effect immediately**: editing the settings line in a score, or changing the settings panel, re-renders the score **right away** (no need to reopen the note).

### In-score settings example

```text
D: C
P: 4/4
# jps-config:{"page":"A4_horizontal","note_size":15,"lianyinxian_type":1,"showInstrument":true}
Q: 1 2 3 4 |
```

> When writing by hand, remember one thing: **the key name = the field name of the engine's `PageConfig`** (the names in the third column below, with the backticks removed).
> Numbers and booleans may be written as strings (`"15"`, `是/否`, `1/0`); nested fields (`segmentRowGap`) are written as a one-line mapping `{bz: 22, dsb: 22, tp: 14}`.

## Settings key reference (for `# jps-config`)

> Key = field name of the iJipu engine's `PageConfig`. `boolean` uses `true/false` (also `是/否`, `1/0`); `enum` uses the listed values.
> Usually you need not write these by hand: use the toolbar's "Settings" button, and the plugin writes the diff back to that line automatically.

### Page
| Setting | `# jps-config` key | Type | Values / default |
|---|---|---|---|
| Paper | `page` | enum | A4 / A5 / A4_horizontal / A5_horizontal (default A4) |
| Top margin | `margin_top` | number | default 40 |
| Bottom margin | `margin_bottom` | number | default 40 |
| Left margin | `margin_left` | number | default 50 |
| Right margin | `margin_right` | number | default 50 |
| Body top spacing | `body_margin_top` | number | default 20 |
| Description header height | `descAreaH` | number | default 80 |
| Author justification | `author_justify` | boolean | true / false (default true; with several `Z:` lines, the label before the last space is aligned to the longest line) |
| Bar spacing | `bar_gap` | number | default 0 (no control in the settings panel, but still writable by hand in `# jps-config`) |
| Minimum bars for justification | `align_min_bars` | number | default 4 |
| Note layout mode | `noteSpaceLayout` | enum | space (space-first) / duration (duration-first), default space |
| Show bar count | `showBarCount` | boolean | true / false (default true) |
| Bar count interval | `barCountInterval` | number | default 4 (show a boxed number every N bars) |

### Watermark (`adj965`)

> Layer order: **score (top) → watermark → background**; drawn on every page, and **only the part inside the page** is shown (anything outside is clipped).
> "Display ratio" uses the **page width** as 100% (graphic width = page width × ratio; height keeps the image's aspect); "position" is the **offset of the element's center from the page center** (0,0 = centered).
>
> **Adjust directly in the preview** (`adj965d`): after turning on the toolbar's "Layout",
> `Alt`+wheel = scale that layer (about 100px per step), `Alt`+`Shift`+wheel = rotate, `Alt`+left-drag = move (hold `Shift` to snap to center);
> when both the watermark and the background are adjustable, a hint bar at the bottom-right of the score also has an "Adjust target" switcher. About half a second after you release or stop, the change is written into `# jps-config`.

| Setting | `# jps-config` key | Type | Values / default |
|---|---|---|---|
| Enable watermark | `wmEnabled` | boolean | default **false** (must be turned on explicitly; checking it writes it into the score) |
| Watermark type | `wmType` | enum | text / image, default text |
| Watermark text | `wmText` | text | default 「爱记谱・iJipu」 (empty = not drawn; may contain line breaks) |
| Watermark image file | `wmImage` | text | default empty; **a path relative to this `.jps`**, also an Obsidian wikilink `[[图片.png]]` or a `data:` inline |
| Watermark font size (text) | `wmSize` | number | default 22 (pt, clamped 6–400) |
| Watermark display ratio (image) | `wmScale` | number | default 100 (%, of page width; clamped 10–1000) |
| Watermark rotation | `wmRotate` | number | default **-45** (degrees, around its own center; clamped ±180) |
| Repeat to fill | `wmRepeat` | boolean | default false (true = tile the page by row/column spacing; the grid **is anchored on the watermark itself**, so moving it or `Alt+drag` moves the whole tiling) |
| Tile spacing | `wmRepeatGap` | number | default 300 (%; gap = watermark size × value/100 ⇒ 300 means a step of 4× itself, 100 means 2×) |
| Watermark opacity | `wmOpacity` | number | default 15 (0–100, 100 = opaque) |
| Watermark position X | `wmOffsetX` | number | default 0 (pt, relative to page center) |
| Watermark position Y | `wmOffsetY` | number | default 0 (pt, relative to page center) |

### Background (`adj965`)

| Setting | `# jps-config` key | Type | Values / default |
|---|---|---|---|
| Enable background | `bgEnabled` | boolean | default **false** (must be turned on explicitly; checking it writes it into the score) |
| Background image file | `bgImage` | text | default empty (not drawn when empty); **a path relative to this `.jps`**, also `[[图片.png]]` or a `data:` inline |
| Background position X | `bgOffsetX` | number | default 0 (pt, relative to page center) |
| Background position Y | `bgOffsetY` | number | default 0 (pt, relative to page center) |
| Background display ratio | `bgScale` | number | default 100 (%, of page width; clamped 10–1000) |
| Background rotation | `bgRotate` | number | default 0 (degrees, around the image center; clamped ±180) |
| Background opacity | `bgOpacity` | number | default 100 (0–100, 100 = opaque) |

### Fonts
| Setting | `# jps-config` key | Type | Default |
|---|---|---|---|
| Title font | `biaoti_font` | font name | Microsoft YaHei / PingFang / Noto system stack |
| Title size | `biaoti_size` | number | 20 |
| Subtitle font | `fubiaoti_font` | font name | system stack |
| Subtitle size | `fubiaoti_size` | number | 15 |
| Description header font | `miaoshu_font` | font name | system stack |
| Description header size | `miaoshu_size` | number | 13 |
| Annotation font | `notes_font` | font name | system stack |
| Annotation size | `notes_size` | number | 12 |
| Lyric font | `geci_font` | font name | system stack |
| Lyric size | `geci_size` | number | 11 |
| Note size | `note_size` | number | 13 |
| Note (digit) font | `shuzi_font` | font name | system stack |

### Line spacing
| Setting | `# jps-config` key | Type | Default |
|---|---|---|---|
| Melody–lyric spacing | `height_quci` | number | 20 |
| Lyric–lyric spacing | `height_cici` | number | 10 |
| Melody–melody spacing | `height_ciqu` | number | 20 |
| Melody–upper-lyric spacing | `height_ciqu_lyric` | number | -5 |
| Voice spacing | `height_shengbu` | number | 0 |
| Temporary segment vertical spacing | `segmentRowGap` | mapping | `{bz: 22, dsb: 22, tp: 14}` (vertical spacing of the bz/dsb upper-lower layers, substitute-score layers, and lyric rows; any one of them may be written alone) |

### Rendering
| Setting | `# jps-config` key | Type | Values / default |
|---|---|---|---|
| Lyric compression (avoid overlap) | `lyricShrink` | boolean | true / false (default false) |
| Show instrument names | `showInstrument` | boolean | true / false (default false) |
| Tie/slur style | `lianyinxian_type` | number | 0 auto / 1 arc / 2 flat top (default 0) |

## Network use and permissions (disclosure)

Obsidian's developer policy requires **explicit disclosure of network access**, so here it is in one place:

- **Downloading a sound source (the only external network request)**: high-fidelity audition needs a SoundFont file
  (GeneralUser GS, about 32 MB, **not distributed with the plugin**). On first audition the plugin downloads it from this direct link:
  `https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/main/GeneralUser-GS.sf2`
  (that address is provided by the upstream project [GeneralUser-GS](https://github.com/mrbumpy409/GeneralUser-GS)).
  After downloading it is **cached on this machine** (IndexedDB), and later auditions **do not go online again**.
  The address may be unreachable on some networks (e.g. `raw.githubusercontent.com` is blocked) — a hint is shown then,
  and you can **manually import** a local `.sf2` file under "Settings → iJipu"; after that it also uses only the local cache.
- **No telemetry / analytics / accounts at all**: the plugin collects and uploads nothing and requires no login.
- **The embedded editor uses a "local-only" service**: a temporary HTTP server on `127.0.0.1`
  (port `47821` preferred, falling back to a random port if taken; the URL carries a one-time random token).
  It **listens only on the loopback address, never externally**, and serves only the web page bundled in `main.js` to the internal iframe.
  It serves exactly two things: that single-file page, and the icon assets the page needs (looked up in an allowlist; arbitrary paths are rejected).
- **Scope of file access**: it reads and writes only files **inside your Obsidian vault** (through Obsidian's vault API),
  never anything outside the vault; "Open with default app" hands the `.jps` to the system-associated program (only when you click it).

## Support the author

Like this plugin? On the plugin's **settings page**, click "**Support the author ❤**" to scan and donate (the same WeChat reward code as the iJipu app, `https://ijipu.pages.dev/good.png`). You can also visit the [iJipu website](https://ijipu.pages.dev).

## Credits

- Engine: `@ijipu/engine` (.jps parse → layout → SVG render → playback sequence → Web Audio audition).
- License: **AGPL-3.0-or-later** (full text in [`LICENSE.md`](./LICENSE.md); copyright and SPDX identifier in [`NOTICE.md`](./NOTICE.md), consistent with the engine).
  Special thanks to the original 「番茄简谱」 and its community; sound source [GeneralUser GS](https://github.com/mrbumpy409/GeneralUser-GS) (under its own license).
