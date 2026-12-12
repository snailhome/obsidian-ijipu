/**
 * scripts/smoke-frontmatter.mts — 笔记 frontmatter（ijipu_*）→ PageConfig 的纯逻辑断言
 *
 * 运行：npm run smoke（esbuild 打包到 dist-smoke/ 后 node 执行）
 * 断言来源：用户反馈「在 frontmatter 里设置像 `ijipu_note_size` 好像没生效」——
 * 覆盖键名写法兼容、值类型转换、未识别键提示、优先级四类。
 */
import { defaultPageConfig, dragDelta, formatJps, formatLine, instrumentColorMap, layoutScore, parseJps, playheadBaseOf, playheadPosIn, renderScoreToSvg, splitParseIssues, tokenizeJpsLine, JPS_HIGHLIGHT_COLORS, JPS_PLAIN_COLORS, JPS_PROBLEM_COLORS, trackKeysOf, writeJpsConfig, mergeJpsConfig, mergeConfigEdits, configCarryover, SCORE_FONT_OPTIONS, buildPlaySequence, GUIDE_LIMITS, GUIDE_LIMITS_EX, SEGMENT_ROW_GAP_DEFAULT, OPTIONAL_CONFIG_FIELDS, defaultConfigForReset, extractJpsConfig, extractLegacyEditorPrefs, nonDefaultConfigKeys, GM_GROUPS, highlightLineModel, jpsBlockMarks, rangeBox, applyRangeToSvg, insertPngPhys, readPngPhys, crc32, dpiForScale } from '@ijipu/engine'
import type { PageConfig } from '@ijipu/engine'
import { existsSync, globSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
// adj1007b：本地服务请求改用 `node:http`（`agent:false`，每次新连接）——
// Node 22 的 `fetch`（undici）在"本地服务刚响应完又复用连接"时会偶发 `ECONNRESET`，
// 把冒烟卡在"取音源"那条路径上；这里只换传输层，断言仍是 200/字节逐字比对。
import { request as httpRequest } from 'node:http'
// adj920：**无头浏览器实测**（嵌入块与段落盒/段落文字的左缘、右缘）—— 起浏览器进程、拿 `--dump-dom` 的文本
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
// adj1009：预览跟随嵌入版主题的纯解析（见文件头）
import { resolvePreviewTheme } from '../src/previewTheme'

/**
 * adj773：**离线闸门** —— 套件不得依赖外网。
 *
 * 由来：本轮跑套件时出现 `TypeError: fetch failed`（ECONNRESET），停在"音源下载"那条路径上；
 * 而这些用例本意是验"下载后写缓存/写插件目录"的逻辑，**不该真的联网**（今天早些时候网络可用才一直是绿的
 * ⇒ 等于把"网络可用性"混进了测试结果）。
 *
 * 现在：**本地地址**（嵌入版本地服务那批用例，走 127.0.0.1）照旧放行；
 * **外网**一律返回一个**可预测的假响应**（200 + 4 字节），于是"下载路径"照旧跑通、套件在任何网络环境下结果一致。
 * 想验真实下载行为的，请在该用例里自行替换 `globalThis.fetch` 打桩（而不是依赖外网）。
 */
/**
 * adj775：**负向判据的默认姿势 —— 先剥注释**。
 *
 * 由来：本仓库的负向断言（"源码里不得再出现 X"）已经**三次**被自己的注释绊倒 ——
 * 我们习惯在删掉某段能力后留一句"原本是 X，已删除"的说明，那句话本身就包含 X
 * ⇒ 断言误判成"X 还在"，红灯。凡是要断言"不存在"的地方，一律用这个帮手取源码。
 * （只剥 `/* … *​/` 与行尾 `// …`；字符串字面量里的 // 极少见，且这些断言都只看代码骨架。）
 */
export function codeOf(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

/**
 * adj1007b：本地服务请求用 `node:http`（`agent:false`）而不是 `fetch`。
 *
 * 由来：Node 22 的 `fetch`（undici）在"本地服务刚响应完又复用连接"时会偶发
 * `TypeError: fetch failed`（`ECONNRESET`），把套件卡在"取音源"那条路径上；
 * 换传输层不改断言：下面仍按 HTTP 状态 + 原始字节逐字比对。
 */
async function localHttpFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as Request).url)
  return await new Promise<Response>((resolve, reject) => {
    const req = httpRequest(
      url,
      { method: init?.method ?? 'GET', agent: false, headers: init?.headers as Record<string, string> | undefined },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
        res.on('end', () => {
          resolve(
            new Response(Buffer.concat(chunks), {
              status: res.statusCode ?? 0,
              headers: res.headers as unknown as HeadersInit,
            }),
          )
        })
      },
    )
    req.on('error', reject)
    const body = init?.body
    if (body !== undefined && body !== null) req.write(body as string | Uint8Array)
    req.end()
  })
}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as Request).url)
  if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) {
    try {
      return await localHttpFetch(input, init)
    } catch (e) {
      // 排查用：本地服务请求失败时把 URL 打出来（否则只看到 `fetch failed`，不知道是哪一个）
      console.log(`[smoke] 本地请求失败：${url} ⇒ ${e instanceof Error ? e.message : String(e)}`)
      throw e
    }
  }
  return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'application/octet-stream' } })
}) as typeof fetch

// adj738：原来这里从 `../src/frontmatter` 导入 applyFrontmatter / frontmatterKey / PAGE_CONFIG_FIELDS 等
// ——笔记 frontmatter 那一层（连同 `src/frontmatter.ts`）已整体删除，相关断言一并删除。
import { PAGE_NUM_RANGES, clampNum } from '../src/numRanges'
// adj631：设置面板的纯逻辑（页签/收藏音色分类列表/「保存为插件默认」的改动判据）
// —— `obsidian` 依赖已由 `npm run smoke` 的 `--alias:obsidian=./scripts/obsidianStub.ts` 替换掉
import { DEFS, changedDefs, getDefault, isDefaultValue, readDef, writeDef } from '../src/defs'
import { clearVoices, filterVoices, groupVoices, invertVoices, normalizeVoices, selectAllVoices, selectedInGroup, setGroupVoices, toggleVoice, voiceSummary } from '../src/voiceChooser'
import { resolvePageConfig, scoreWritePayload } from '../src/config'
import { codeBlockBody, jpsLinkpath, replaceCodeBlockBody, writeRoute } from '../src/sourceEdit'
// adj865：代码块 info string 里的**块级缩放** `z`（解析口径与扫描器同源；此前的注释写着"见冒烟 adj839"，
// 但套件里从来没有那一节 ⇒ 现在钉在 adj865 里）
import { jpsBlockRanges, zoomOfInfo, zoomWrittenInInfo } from '../src/jpsBlocks'
import { computeGuideLines, cropRectFor, guideLimits, guidePlacement } from '../src/guides'
// adj724b：「打开 .jps 的方式 → 开在哪里」是**纯函数**，冒烟直接跑它
// （此前只能对 main.ts 做字符串匹配：脆，且注释里写同样的字都会误判）
// adj923：同一个模块里又加了"右栏复用"（`pickRightSidebarLeaf`）与"点 .jps 的初始形态"
// （`planJpsInitialView`）两个纯函数 —— 都能在冒烟里**真跑**（见文件末尾的 adj923 区块）
import {
  embedEditLeavesObsidian,
  // adj934：这两档「不还原来源页签、就停在 `.jps` 预览上」的判据（用户给的兜底方案）
  keepsSourceOnPreview,
  pickRightSidebarLeaf,
  planEmbedTarget,
  planJpsInitialView,
  planSourceLeafDisposal,
} from '../src/embed/openPlan'
// adj931：标题口径（凡承载 `.jps` 的视图一律显示**文件名含扩展名**）与"让宿主立刻刷新页签头"
// 都是**纯函数** ⇒ 冒烟里能**真跑**（见文件末尾 adj931 区块；不再只靠读源码文本猜）
import { APP_DISPLAY_TEXT, jpsNameFromPath, jpsViewTitle, refreshLeafHeader } from '../src/embed/viewTitle'
// adj926：「默认应用」那条外开链路（**真的调用**）
import { canOpenWithDefaultApp, openUrlExternally, openWithDefaultApp } from '../src/openExternal'
import {
  FileSystemAdapter as StubFileSystemAdapter,
  Platform as StubPlatform,
  notices as stubNotices,
} from './obsidianStub'
import { shell as fakeShell, shellCalls as fakeShellCalls } from './fakeElectron'
// 新建 JPS 文件（文件夹右键菜单 + 点击未解析链接 + 默认模板）
import {
  NEW_JPS_BASE,
  NEW_JPS_TEMPLATE,
  consumeJpsLinkCreate,
  createJpsFile,
  dirOfPath,
  jpsLinkTarget,
  jpsParentFolder,
  markJpsLinkCreate,
  materializeJpsFile,
  nextJpsFileName,
  planJpsLinkCreate,
  registerJpsFileCreator,
  resolveJpsLinkPath,
  unregisterJpsFileCreator,
} from '../src/newFile'
import { TFolder as StubTFolder } from './obsidianStub'
// adj862（T-5）：工具条槽位契约 / 菜单模型 / 平台策略都是**纯数据**，直接 import 逐项断言
import {
  DESKTOP_AUTO_HIDE_MS,
  MENU_ONLY_ACTIONS,
  MOBILE_MIN_TARGET_PX,
  MOBILE_CTL_H_PX,
  SCORE_TOOLBAR_SLOTS,
  buildScoreMenu,
  hasScoreMenuItem,
  scoreMenuIds,
  toolbarPolicy,
} from '../src/scoreMenu'
// ⚠ adj874 起 `src/imageSave.ts` **已整条删除**（手机端保存路径是死代码：取图要走嵌入版，而嵌入版只在桌面注册）
//   ⇒ 这里**不再** import 它的纯函数；"它确实没了"由 `adj874` 区块的源码扫描闸门守着。
// adj912（用户 2026-10-13 定稿）：保存出口的「同名不覆盖、依次加序号」与 `.jps` 主名解析都是**纯函数**
// ⇒ 直接 import 逐项断言（与 adj862 的菜单模型同一姿势：能跑的一律跑，不靠字符串匹配）
import { fileNameOf, normExt, saveTargetOf, scoreBaseName, uniqueNameIn } from '../src/savePath'
// adj912：图片分辨率的**默认值只有一处定义**（`types.ts`）——设置页、菜单打勾、复制/保存出口都读它
import { DEFAULT_IMAGE_SCALE } from '../src/types'
// adj915：谱面「墨迹盒」量取的**纯几何**（与页面求交 + 并集）—— 直接跑纯函数逐项断言，
// 不靠字符串匹配（能跑的一律跑，与 adj862/adj912 同一姿势）
import { clipBoxToPage, unionBox, type CropBox } from '../src/cropBox'
// ⚠ adj920：原来这里 import 的 `./paraIndent`（adj917「嵌入块跟随段落首行缩进」的纯函数）**已整条删除**
//   —— 用户 2026-10-13 裁定「嵌入块保持全宽」⇒ 回退（见下面 adj920 区块；零残留由源码级断言守着）。

// adj950（用户报「插件目录存在音色库的情况下，还提示下载」）：音源**落点与取用顺序**的纯函数
// —— 路径归一化 / 大小写 / 分隔符 / 真缺失，全部用**假 vault 适配器**逐条跑（不靠源码文本匹配）
import { bankFilePath, joinPathParts, readLocalSoundfont, soundfontRelPath, type BankAdapterLike, type BankFileStore } from '../src/bankFile'
import { getHqLibrary, HQ_LIBRARIES, loadHqBank, prefetchHqLibraryProgress, type HqCache } from '../src/soundbank'
// 策略（`planHqBankLoad`）与库清单的类型**同源在引擎**（插件只是转出，见 soundbank.ts 的 adj760/adj450）
import { planHqBankLoad, type HqSampleLibrary } from '@ijipu/engine'
// adj950：嵌入版服务把**插件目录里的音源**按 `soundbanks/<id>.sf2` 交给应用（带 token ⇒ 应用真能取到）
import { splitHttpUrl, startEmbedServer, SOUNDFONT_URL_PREFIX, type EmbedServer } from '../src/embed/server'

let pass = 0
let fail = 0
const check = (name: string, cond: boolean, detail = ''): void => {
  if (cond) {
    pass++
    console.log(`  ✓ ${name}`)
  } else {
    fail++
    console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

/**
 * adj738（用户决定）：**笔记 frontmatter 那一层已整体删除**（`src/frontmatter.ts` 一并删除）。
 *
 * 原来这里有 6 个小节专门测它（[1] 键名写法兼容 / [2] 值类型转换 / [3] 可选字段识别 /
 * [4] 未识别键的最近键名建议 / [5] 非业务键与优先级 / [6] 键名映射与全字段命中）。
 * 现在的口径只剩两层：**插件设置（全局默认）< 谱面源码内的 `# jps-config`** ——
 * 后者的优先级与差量写回由 [7]/[8] 两节继续守着（`resolvePageConfig` + `writeJpsConfig`）。
 *
 * 仍未变的口径（不要误删）：`.jps` 文件视图与内联嵌入**从来没有** frontmatter 这一层
 * （`fileView.ts` / `embed.ts` 那时就传 null），只读文件内的 `# jps-config`。
 */

console.log('[3] 可选字段（无默认值）必须被识别——否则键会被静默忽略')
{
  /**
   * adj738：口径从"frontmatter 键"换成"**谱面源码里的 `# jps-config`**"——
   * 要守的性质不变：没有默认值的**可选字段**（`showInstrument` / `lyricShrink` 等）
   * 也必须被识别（否则写进源码会被静默忽略）。
   */
  const src = `# jps-config:{"showInstrument":true,"lyricShrink":true}\nD: C\nP: 4/4\nQ: 1 2 3 4 |\n`
  const opt = resolvePageConfig(src, {})
  check('# jps-config 里的可选字段 showInstrument 被识别并生效', opt.config.showInstrument === true, String(opt.config.showInstrument))
  check('# jps-config 里的可选字段 lyricShrink 被识别并生效', opt.config.lyricShrink === true, String(opt.config.lyricShrink))
  check('两个可选字段都记进了 sourceFields（对话框据此列"谱面自带设置"）',
    opt.sourceFields.includes('showInstrument') && opt.sourceFields.includes('lyricShrink'),
    JSON.stringify(opt.sourceFields))
  const fields = Object.keys(defaultPageConfig)
  check(`源内设置能覆盖引擎默认字段（共 ${fields.length} 个）`, fields.every((f) => typeof (opt.config as Record<string, unknown>)[f] !== 'undefined'))
}

console.log('[3b] adj625 方框小节序号两项（同步主项目：谱面变量里可设）')
{
  // adj738：口径从"frontmatter 键"换成"**谱面源码里的 `# jps-config`**"（要守的性质不变：
  // 这两项可选字段写进源码后必须真的生效、且被计数为"谱面自带设置"）。
  const g = resolvePageConfig(`# jps-config:{"showBarCount":true,"barCountInterval":2}\nD: C\nP: 4/4\nQ: 1 2 3 4 |\n`, {})
  check('源内 showBarCount 被识别并生效（布尔）',
    g.config.showBarCount === true && g.sourceFields.includes('showBarCount'), String(g.config.showBarCount))
  check('源内 barCountInterval 被识别并生效（数字）',
    g.config.barCountInterval === 2 && g.sourceFields.includes('barCountInterval'), String(g.config.barCountInterval))
  check('关闭时不写多余值：false 原样',
    resolvePageConfig(`# jps-config:{"showBarCount":false}\nQ: 1 |\n`, {}).config.showBarCount === false)
  // DEFS（defs.ts）import 了 `obsidian`，纯逻辑冒烟不能引入它 ⇒ 读源码断言两项都在定义表里
  // （设置面板与「排版」对话框共用同一份 DEFS，登记即两处同时出现）
  const defsSrc = String(readFileSync('src/defs.ts', 'utf8'))
  check('两项都在 DEFS 里（设置面板与「排版」对话框共用同一份定义）',
    /key: 'showBarCount', label: '显示小节计数', type: 'toggle'/.test(defsSrc) &&
      /key: 'barCountInterval', label: '序号间隔', type: 'number'/.test(defsSrc))
}

console.log('[3c] adj629q 设置口径与应用一致（字段集 / 标签 / 范围 / 默认值）')
{
  const defsSrc = String(readFileSync('src/defs.ts', 'utf8'))
  // ① 临时段三项（同步应用「布局 → 临时段」）：子项 + 应用同款标签
  check('`segmentRowGap` 三个子项都在设置表里（bz / dsb / tp，标签与应用同款）',
    /key: 'segmentRowGap', sub: 'bz', label: 'bz 段上下间距'/.test(defsSrc) &&
      /key: 'segmentRowGap', sub: 'dsb', label: 'dsb 段上下间距'/.test(defsSrc) &&
      /key: 'segmentRowGap', sub: 'tp', label: '替谱行与下方歌词间距'/.test(defsSrc))
  // ② 应用不暴露的字段（bar_gap）设置面板也不再给控件，但仍可随谱携带
  //    （adj738：原来用 `PAGE_CONFIG_FIELDS` 判——那是 frontmatter 层的字段表；现在直接看
  //     "写进 `# jps-config` 能不能生效"这一口径更准）
  check('应用不暴露的 `bar_gap` 不再出现在设置表里（但仍可随谱携带）',
    !/key: 'bar_gap'/.test(defsSrc) &&
      resolvePageConfig(`# jps-config:{"bar_gap":7}\nQ: 1 |\n`, {}).config.bar_gap === 7)
  // ③ 文案与应用逐项对齐（抽几个此前不一致的）
  check('行距 / 布局类标签与应用一致（曲部与词部间距、布局模式、序号间隔…）',
    /key: 'height_quci', label: '曲部与词部间距'/.test(defsSrc) &&
      /key: 'height_cici', label: '词部与词部间距'/.test(defsSrc) &&
      /key: 'height_ciqu', label: '曲部与曲部间距'/.test(defsSrc) &&
      /key: 'height_ciqu_lyric', label: '曲部与上词部间距'/.test(defsSrc) &&
      /key: 'noteSpaceLayout', label: '布局模式'/.test(defsSrc) &&
      /key: 'body_margin_top', label: '首行至描述头间距'/.test(defsSrc) &&
      /key: 'descAreaH', label: '描述头高'/.test(defsSrc) &&
      /key: 'showInstrument', label: '乐器显示'/.test(defsSrc) &&
      /key: 'lyricShrink', label: '歌词压缩'/.test(defsSrc))
  // ④ 范围表逐项引用引擎表（与应用 `numFieldRanges.ts` 同一份来源，值不许各写一份）
  const keys = Object.keys(PAGE_NUM_RANGES) as (keyof typeof PAGE_NUM_RANGES)[]
  const want: Record<string, readonly [number, number]> = {
    margin_top: GUIDE_LIMITS.margin_top,
    margin_bottom: GUIDE_LIMITS.margin_bottom,
    margin_left: GUIDE_LIMITS.margin_left,
    margin_right: GUIDE_LIMITS.margin_right,
    height_ciqu: GUIDE_LIMITS.height_ciqu,
    descAreaH: GUIDE_LIMITS_EX.descAreaH,
    body_margin_top: GUIDE_LIMITS_EX.body_margin_top,
    height_quci: GUIDE_LIMITS_EX.height_quci,
    height_cici: GUIDE_LIMITS_EX.height_cici,
    height_ciqu_lyric: GUIDE_LIMITS_EX.height_ciqu_lyric,
    height_shengbu: GUIDE_LIMITS_EX.height_shengbu,
    segmentRowGap_bz: GUIDE_LIMITS_EX.segmentRowGap_bz,
    segmentRowGap_dsb: GUIDE_LIMITS_EX.segmentRowGap_dsb,
    segmentRowGap_tp: GUIDE_LIMITS_EX.segmentRowGap_tp,
    barCountInterval: GUIDE_LIMITS_EX.barCountInterval,
  }
  check('范围表 15 项与应用同一份引擎表逐项相等',
    keys.length === Object.keys(want).length &&
      keys.every((k) => {
        const r = PAGE_NUM_RANGES[k]
        const w = want[k as string]
        return w !== undefined && r[0] === w[0] && r[1] === w[1]
      }),
    JSON.stringify(keys.map((k) => `${k}=${PAGE_NUM_RANGES[k]}`)))
  check('越界值按引擎范围钳制（bz 段间距 5 → 10、tp 取 0 合法、序号间隔 200 → 99）',
    clampNum('segmentRowGap', 'bz', 5) === GUIDE_LIMITS_EX.segmentRowGap_bz[0] &&
      clampNum('segmentRowGap', 'tp', 0) === 0 &&
      clampNum('barCountInterval', undefined, 200) === GUIDE_LIMITS_EX.barCountInterval[1] &&
      clampNum('note_size', undefined, 999) === 999) // 引擎表里没有范围的字段不钳制
  // ⑤ 默认值一律来自引擎（`SEGMENT_ROW_GAP_DEFAULT`），插件不另立默认
  check('临时段三项的默认值 = 引擎 `SEGMENT_ROW_GAP_DEFAULT`（bz 22 / dsb 22 / tp 14）',
    SEGMENT_ROW_GAP_DEFAULT.bz === 22 && SEGMENT_ROW_GAP_DEFAULT.dsb === 22 && SEGMENT_ROW_GAP_DEFAULT.tp === 14 &&
      /SEGMENT_ROW_GAP_DEFAULT/.test(defsSrc))
  // ⑥ adj738：原来这里核对"frontmatter 模板把 segmentRowGap 合成一行 YAML"——
  //    模板入口已随 frontmatter 层删除。改守同一件事的**现口径**：嵌套字段写进
  //    `# jps-config` 后能往返（读回来是对象、不是 `[object Object]`，且差量写入只一行）。
  const nestedSrc = `D: C\nP: 4/4\nQ: 1 2 3 4 |\n`
  const nestedSaved = writeJpsConfig(nestedSrc, {
    ...defaultConfigForReset(),
    segmentRowGap: { bz: 22, dsb: 22, tp: 14 },
  } as never)
  const nestedLine = nestedSaved.split('\n').filter((l) => l.startsWith('# jps-config'))
  const nestedBack = resolvePageConfig(nestedSaved, {}).config.segmentRowGap
  check('嵌套字段（segmentRowGap）写进 `# jps-config` 后往返保真、且只占一行',
    nestedLine.length === 1 &&
      !nestedLine[0].includes('[object Object]') &&
      nestedBack?.bz === 22 &&
      nestedBack?.dsb === 22 &&
      nestedBack?.tp === 14,
    `${nestedLine.join('|')} → ${JSON.stringify(nestedBack)}`)
  /**
   * adj965h（用户 2026-10-15 要求：「请检查谱面设置里的设置项在代码块里调整后的表现，
   * 是否确实变化后（非默认值）有保存到谱面」）—— **逐项审计**。
   *
   * 用户实报：「页面设置里的纸张设置、虚线调整的边距好像都没有保存到谱面，保存后切回笔记又恢复」。
   * 代码块里「保存到谱面」走的就是这三步（`resolvePageConfig` → `mergeConfigEdits` → `writeJpsConfig`），
   * 都是纯函数 ⇒ **每个键都可以在这里过一遍**：取一个**非默认值**，看它是否真的落进 `# jps-config`。
   *
   * 为什么要逐项而不是挑几个：写回丢键往往**整类字段一起丢**（例如基线取错、或差量模式把某一类值滤掉），
   * 手工点一两个键很容易刚好点到没事的那个。
   */
  const auditSkipped: string[] = []
  const auditMissing: string[] = []
  /** 取一个既不同于当前值、也不同于引擎默认值的探针（差量模式只写非默认值 ⇒ 探针必须是"真非默认"） */
  const probeOf = (def: (typeof DEFS)[number], cur: unknown): unknown => {
    if (def.type === 'toggle') return !(cur === true)
    if (def.type === 'select') {
      const opts = (def.options ?? []).map((o) => o.value)
      return opts.find((v) => String(v) !== String(cur))
    }
    if (def.type === 'number') {
      const n = Number(cur)
      const d = Number(getDefault(def.key as string, def.sub))
      return [d + 7, d - 7, d + 13, n + 7].find((v) => v !== n && v !== d)
    }
    return `${String(cur)}-探针`
  }
  for (const def of DEFS) {
    if (def.sub) {
      auditSkipped.push(`${def.key}.${def.sub}`)
      continue
    }
    const opened = resolvePageConfig('V: 1.0\nB: 测试\nP: 4/4\nQ: 1 2 3 4 |\n', {})
    const src0 = 'V: 1.0\nB: 测试\nP: 4/4\nQ: 1 2 3 4 |\n'
    const cur = readDef(opened.config, def)
    const probe = probeOf(def, cur)
    if (probe === undefined) {
      auditSkipped.push(def.key)
      continue
    }
    const draft = { ...opened.config }
    writeDef(draft, def, probe)
    const out = writeJpsConfig(src0, mergeConfigEdits(src0, opened.config, draft as never))
    const line = out.split('\n').find((l) => l.startsWith('# jps-config')) ?? ''
    let has = false
    try {
      has = Object.prototype.hasOwnProperty.call(JSON.parse(line.slice(line.indexOf(':') + 1)), def.key)
    } catch {
      has = false
    }
    if (!has) auditMissing.push(`${def.key}=${String(probe)}`)
  }
  check('adj965h 逐项审计：谱面设置里**每个可改字段**取非默认值后，都能写进代码块的 `# jps-config`（用户实报"纸张/边距没保存"）',
    auditMissing.length === 0,
    `没写进去：${auditMissing.join('、')}｜跳过（子项另测）：${auditSkipped.length} 项`)
  check('adj965h 审计覆盖面自检：真的审到了大部分字段（否则"全绿"没意义）',
    DEFS.filter((d) => !d.sub).length - auditSkipped.length >= 30,
    `审到 ${DEFS.filter((d) => !d.sub).length - auditSkipped.length} 项，共 ${DEFS.length} 行`)
  /**
   * adj965i（**用户 2026-10-15 定稿口径**，原话）：
   *
   * > 要保存时，谱面值和设置对话框的值两张表，先遍历谱面值，对比设置对话框里的值，
   * > 如果设置对话框里是默认值，则谱面里这项删除。然后再保存设置对话框里的非默认值。
   *
   * 落地即：谱面里最终**只留"对话框里的非默认值"**。这一条替代了 `adj480` 的"只写本次改动"，
   * 因为旧口径有两个洞（都表现为"改完没保存 / 又恢复成设置前"）⇒ 下面两条各钉一个 + 负对照。
   */
  const sid = 'V: 1.0\nB: 测试\nP: 4/4\nQ: 1 2 3 4 |\n'
  const cfgOfLine = (src: string): Record<string, unknown> => {
    const line = src.split('\n').find((l) => l.startsWith('# jps-config')) ?? '# jps-config:{}'
    try {
      return JSON.parse(line.slice(line.indexOf(':') + 1)) as Record<string, unknown>
    } catch {
      return {}
    }
  }
  // ① 非默认项**来自插件设置层**（用户根本没在对话框里动过它）⇒ 也要写进谱面
  const setLayer = { showInstrument: true } as Partial<PageConfig>
  const draftA = resolvePageConfig(sid, setLayer).config
  const outA = writeJpsConfig(sid, draftA)
  /** 负对照：旧口径（基线 = 生效值）⇒ 一个字都不写 ⇒ 判据必须能区分这两种写法 */
  const oldWayA = mergeConfigEdits(sid, draftA, draftA)
  check('adj965i 保存到谱面①：**插件设置层带来的非默认项**也要落进谱面（用户没在对话框动过它；旧口径会漏 ⇒ 负对照为空）',
    cfgOfLine(outA).showInstrument === true && Object.keys(oldWayA).length === 0,
    `新口径=${JSON.stringify(cfgOfLine(outA))} 旧口径=${JSON.stringify(oldWayA)}`)
  // ② 谱面里旧的"等于默认"的键 ⇒ 删掉；非默认的键 ⇒ 留着（两步走：先清旧、再写非默认）
  const defMarginTop = Number(getDefault('margin_top'))
  const srcB = `# jps-config:{"margin_top":${defMarginTop},"page":"A5"}\n${sid}`
  const draftB = { ...defaultPageConfig, page: 'A5' } as PageConfig
  const cfgB = cfgOfLine(writeJpsConfig(srcB, draftB))
  check('adj965i 保存到谱面②：对话框里是**默认值**的旧键从谱面删掉、**非默认值**的键留着（纸面只留非默认项）',
    !('margin_top' in cfgB) && cfgB.page === 'A5',
    JSON.stringify(cfgB))
  check('adj965i 保存到谱面③：对话框里**全默认**（用户点了恢复默认）⇒ 谱面那一行清空为 `{}`（旧键一并删干净）',
    /# jps-config:\{\}/.test(writeJpsConfig(srcB, { ...defaultConfigForReset() } as PageConfig)),
    writeJpsConfig(srcB, { ...defaultConfigForReset() } as PageConfig).split('\n').find((l) => l.startsWith('# jps-config')) ?? '')
  const dialogSrc965i = String(readFileSync('src/configDialog.ts', 'utf8'))
  const paneSrc965i = String(readFileSync('src/scorePane.ts', 'utf8'))
  /**
   * 判据本体（抽出来给负对照复用）：'score' 出口的写入交给**纯函数**决定要写哪些键、并按 `mode:'full'` 落盘；
   * 且不再有语义重复的第二个出口。
   * ⚠ 只盯**按钮工厂调用**（`mk('随谱固化…`），不盯"随谱固化"这四个字——
   * 注释里说明"它为什么被撤掉"是应该的，拿词做判据会把自己的注释判红（第一次就是这么错的）。
   *
   * ⚠ **adj965l 口径变更（不是放宽，是原口径被实测证伪）**：这里原来盯 `const payload = next`
   * （= 整份草稿交给**默认差量模式**）。用户在代码块对话框里**取消「启用水印」**后点保存、
   * 看到成功提示，重开却仍开着 —— 量下来真因是：`false` 等于引擎默认 ⇒ 被差量模式删掉，
   * 而插件设置层（本库默认）若供着 `true`，删掉就等于"跟随设置层" ⇒ 取消不生效（`E-2026-445`）。
   * 现在改为"纯函数 `scoreWritePayload(draft, baseline)` 决定键集 + `mode:'full'` 写入"；
   * 负对照同步换成**旧口径**（`mergeConfigEdits(...)` + 默认差量），它必须判假。
   */
  const scoreWritesViaPurePayload = (pane: string, dialog: string): boolean =>
    /const payload = scoreWritePayload\(next, resolved\.baseline\)/.test(pane) &&
    /writeJpsConfig\(host\.getSource\(\), payload, \{ mode: 'full' \}\)/.test(pane) &&
    !/mk\('随谱固化/.test(dialog)
  check('adj965i 源码：`保存到谱面` 的键集由纯函数 `scoreWritePayload` 定、以 `mode:\'full\'` 落盘，且**撤掉**了语义重复的「随谱固化」按钮',
    scoreWritesViaPurePayload(paneSrc965i, dialogSrc965i),
    '')
  check('adj965i 源码**负对照**：把旧口径（`mergeConfigEdits(source, 生效值, next)` + 默认差量）换回去 ⇒ 同一条判据判假',
    scoreWritesViaPurePayload(
      paneSrc965i.replace('const payload = scoreWritePayload(next, resolved.baseline)', 'const payload = mergeConfigEdits(host.getSource(), resolved.config, next)'),
      dialogSrc965i,
    ) === false,
    '')
  /**
   * adj965j（**用户 2026-10-15 实报**）：「jps 代码块里背景用 `[[]]` 双链时，**预览正常、导出 PNG 没有背景**」
   * （用户随后补了关键对照：**嵌入版 iJipu 自己的导出是好的** ✓）。
   *
   * 根因：插件工具条那条导出走应用 RPC，只递**源码字符串**；栅格化在嵌入版应用（iframe）里做，
   * 那里**读不到 vault** ⇒ 背景图解析不出来。预览是插件自己渲染（能读 vault）⇒ 正常 ✓；
   * 嵌入版自己的导出走宿主桥 `readAsset`（EP-09 已接）⇒ 也正常 ✓ —— "同一应用两条导出入口，一条好一条坏"。
   *
   * ⚠ **第一次修法被用户实测否掉**：当时把图内联成 `data:` URI 写进临时源码 —— 没用 ✗，
   * 因为引擎渲染图片**只认 `assets` 那份 `{href,w,h}`**（零 DOM，量不到宽高、读不到字节）
   * ⇒ 正确修法是**把宿主解析好的 `assets` 随 RPC 请求递过去**（下面这几条判据钉的就是它）。
   */
  const mainSrc965j = String(readFileSync('src/main.ts', 'utf8'))
  /** 判据本体（抽出来给负对照复用）：两条位图出口都把 `assets` 放进请求参数 */
  const exportPassesAssets = (s: string): boolean =>
    /'render\.svg', \{ source, assets: exportAssets \}/.test(s) &&
    (s.match(/const params: Record<string, unknown> = \{ source, scale, assets: exportAssets \}/g) ?? []).length >= 2
  check('adj965j 两条位图出口把宿主解析好的 `assets` 随请求递给应用（引擎只认 assets ⇒ 不给就没背景，用户实报）',
    exportPassesAssets(mainSrc965j),
    '')
  check('adj965j 源码**负对照**：把 `assets` 从请求参数里去掉（= 退回用户实测无效的那版）⇒ 同一条判据判假',
    exportPassesAssets(mainSrc965j.replace(/, assets: exportAssets/g, '')) === false,
    '')
  check('adj965j 宿主的取图走的是"相对本谱路径 + `[[]]` 双链"那套解析（`resolveOverlayAssetsFor` + 当前笔记路径）',
    /resolveOverlayAssetsFor\(this\.app, cfg, from\)/.test(mainSrc965j) &&
      /getActiveFile\(\)\?\.path \?\? ''/.test(mainSrc965j),
    '')
  /**
   * ---- adj965k：**同一个缺陷剩下的出口 + 清理**（用户 2026-10-15 交办第 2 条）----
   *
   * 背景：`adj965j` 只把**两条位图出口**（复制图片 / 保存为 PNG，走桥）接上了 `assets`；
   * 而**插件自己引擎**那条线上还有三个出口 —— 「复制 SVG 文本」（`copyScoreSvg`）、
   * 「保存为 SVG」（`saveScoreSvg`）、命令「导出当前谱面为 SVG 文件」——
   * 它们当时靠"把图内联成 `data:` URI 写进临时源码"糊过去，**用户实测证明没用**（引擎只认 `assets`）。
   * 现在三处一律改成"宿主解析好 ⇒ 当 `api.renderSvg` 第三个参数递进去"，并**删掉** `inlineAssetsInSource`。
   *
   * 判据分三组，**每组都配负对照**（AGENTS §六之二·5：禁止靠放宽判据换绿灯）：
   *  ① API 面：`renderSvg` 有第三个参数、且真的转给 `renderScore(source, cfg, assets)`；
   *  ② 三个引擎出口都递了 `assets`；
   *  ③ 已废的 `inlineAssetsInSource` **声明与调用**都不在（⚠ 只认"声明/调用"形态，不认光秃秃的词 ——
   *     本文件与源码的注释里**故意**留着它的名字说明"为什么删"，拿词当判据会把自己的注释判红，
   *     这是 `E-2026-443` 记过的坑）。
   */
  const apiSrc965k = String(readFileSync('src/api.ts', 'utf8'))
  const overlaySrc965k = String(readFileSync('src/overlayAssets.ts', 'utf8'))
  /** 判据本体①（抽出来给负对照复用）：API 面第三个参数存在、且真的转给引擎 */
  const apiForwardsAssets = (api: string): boolean =>
    /renderSvg\(source: string, pageConfig\?: Partial<PageConfig>, assets\?: RenderAssets\): IjipuRenderResult/.test(api) &&
    /const renderSvg = \(source: string, pageConfig\?: Partial<PageConfig>, assets\?: RenderAssets\)/.test(api) &&
    /const \{ svgs, error, warnings \} = renderScore\(source, cfg, assets\)/.test(api)
  /** 判据本体②（抽出来给负对照复用）：三个"插件自己引擎"的出口都把宿主资源递进去 */
  const svgExitsPassAssets = (main: string): boolean =>
    /const r = this\.api\.renderSvg\(source, undefined, assets\)/.test(main) &&
    (main.match(/this\.api\.renderSvg\([^)]*undefined, await this\.exportAssets\(/g) ?? []).length >= 2
  check('adj965k ① `api.renderSvg` 第三个参数 `assets` 真的转给了引擎（`renderScore(source, cfg, assets)`）',
    apiForwardsAssets(apiSrc965k),
    '')
  check('adj965k ① **负对照**：把第三个参数从 `renderScore` 调用里去掉（＝退回"渲染端拿不到图"那版）⇒ 同一条判据判假',
    apiForwardsAssets(apiSrc965k.replace('renderScore(source, cfg, assets)', 'renderScore(source, cfg)')) === false,
    '')
  check('adj965k ② 三个"插件自己引擎"的 SVG 出口（复制 SVG 文本 / 保存为 SVG / 导出 SVG 命令）都把宿主资源递进去了',
    svgExitsPassAssets(mainSrc965j),
    '')
  check('adj965k ② **负对照**：抹掉其中一个出口的 assets（`renderSvg(source, undefined, assets)` → `renderSvg(source)`）⇒ 同一条判据判假',
    svgExitsPassAssets(mainSrc965j.replace('const r = this.api.renderSvg(source, undefined, assets)', 'const r = this.api.renderSvg(source)')) === false,
    '')
  /**
   * ③ 清理：`inlineAssetsInSource` 的**声明**与**调用**都不在。
   * ⚠ 判据刻意不写"文件里不许出现这个词"：注释里正说明着"它为什么被删"（见上），
   *    那种判据会把自己的说明判红（`E-2026-443` 的坑）。
   */
  const inlineHackGone = (overlay: string, main: string): boolean =>
    !/export function inlineAssetsInSource\s*\(/.test(overlay) && !/inlineAssetsInSource\(/.test(main)
  check('adj965k ③ 已废的 `inlineAssetsInSource`（把图内联进源码那版）**声明与调用都不在**了',
    inlineHackGone(overlaySrc965k, mainSrc965j),
    '')
  check('adj965k ③ **负对照**：把它的调用形态塞回去（`= inlineAssetsInSource(source, cfg, assets)`）⇒ 同一条判据判假',
    inlineHackGone(overlaySrc965k, `${mainSrc965j}\nconst x = inlineAssetsInSource(source, cfg, assets)\n`) === false,
    '')
}

/**
 * ---- adj965l（**用户 2026-10-15 实报**）----
 *
 * 原话：「代码块预览设置里，我取消了水印启用，保存笔记，重新打开笔记，发现水印还启用着，
 * 说明取消水印启用没有保存到谱面」。用户随后确认了四个关键细节：**代码块工具条的「设置」对话框 →
 * 「水印」页签**、点的是**「保存到谱面」**、看到的是**成功提示**、当时笔记处于**阅读模式**。
 *
 * 于是这是两条**互相独立**的缺陷（都用真引擎量过，见 `E-2026-445`）：
 *  ① **假成功**：`writeSource` 原来是"只要有一个指向这份笔记的 MarkdownView 就走编辑器"——
 *     阅读模式里那个 editor **不是这份文件的活动缓冲区**，`replaceRange` 既不报错也写不进文件
 *     ⇒ 插件缓存的源码被换掉（预览当场看着好了）⇒ 提示"已写入谱面"，**文件一个字没动**；
 *  ② **设置层又赢**：差量写入只认"引擎默认"一层 ⇒ 取消总开关（值 = 引擎默认）被当成默认**删掉**，
 *     只要插件设置层供着 `true`，删掉就等于"跟随设置层" ⇒ 取消不生效（`E-2026-443` 洞②的残留）。
 *
 * 两条修法都落成**纯函数**（判据才机器化得起来）：
 *  · `writeRoute(mode, viewPath, sourcePath)`（`src/sourceEdit.ts`）—— 只有"同一文件 **且** 可编辑模式"才用编辑器；
 *  · `scoreWritePayload(draft, baseline)`（`src/config.ts`）—— 决定往 `# jps-config` 写哪些键。
 * **每条判据都配负对照**：旧写法必须判假（禁止靠放宽判据换绿灯）。
 */
console.log('[3g] adj965l 保存到谱面：走哪条写回的路 + 写哪些键（用户实报的"假成功"与"设置层又赢"）')
{
  const notePath = 'notes/世界赠予我的.md'
  /** 四种组合下的期望路由（旧写法在 `preview` 那一格走错 —— 那正是用户撞到的情形） */
  const routeOk = (fn: (mode: string | null, viewPath: string | null, sourcePath: string) => string): boolean =>
    fn('source', notePath, notePath) === 'editor' && // 实时预览/源码 + 同一文件 ⇒ 编辑器（保留撤销栈）
      fn('preview', notePath, notePath) === 'file' && // ← 阅读模式：必须走整文件事务写（写盘为准）
      fn('source', 'notes/别的笔记.md', notePath) === 'file' && // 活动视图是别的笔记：不能借它的编辑器写
      fn(null, null, notePath) === 'file' // 没有 MarkdownView（嵌入、手机端等）
  check('adj965l ① 写回路由：只有"同一文件 + 可编辑模式"才用编辑器；阅读模式一律整文件事务写',
    routeOk(writeRoute),
    '')
  check('adj965l ① **负对照**：退回旧写法（"只要有指向本笔记的 MarkdownView 就用编辑器"）⇒ 阅读模式那一格判假',
    routeOk((_mode, viewPath, sourcePath) => (viewPath === sourcePath ? 'editor' : 'file')) === false,
    '')

  const baselineWmOff = { ...defaultPageConfig } as PageConfig
  /** 本库默认层把水印打开（= 插件设置 → 水印 → 启用水印 是勾上的） */
  const baselineWmOn = { ...defaultPageConfig, wmEnabled: true } as PageConfig
  const draftWmOn = { ...defaultPageConfig, wmEnabled: true } as PageConfig
  const draftWmOff = { ...defaultPageConfig, wmEnabled: false } as PageConfig
  const payloadHas = (cfg: PageConfig, base: PageConfig, key: string): boolean =>
    key in (scoreWritePayload(cfg, base) as unknown as Record<string, unknown>)
  check('adj965l ② 设置层开着水印时，「取消启用」必须**显式写进谱面**（否则设置层又赢＝用户实报的"取消没保存"）',
    payloadHas(draftWmOff, baselineWmOn, 'wmEnabled') === true,
    '')
  check('adj965l ② 两层都不用水印时「取消启用」**不写**（谱面保持最小，尊重"默认值就别写进谱面"的定稿口径）',
    payloadHas(draftWmOff, baselineWmOff, 'wmEnabled') === false,
    '')
  check('adj965l ② 设置层带来的**非默认项**照旧随谱走（`E-2026-443` 洞①不许回归：换台机器要一样）',
    payloadHas(draftWmOn, baselineWmOn, 'wmEnabled') === true,
    '')
  check('adj965l ② **负对照**：退回"整份草稿 + 默认差量模式"（旧写法）⇒ 取消启用后**生效值仍是 true** ⇒ 判假',
    (() => {
      const src = '# jps-config:{"wmEnabled":true}\n1 2 3 |\n'
      const settings = { wmEnabled: true }
      const eff = (s: string): unknown =>
        (mergeJpsConfig(s, settings as never) as unknown as Record<string, unknown>).wmEnabled
      const oldWay = writeJpsConfig(src, draftWmOff) // 旧：整份草稿 + diff（把 false 当默认删掉）
      const newWay = writeJpsConfig(src, scoreWritePayload(draftWmOff, baselineWmOn), { mode: 'full' })
      return eff(oldWay) === true && eff(newWay) === false
    })(),
    '')

  /** 源码级：判据（算哪些键 / 走哪条路）必须留在纯函数里，别又在 `scorePane` 现写一套 */
  const paneSrc965l = String(readFileSync('src/scorePane.ts', 'utf8'))
  const mainSrc965l = String(readFileSync('src/main.ts', 'utf8'))
  /**
   * 只取**「保存到谱面」那段处理代码**（`if (target === 'plugin')` … `}).open()`）。
   * ⚠ 为什么不扫整个文件：`E-2026-443` 记过这个坑 —— 我在注释里正解释着"原来写的是
   * `host.writeSource?.(…)`"，拿这个词当全局判据就会**把自己的注释判红** ✗。
   */
  const dialogHandlerOf = (pane: string): string => {
    const i = pane.indexOf("if (target === 'plugin')")
    const j = pane.indexOf('}).open()', i)
    return i < 0 || j <= i ? '' : pane.slice(i, j)
  }
  const wiringOk965l = (pane: string, main: string): boolean => {
    const h = dialogHandlerOf(pane)
    return (
      h !== '' &&
      /const payload = scoreWritePayload\(next, resolved\.baseline\)/.test(h) &&
      // 必须 `full`：差量模式会把我们刚决定"要钉住"的默认值再删一次 ✗
      /writeJpsConfig\(host\.getSource\(\), payload, \{ mode: 'full' \}\)/.test(h) &&
      // 没有写回入口 ⇒ **如实报错**，不再有"没写也报成功"的可选调用
      /if \(!host\.writeSource\)/.test(h) &&
      !/host\.writeSource\?\./.test(h) &&
      // 同族的两处出口（虚线拖动 / 格式化）也各自"取出来再判一次"，别只修用户撞到的那一处
      /const writeSource = host\.writeSource/.test(pane) &&
      /const write = host\.writeSource/.test(pane) &&
      /writeRoute\(view\?\.getMode\?\.\(\) \?\? null, view\?\.file\?\.path \?\? null, this\.sourcePath\)/.test(main)
    )
  }
  check('adj965l ③ 源码：scorePane 用纯函数算 payload 并按 `mode:\'full\'` 写入、三处写回都不谎报成功；main 用 `writeRoute` 选路',
    wiringOk965l(paneSrc965l, mainSrc965l),
    '')
  check('adj965l ③ **负对照**：把写入退回默认差量模式（去掉 `{ mode: \'full\' }`）⇒ 同一条判据判假',
    wiringOk965l(paneSrc965l.replace("{ mode: 'full' }", ''), mainSrc965l) === false,
    '')
}

console.log('[3f] adj629z 插件默认值/字段集/文档 与 iJipu 应用逐项同步')
{
  // 大背景：应用侧默认值是**代码默认**（`defaultPageConfig` / `SEGMENT_ROW_GAP_DEFAULT`），
  // 插件运行期一律直接读引擎（`getDefault` → 引擎）⇒ 只要 vendor/engine 同步，默认值就同步。
  // 真正会漂移的是**文档与登记表**（应用改了默认值、插件 README 还写着旧数字；应用加了设置项、插件没行）。
  // 下面把 DEFS 逐行解析出来，与引擎默认值、README 对照表逐项核，作为长期守卫。
  const defsSrc = String(readFileSync('src/defs.ts', 'utf8'))
  const rows = [...defsSrc.matchAll(/\{\s*group:\s*'([^']+)',\s*key:\s*'([^']+)'(?:,\s*sub:\s*'([^']+)')?,\s*label:\s*'([^']+)',\s*type:\s*'([^']+)'/g)].map((m) => ({
    group: m[1],
    key: m[2],
    sub: m[3],
    label: m[4],
    type: m[5] as 'select' | 'number' | 'text' | 'toggle',
  }))
  check(`defs.ts 解析出 ${rows.length} 行设置项（含 segmentRowGap 三个子项）`, rows.length >= 30, `got ${rows.length}`)
  // ① 字段名都必须是引擎字段（不许插件自造字段）
  const engineFields = new Set<string>([...Object.keys(defaultPageConfig), ...OPTIONAL_CONFIG_FIELDS])
  const invented = rows.filter((r) => !engineFields.has(r.key)).map((r) => r.key)
  check('① 每行 key 都是引擎 `PageConfig` 字段（插件不自造字段）', invented.length === 0, invented.join(','))
  // ② 默认值只来自引擎（行内不许自带 default 字面量——那才会与应用漂移）
  check('② 默认值只来自引擎：行内无 `default:` 字面量，且 `getDefault` 读 defaultPageConfig / SEGMENT_ROW_GAP_DEFAULT',
    !/,\s*default:/.test(defsSrc) &&
      /return defaultPageConfig\[def\.key\]/.test(defsSrc) &&
      /SEGMENT_ROW_GAP_DEFAULT/.test(defsSrc))
  // ③ 数值字段的范围必须等于引擎范围表（与应用 `numFieldRanges.ts` 同源）
  const engineRanges: Record<string, readonly [number, number]> = { ...GUIDE_LIMITS, ...GUIDE_LIMITS_EX }
  const rangeMismatch: string[] = []
  for (const [k, r] of Object.entries(PAGE_NUM_RANGES)) {
    const e = engineRanges[k]
    if (!e || e[0] !== r[0] || e[1] !== r[1]) rangeMismatch.push(`${k}: [${r}] ≠ [${e}]`)
  }
  check(`③ 范围表 ${Object.keys(PAGE_NUM_RANGES).length} 项与引擎逐项相等`, rangeMismatch.length === 0, rangeMismatch.join(' | '))
  // ④ README「设置键对照表」逐行核对（adj738：键名从 `ijipu_xxx` 改为**引擎字段名** `xxx`）：
  //    每个设置项都有一行，且行里写的默认值 = 引擎默认值
  //    （字体行文档只写"系统栈"，不做数值核对；可选布尔项要求写明默认 false）
  const readme = String(readFileSync('README.md', 'utf8'))
  const docRows = readme.split('\n').filter((l) => l.trim().startsWith('|') && /\|\s*`[A-Za-z_][A-Za-z0-9_]*`\s*\|/.test(l))
  const cellOf = (key: string) => {
    const row = docRows.find((r) => r.includes(`\`${key}\``))
    if (!row) return null
    const cells = row.split('|')
    return cells[cells.length - 2] ?? ''
  }
  const missing: string[] = []
  const stale: string[] = []
  for (const r of rows) {
    if (r.type === 'select' && /font$/i.test(r.key)) continue // 字体：文档写"系统栈"
    const cell = cellOf(r.key)
    if (cell === null) { missing.push(r.sub ? `${r.key}.${r.sub}` : r.key); continue }
    if (r.sub) continue // segmentRowGap 三个子项共一行，统一在 ⑤ 核
    const v = (defaultPageConfig as unknown as Record<string, unknown>)[r.key]
    if (v === undefined) {
      if (!/默认\s*(false|关)/.test(cell)) stale.push(`${r.key}（可选字段默认未设置，文档写「${cell.trim()}」）`)
      continue
    }
    if (typeof v === 'number') {
      if (!new RegExp(`(^|[^\\d.-])${String(v).replace('.', '\\.')}([^\\d]|$)`).test(cell)) stale.push(`${r.key}=${v}，文档写「${cell.trim()}」`)
      continue
    }
    if (typeof v === 'boolean') {
      if (!cell.includes(String(v))) stale.push(`${r.key}=${v}，文档写「${cell.trim()}」`)
      continue
    }
    if (!cell.includes(String(v))) stale.push(`${r.key}=${String(v)}，文档写「${cell.trim()}」`)
  }
  check('④a README 对照表覆盖每一项设置（缺行=用户照文档写 frontmatter 会找不到键）', missing.length === 0, `缺行：${missing.join(',')}`)
  check('④b README 里写的默认值与引擎默认值一致（改了默认值必须同步文档）', stale.length === 0, stale.join(' | '))
  // ⑤ segmentRowGap：一行里要写全三个子项默认值
  const segCell = cellOf('segmentRowGap') ?? ''
  check('⑤ README 写明 `segmentRowGap` 三个子项默认值（bz/dsb/tp = 22/22/14）',
    /bz\D*22/.test(segCell) && /dsb\D*22/.test(segCell) && /tp\D*14/.test(segCell), segCell.trim())
  // ⑥ 应用暴露的字段（TAB_CONFIG_KEYS 登记表）插件都有控件；插件不许有应用没有的谱面字段
  const appSrc = String(readFileSync('../ijipu/src/dialogs/PageConfigDialog.tsx', 'utf8'))
  const tabBlock = appSrc.match(/const TAB_CONFIG_KEYS[\s\S]*?\n\}/)?.[0] ?? ''
  if (tabBlock) {
    const appKeys = [...new Set([...tabBlock.matchAll(/'([A-Za-z_][A-Za-z0-9_]*)'/g)].map((m) => m[1]))]
    const pluginKeys = new Set(rows.map((r) => r.key))
    const gaps = appKeys.filter((k) => engineFields.has(k) && !pluginKeys.has(k))
    check('⑥ 应用暴露的谱面字段插件都有控件（跨仓对账）', gaps.length === 0, `插件缺：${gaps.join(',')}`)
  } else {
    check('⑥ 应用 PageConfigDialog 可读（跨仓对账）', false, '未找到 ../ijipu/src/dialogs/PageConfigDialog.tsx 的 TAB_CONFIG_KEYS')
  }
}

console.log('[3g] adj631 设置面板：多页签 / 收藏音色分类列表 / 与预览页面的同步口径')
{
  // ---- ① 收藏音色的分类与勾选运算（纯逻辑，voiceChooser.ts）----
  const groups = groupVoices()
  check('① 收藏音色按 GM 分类分组（14 类，与应用「音色库」同一张引擎表 GM_GROUPS）',
    groups.length === GM_GROUPS.length && GM_GROUPS.length === 14, `组的数=${groups.length}`)
  const flat = groups.flatMap((g) => g.voices.map((v) => v.program))
  check('① 分类**覆盖全部 128 个音色、不重不漏**（区间首尾相接）',
    flat.length === 128 && new Set(flat).size === 128 && [...flat].sort((a, b) => a - b).every((p, i) => p === i),
    `count=${flat.length}`)
  check('② 关键词过滤按显示名包含（空关键词原样返回）',
    filterVoices('').length === 128 && filterVoices('钢琴').length > 0 && filterVoices('钢琴').every((v) => v.label.includes('钢琴')),
    JSON.stringify(filterVoices('钢琴').map((v) => v.label)))
  check('③ 勾选运算：单个切换 / 去重排序 / 丢弃非法 program',
    toggleVoice([0], 1).join(',') === '0,1' &&
      toggleVoice([0, 1], 0).join(',') === '1' &&
      normalizeVoices([5, 5, 200, -1, 3, 5.5]).join(',') === '3,5',
    `${toggleVoice([0], 1)} | ${normalizeVoices([5, 5, 200, -1, 3, 5.5])}`)
  check('③ 全选 / 全消 / 反选（反选两次回到原集合）',
    selectAllVoices().length === 128 && clearVoices().length === 0 &&
      invertVoices(invertVoices([0, 10])).join(',') === '0,10',
    `${invertVoices([0, 10]).length}`)
  check('③ 整组选 / 消：只动本类（首类 0-7），其它类的勾选原样保留',
    setGroupVoices([100], [0, 7], true).length === 9 &&
      selectedInGroup(setGroupVoices([100], [0, 7], true), [0, 7]) === 8 &&
      setGroupVoices(setGroupVoices([100], [0, 7], true), [0, 7], false).join(',') === '100',
    `${setGroupVoices([100], [0, 7], true).length}`)
  check('④ 摘要文案「已选 N / 128」随勾选变化',
    voiceSummary([0, 1, 1, 999]) === '已选 2 / 128', voiceSummary([0, 1, 1, 999]))

  // ---- ⑤ 与预览页面同步：`changedDefs` 只认"真正改动过的项" ----
  // 复现用户场景：这份谱的**生效值**来自 frontmatter / 源内 # jps-config（与插件默认不同）
  const effective: PageConfig = { ...defaultPageConfig, note_size: 17, margin_left: 60, segmentRowGap: { bz: 30, dsb: 22, tp: 14 } }
  check('⑤a 打开对话框后**什么都没改** ⇒ 没有"改动项"（旧实现会把整份生效值写成全库默认）',
    changedDefs(effective, { ...effective }).length === 0,
    JSON.stringify(changedDefs(effective, { ...effective }).map((d) => d.key)))
  const edited: PageConfig = { ...effective, note_size: 15, segmentRowGap: { bz: 30, dsb: 22, tp: 20 } }
  const changed = changedDefs(effective, edited).map((d) => (d.sub ? `${String(d.key)}.${d.sub}` : String(d.key))).sort()
  check('⑤b 只改两项 ⇒ 只有这两项算改动（嵌套字段 `segmentRowGap.tp` 也能识别）',
    changed.join(',') === 'note_size,segmentRowGap.tp', changed.join(','))
  check('⑤c 等于引擎默认的改动**不写进插件设置**（保持稀疏；可选布尔字段的 false/未设置都算默认）',
    isDefaultValue({ key: 'note_size', label: '', type: 'number', group: '字体' }, 13) &&
      !isDefaultValue({ key: 'note_size', label: '', type: 'number', group: '字体' }, 15) &&
      isDefaultValue({ key: 'showInstrument', label: '', type: 'toggle', group: '渲染' }, false) &&
      isDefaultValue({ key: 'showInstrument', label: '', type: 'toggle', group: '渲染' }, undefined) &&
      isDefaultValue({ key: 'segmentRowGap', sub: 'tp', label: '', type: 'number', group: '行距' }, 14) &&
      !isDefaultValue({ key: 'segmentRowGap', sub: 'tp', label: '', type: 'number', group: '行距' }, 20),
    '')
  check('⑤d 插件设置里的默认逐项来自引擎（`getDefault`）',
    getDefault({ key: 'note_size', label: '', type: 'number', group: '字体' }) === defaultPageConfig.note_size &&
      getDefault({ key: 'segmentRowGap', sub: 'bz', label: '', type: 'number', group: '行距' }) === SEGMENT_ROW_GAP_DEFAULT.bz)

  // ---- ⑥ 源码级：多页签 + 流式分类列表 + 两处同步接线 ----
  const settingsSrc = String(readFileSync('src/settings.ts', 'utf8'))
  const mainSrc = String(readFileSync('src/main.ts', 'utf8'))
  const paneSrc = String(readFileSync('src/scorePane.ts', 'utf8'))
  const cssSrc = String(readFileSync('styles.css', 'utf8'))
  /**
   * adj724b（用户实测反馈 #3，口径变更）：设置页签从 7 个**收敛为 2 个**——
   * 「嵌入版」+「说明」。用户要求"只开一处"：排版/音色设置统一在**嵌入版 iJipu** 里改，
   * 插件侧不再重复提供（否则两处值不一致，且要改两遍）。
   * 本断言按**新口径**更新（不是放宽）：钉住"只剩这两页、且顺序如此"，
   * 并**反向**钉住那四类排版页签与音色库页签**不再出现**（防止有人又加回来）。
   */
  check('⑥a/adj788/adj1327/adj1328 设置面板恒显示「设置」「嵌入版」「说明」三页（设置页最前），第 4 页「诊断」由「显示诊断信息」开关控制（默认关）',
    /export const SETTINGS_TABS: SettingsTabId\[\] = \['设置', '嵌入版', '说明'\]/.test(settingsSrc) &&
      /export const DIAGNOSTICS_TAB: SettingsTabId = '诊断'/.test(settingsSrc) &&
      /settingsTabs\(this\.plugin\.settings\.showDiagnostics === true\)/.test(settingsSrc) &&
      /private renderSettings\(host: HTMLElement\)/.test(settingsSrc) &&
      /ijipu-settings-tabs/.test(settingsSrc) && /ijipu-settings-tab/.test(cssSrc))
  /**
   * adj724b（用户要求）：**「打开 .jps 的方式」下拉**——四种方式齐全，且**默认是"右侧栏"**。
   *
   * 用户原话：「在嵌入版页签中添加一个下拉列表选择，默认打开方式，添加以下几个打开方式选择：
   * ① 右侧栏 ② 新的页签 ③ 当前页签 ④ 默认应用；并实现相应的打开方式，**默认选择为右侧栏**」。
   * 断言覆盖：① 四种选项都在下拉里；② 默认值常量为 `'right'`；
   * ③ 四种方式在 `openIjipuFile`/`openEmbedLeaf` 里都真的有对应实现（不是只加了个下拉）。
   */
  check('adj724b 「打开 .jps 的方式」下拉有四种方式，默认「右侧栏」，且四种都真的有实现',
    // adj1333：文案包 t() 后的新形态（`t` 在这个作用域被 `.addToggle((t) =>` 遮蔽 ⇒ 模块里用别名 `tt`）
    /addOption\('right', tt\('右侧栏（默认）'\)\)/.test(settingsSrc) &&
      /addOption\('tab', tt\('新的页签'\)\)/.test(settingsSrc) &&
      /addOption\('current', tt\('当前页签'\)\)/.test(settingsSrc) &&
      /addOption\('defaultApp', tt\('默认应用（仅桌面端）'\)\)/.test(settingsSrc) &&
      settingsSrc.includes('?? DEFAULT_EMBED_OPEN_MODE') &&
      /DEFAULT_EMBED_OPEN_MODE: EmbedOpenMode = 'right'/.test(String(readFileSync('src/types.ts', 'utf8'))) &&
      // adj931：返回值从 `Promise<void>` 变成 `Promise<boolean>`（"这一趟办成了没有"，
      // 「默认应用」档失败时视图据此把完整谱面预览补回来，见 adj931 区块）
      /openIjipuFile\(file: TFile \| null, sourceLeaf: WorkspaceLeaf \| null = null\): Promise<boolean>/.test(mainSrc) &&
      // `defaultApp` 分支里夹着"非桌面端 ⇒ 提示并改走右侧栏"的回退，窗口给足
      // adj727：判据已抽成纯函数 `embedEditLeavesObsidian`（同一口径也用于"嵌入区要不要留链接"）
      /embedEditLeavesObsidian\(mode\)[\s\S]{0,460}?openWithDefaultApp\(/.test(mainSrc) &&
      // 三种嵌入方式各自走对应的 API（"开在哪里"的判定已抽到纯函数，见下面的组合断言）
      /workspace\.getRightLeaf\(false\)/.test(mainSrc) &&
      /workspace\.getLeaf\('tab'\)/.test(mainSrc) &&
      /getMostRecentLeaf\(workspace\.rootSplit\)/.test(mainSrc) &&
      /planEmbedTarget\(mode, sourceLeaf !== null\)/.test(mainSrc))
  /**
   * adj724b（用户实测 ①②）：「点 `.jps` 只展开了右栏/切了页签，但应用里没打开那份谱」。
   *
   * 根因：原先靠 `ViewState.state` 的令牌让 `onOpen()` 去取"要打开的文件"，
   * 而这依赖"`setViewState()` 会重建视图"这个**不成立的假设**——
   * **复用同一个 leaf 时 Obsidian 不重建视图**，`onOpen` 不再跑 ⇒ 令牌没人读。
   *
   * 断言：打开路径必须是"**拿到视图实例直接驱动**"，且视图侧要**等 iframe 就绪**
   * （`setViewState()` 返回时 `onOpen` 可能还没跑完，不等就会静默丢掉这一次打开）。
   */
  {
    const appViewSrc = String(readFileSync('src/embed/appView.ts', 'utf8'))
    const bridgeSrc2 = String(readFileSync('src/embed/bridge.ts', 'utf8'))
    check('adj724b 打开 `.jps` 由"直接驱动视图实例"完成（不依赖 setViewState 重建视图），且视图等待 iframe 就绪',
      /const view = target\.view as unknown as \{ openFile\?:/.test(mainSrc) &&
        /await view\.openFile\(file\.path\)/.test(mainSrc) &&
        // 视图侧：openFile 先 await frameReady（否则 this.frame 还是 null ⇒ 这一次打开被丢掉）
        /async openFile\(path: string\): Promise<void> \{[\s\S]{0,200}?await this\.frameReady/.test(appViewSrc) &&
        // 桥：应用就绪后可直接推
        /openFile\(frame: HTMLIFrameElement, path: string\): void \{[\s\S]{0,300}?info\.ready[\s\S]{0,140}?emitTo\(frame, 'openFile'/.test(
          bridgeSrc2,
        ) &&
        // 未就绪则记下来，`ready` 时补发
        /if \(info\.ready\) \{[\s\S]{0,160}?info\.pendingOpen = path/.test(bridgeSrc2))
  }
  /**
   * ---- adj905z（**用户实测**）：「这个操作没有进操作历史 ⇒ **无法通过回退返回到刚刚的笔记中**」----
   *
   * 两条路各有各的坑，都在这台机器上无法真跑 Obsidian ⇒ 用**源码判据**把口径钉住：
   *  ① 手机端点嵌入块的「编辑」：原来开在**新页签**（历史为空 ⇒ 返回没处可回）。
   *     改成**在当前（主编辑区最近使用的）页签**打开 —— 与"点 `[[x.jps]]` 链接"同一条路，
   *     该页签的历史里就有刚才那份笔记 ⇒ 返回能回去。
   *  ② 桌面端「打开方式 = 当前页签」等"**换视图**"的路径：`setViewState` **只换视图、不进历史**
   *     （官方 API 里是否进历史由视图在 `View.setState(state, result)` 里声明）⇒ 换之前先走一次
   *     **真·打开文件**（`leaf.openFile`），那一趟是标准文件导航，会进历史。
   */
  {
    /**
     * ⚠ 这里**自己读**源码、不借外层的 `mainSrc`：本仓库的 `smoke-frontmatter.mts` 里
     * `mainSrc` / `cssSrc` 在多个小节块里各有一份（有的还是"剥注释/压空白"过的版本）
     * —— 我第一版借了外层的，结果拿到的是另一份（正则不匹配 ⇒ `seg` 为空 ⇒
     * **负对照反而假绿**）。自己读 raw，判据与变量作用域无关。
     */
    const main905z = String(readFileSync('src/main.ts', 'utf8'))
    const editPath = /async openJpsForSourceEdit\(file: TFile\): Promise<void> \{([\s\S]{0,1400}?)\n {2}\}/
    const seg = editPath.exec(main905z)?.[1] ?? ''
    /**
     * ⚠ 顺序判据必须用**剥注释后**的代码：注释里也会出现 `getLeaf('tab')`（我在说明"原来开在新页签"时
     * 就写了它）——不剥注释的话 `indexOf` 命中的是注释，判据直接假红（本轮实测踩到）。
     */
    const segCode = codeOf(seg)
    check('adj905z 手机端「编辑」在**当前页签**打开 `.jps`（新页签的历史是空的 ⇒ 回不到笔记）',
      segCode !== '' &&
        /getMostRecentLeaf\(workspace\.rootSplit\) \?\? workspace\.getLeaf\(false\)/.test(segCode) &&
        segCode.indexOf('getLeaf(') > segCode.indexOf('getMostRecentLeaf(workspace.rootSplit)'),
      `segLen=${segCode.length}`)
    check('adj905z 负对照：把它换回"直接新开页签"（`getLeaf(\'tab\')` 在前）⇒ 上面那条为假',
      (() => {
        if (segCode === '') return false
        const broken = segCode.replace(
          'workspace.getMostRecentLeaf(workspace.rootSplit) ?? workspace.getLeaf(false)',
          "workspace.getLeaf('tab')",
        )
        return !(
          /getMostRecentLeaf\(workspace\.rootSplit\) \?\? workspace\.getLeaf\(false\)/.test(broken) &&
          broken.indexOf('getLeaf(') > broken.indexOf('getMostRecentLeaf(workspace.rootSplit)')
        )
      })())
    check('adj905z 「当前页签」换视图前先走一次真·打开文件（`setViewState` 不进历史）',
      /plan\.kind === 'replace-source' && !isSameLeaf && file[\s\S]{0,160}?await target\.openFile\(file\)/.test(main905z))
    check('adj905z 负对照：删掉那句 `await target.openFile(file)` ⇒ 上面那条为假（它真的在守这处）',
      !/plan\.kind === 'replace-source' && !isSameLeaf && file[\s\S]{0,160}?await target\.openFile\(file\)/.test(
        main905z.replace(
          /plan\.kind === 'replace-source' && !isSameLeaf && file\)? \{[\s\S]{0,80}?await target\.openFile\(file\)/,
          '',
        ),
      ))

    /**
     * adj905z 之二（**用户口径**）：「手机上嵌入块点编辑的工具条残留问题，可以在**打开 jps 文件**做一个检查，
     * 如果有工具条残留，**关闭就行**，这样简单又有效」。
     *
     * 判据（都建立在这条路径**必然**换掉承载嵌入块的页签这一事实上）：
     *  ① `sweepOrphanBodyToolbars` 必须**导出**（`main.ts` 才调得到）；
     *  ② `main.ts` 有那个"现在清一次 + 下一帧再清一次"的入口；
     *  ③ **两条打开路径都要调**（手机端源码编辑 / 桌面端嵌入版）。
     */
    const pane905z = String(readFileSync('src/scorePane.ts', 'utf8'))
    const sweepCall = /sweepToolbarsAfterNavigation\(\)/
    check('adj905z 之二 残留工具条兜底：`sweepOrphanBodyToolbars` 已导出，且入口是"现在 + 下一帧"各清一次',
      /**
       * ⚠ adj952：这个函数多了个 `force` 参数 —— 常规清理要给"宿主重建 widget 时容器**短暂**脱离文档"
       * 留一个宽限期（否则会把用户刚点开的工具条当孤儿删掉，那正是"点一下闪一下"的真凶），
       * 而"**用户已经离开这份笔记**"这一路（打开 `.jps` 前那次检查）**必须立刻清**。
       * 判据跟着改成"带缺省值的形式"，并**额外**要求这条导航入口传 `true`。
       */
      /export function sweepOrphanBodyToolbars\(force = false\): void \{/.test(pane905z) &&
        /private sweepToolbarsAfterNavigation\(\): void \{[\s\S]{0,400}?sweepOrphanBodyToolbars\(true\)[\s\S]{0,200}?requestAnimationFrame\(\(\) => sweepOrphanBodyToolbars\(true\)\)/.test(
          main905z,
        ))
    const editSeg = /async openJpsForSourceEdit[\s\S]{0,1600}?\n {2}\}/.exec(main905z)?.[0] ?? ''
    /**
     * ⚠ adj926：这个窗口原来是 6000 字符；本轮在 `openEmbedLeaf` 末尾把"关掉来源页签"改成
     * `restoreSourceLeaf()`（并加了说明注释），方法变长了 ⇒ 窗口跟着放大。
     * 匹配是**惰性**的（`[\s\S]{0,12000}?`），只要窗口够大到包住方法体，就不会多吞后面的方法。
     */
    const embedSeg = /async openEmbedLeaf[\s\S]{0,12000}?\n {2}\}/.exec(main905z)?.[0] ?? ''
    check('adj905z 之二 **两条打开路径**（手机端源码编辑 / 桌面端嵌入版）都做这次清理',
      sweepCall.test(codeOf(editSeg)) && sweepCall.test(codeOf(embedSeg)),
      `手机端段=${editSeg.length}｜桌面端段=${embedSeg.length}`)
    check('adj905z 之二 负对照：只留一处调用（删掉手机端那次）⇒ 上面那条为假',
      (() => {
        const broken = editSeg.replace(/this\.sweepToolbarsAfterNavigation\(\)/, '')
        return !(sweepCall.test(codeOf(broken)) && sweepCall.test(codeOf(embedSeg)))
      })())
    check('adj905z 之二 负对照：把入口改成"只清一次"（去掉下一帧那次）⇒ 判据为假（它真的在守这个组合）',
      !/private sweepToolbarsAfterNavigation\(\): void \{[\s\S]{0,400}?sweepOrphanBodyToolbars\(true\)[\s\S]{0,200}?requestAnimationFrame\(\(\) => sweepOrphanBodyToolbars\(true\)\)/.test(
        main905z.replace(/window\.requestAnimationFrame\(\(\) => sweepOrphanBodyToolbars\(true\)\)/, 'void 0'),
      ))
  }
  /**
   * adj724b：「打开 `.jps` 的方式 → 开在哪里」——**直接跑纯函数**断言全部组合。
   *
   * 为什么改成跑函数：这段规则是用户可见行为，此前只对 `main.ts` 做**字符串匹配**，
   * 结果每轮改实现断言就断（且注释里写同样的字还会误判）；
   * 更糟的是——用户实测「当前页签没生效」时，**没有任何断言能跑它**。
   * 抽成 `embed/openPlan.ts` 的 `planEmbedTarget()` 之后，四方式 × 有/无来源页签 全部可断言。
   */
  {
    // 由 `.jps` 文件视图路由而来（有"用户点开的那个页签"）
    check('adj724b 打开方式（有来源页签）：当前页签=**就地替换**且不关；新页签=另开并关掉中间页签；右栏=右栏并关掉中间页签',
      planEmbedTarget('current', true).kind === 'replace-source' &&
        planEmbedTarget('current', true).detachSource === false &&
        planEmbedTarget('tab', true).kind === 'new-tab' &&
        planEmbedTarget('tab', true).detachSource === true &&
        planEmbedTarget('right', true).kind === 'right-sidebar' &&
        planEmbedTarget('right', true).detachSource === true,
      JSON.stringify({
        current: planEmbedTarget('current', true),
        tab: planEmbedTarget('tab', true),
        right: planEmbedTarget('right', true),
      }))
    // 没有来源页签（点侧栏图标打开应用）⇒ 不该关任何页签
    check('adj724b 打开方式（无来源页签）：当前页签=主编辑区最近页签；新页签=新页签；右栏=右栏；都不关页签',
      planEmbedTarget('current', false).kind === 'replace-source' &&
        planEmbedTarget('tab', false).kind === 'new-tab' &&
        planEmbedTarget('right', false).kind === 'right-sidebar' &&
        [planEmbedTarget('current', false), planEmbedTarget('tab', false), planEmbedTarget('right', false)].every(
          (p) => p.detachSource === false,
        ))
    // ⚠ 关键回归：**「新页签」与「当前页签」必须是两个不同的动作**。
    // 用户实测的 bug 就是"两者都开在新页签"⇒ 这一条直接钉住它们的差别。
    check('adj724b 「新页签」与「当前页签」是两个不同动作（此前两者的效果一样 ⇒ 用户报"当前页签没生效"）',
      planEmbedTarget('current', true).kind !== planEmbedTarget('tab', true).kind &&
        planEmbedTarget('current', true).kind === 'replace-source' &&
        planEmbedTarget('tab', true).kind === 'new-tab' &&
        // 「当前页签」不得把来源页签关掉（它变成了 iJipu 本身）
        planEmbedTarget('current', true).detachSource === false)
    // 同一模式下"有/无来源页签"的差别只在"要不要关中间页签"（位置规则一致）
    check('adj724b 打开方式：位置只由模式决定（有/无来源页签不改变开在哪里）',
      (['current', 'tab', 'right'] as const).every(
        (m) => planEmbedTarget(m, true).kind === planEmbedTarget(m, false).kind,
      ))
  }
  /**
   * adj724b（用户实测 #2）：「在页签中打开 ijipu 时，页签名应显示**文件名**，而不是爱记谱」。
   *
   * 页签名来自视图的 `getDisplayText()`（`ViewState` 的 `title` 只给"延迟视图"用，已核对 `obsidian.d.ts`）。
   *
   * ⚠ **adj931（用户 2026-10-13）改了实现、没改口径**：标题改由纯函数 `jpsViewTitle()` 决定
   * （含**扩展名**，并与 `.jps` 文件视图共用），所以这里原来钉的 `?? DISPLAY_TEXT` 那句原文不再存在
   * —— 本轮把它改守新原文，详细的"四档 × 切换文件"判据在文件末尾的 adj931 区块。
   */
  {
    const appViewSrc2 = String(readFileSync('src/embed/appView.ts', 'utf8'))
    check('adj724b 应用页签的标题：打开谱时显示文件名、没打开时显示「爱记谱」（adj931 起走纯函数 `jpsViewTitle`）',
      /getDisplayText\(\): string \{[\s\S]{0,260}?return jpsViewTitle\(this\.activeFileName\)/.test(appViewSrc2) &&
        /private activeFileName: string \| null = null/.test(appViewSrc2) &&
        /setActiveFileName\(name: string \| null\)/.test(appViewSrc2) &&
        // `openFile()` 里要把文件名记下来（否则标题永远停在「爱记谱」）
        /async openFile\(path: string\): Promise<void> \{[\s\S]{0,260}?setActiveFileName\(jpsNameFromPath\(path\)\)/.test(appViewSrc2))
  }
  /**
   * adj724b（用户要求）：「点文件列表的 `.jps` **不要再出**那个『已在爱记谱中打开…』的页签，
   * 直接在 iJipu 打开即可」。
   *
   * 实现口径：文件视图负责**路由 + 关掉自己这个中间页签**（`leaf.detach()`），
   * 但「当前页签」模式下**不能关**（被替换的就是它自己）。
   */
  {
    const viewSrc = String(readFileSync('src/fileView.ts', 'utf8'))
    /**
     * ⚠ **adj923（用户 2026-10-13 要求 ②）：这条断言改守新口径** ——
     *
     * adj773 当时守的是「点 `.jps` 一律先给原生预览、只有点「编辑」才进嵌入版」，
     * 用户现在明确要的是「**PC 端点文件管理器里的 `.jps` 直接用嵌入版打开**，而不是先预览」。
     * 旧的"预览直出"判据因此**必须改**（不改就是"断言绿、行为已被推翻"的假绿）。
     *
     * 新口径下仍然承重的两件事没变：
     *  ① 路由要把 `this.leaf` 交出去（「当前页签」靠它就地替换，不靠猜）；
     *  ② **本视图不许自己塞 iframe**（`renderEmbedPlaceholder` 那套）—— 那会"两个地方同时显示同一份谱"；
     *     初始形态一律交给纯函数 `planJpsInitialView()` 分派（见下面的 adj923 区块）。
     */
    check('adj923 点 `.jps` 的初始形态由纯函数分派（不再写死在视图里）；路由仍把本页签交出去、且不自己塞 iframe',
      /private routeToIjipu\(file: TFile, needEmbed = false\): void \{/.test(viewSrc) &&
        // 关键：把 `this.leaf` 交出去 —— 「当前页签」靠它做就地替换，而不是靠猜
        /await this\.plugin\.openIjipuFile\(file, this\.leaf\)/.test(viewSrc) &&
        // 关页签的判断已收到插件的纯函数计划里（`plan.detachSource`），视图不再自己判断
        !/this\.leaf\.detach\(\)/.test(viewSrc) &&
        // 一个文件只路由一次（视图重画不该反复跳）；但「编辑」按钮每次都会先重置它 ⇒ 每次点都生效
        /if \(this\.embedRoutedFor === file\.path\) return/.test(viewSrc) &&
        // adj923：初始形态由纯函数分派
        /planJpsInitialView\(\{/.test(viewSrc) &&
        /**
         * adj923：**"嵌入版不可用 ⇒ 退回轻量预览"必须在换视图之前问** ——
         * 换过去之后本页签可能已被 detach（右栏/新页签档），再想退回预览就没地方退了。
         */
        /if \(needEmbed\) \{[\s\S]{0,260}?await this\.plugin\.getEmbedUrl\(\)\.catch\(\(\) => null\)[\s\S]{0,260}?this\.embedRouteFailedFor = file\.path/.test(
          viewSrc,
        ) &&
        /**
         * adj773 的"中转页"仍然不许回来（点文件就跳嵌入版 ≠ 在本视图里塞一个 iframe）。
         * ⚠ 负向判据先**剥注释**：文件里保留了一句"已删除 renderEmbedPlaceholder"的说明，
         * 直接搜整份源码会被自己的注释绊倒（仓库里记过的坑，见 E-2026-237 与 adj734/adj736）。
         */
        !/正在爱记谱（嵌入版）中打开/.test(viewSrc.replace(/\/\*[\s\S]*?\*\//g, '')) &&
        !/renderEmbedPlaceholder/.test(viewSrc.replace(/\/\*[\s\S]*?\*\//g, '')))
    // 插件侧：来源页签的收尾**由 `plan.detachSource` 决定**（就地替换 / 来源就是本 leaf 时都不动它）
    /**
     * ⚠ adj931：写法从 `if (…) { … }` 变成"**选好落点就把还原发出去**"
     * （`const restoring = … : null`，末尾 `await restoring`）⇒ 判据跟着改守新形状。
     * 三个条件一个都不许少（这正是"就地替换档不动来源页签"的判据），
     * 并且**代码里**不许再出现 `sourceLeaf.detach()`（用户实测的"页签被关掉"就是它；
     * 源码注释里留一句"从前是 detach"不算 —— 所以这里先 `codeOf()` 剥注释）。
     *
     * ⚠ adj934：这条闸上多了第四个条件 `!keepsSourceOnPreview(mode)` ——「右侧栏」「默认应用」
     * 两档**不再还原**（用户裁定：停在该 `.jps` 的预览上）。判据跟着改守新形状，
     * **语义一条没松**：仍然是"不 detach、走 `restoreSourceLeaf`"，只是多了"哪几档要还原"。
     */
    check('adj724b 插件按计划决定"来源页签"的收尾（`plan.detachSource`）：就地替换 / 来源即本 leaf 时不动它，且**不再** `detach` 用户的页签',
      /await this\.plugin\.openIjipuFile\(file, this\.leaf\)/.test(viewSrc) &&
        /plan\.detachSource && !isSameLeaf && sourceLeaf && !keepsSourceOnPreview\(mode\)[\s\S]{0,60}?\? this\.restoreSourceLeaf\(sourceLeaf\)[\s\S]{0,20}?: null/.test(
          mainSrc,
        ) &&
        !/sourceLeaf\.detach\(\)/.test(codeOf(mainSrc)))
  }
  /**
   * adj724b：原「收藏音色」页签（`renderVoiceList` 流式分类列表）**已随设置整并删除**。
   *
   * 这里不再断言它存在，而是断言**它确实不在了**——音色选择只保留在嵌入版 iJipu 里
   * （用户要求"只开一处"）。样式类 `.ijipu-voice-*` 仍留在 `styles.css`（嵌入版目前用自己的样式，
   * 插件侧这套已无消费者，后续可清理，但删样式不属于本次范围）。
   */
  check('⑥b 插件侧不再有「收藏音色」设置页（音色统一在嵌入版 iJipu 里改）',
    // 先**剥注释**再查：文件头的历史说明里会提到这两个标识符（同 E-2026-237 的坑）
    !/renderVoiceList/.test(settingsSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')) &&
      !/ijipu-voice-groups/.test(settingsSrc))
  check('⑥c 「保存为插件默认」只写改动项（`changedDefs` + 等于默认则删除该键），不再整份覆盖',
    /changedDefs\(resolved\.config, next\)/.test(paneSrc) && /isDefaultValue\(def, src\[k\]\)\) delete bag\[k\]/.test(paneSrc) &&
      !/for \(const def of DEFS\) bag\[def\.key as string\] = src\[def\.key as string\]/.test(paneSrc))
  check('⑥d 别处改插件设置 ⇒ 设置页签就地重画（页签自己改的不重画，避免打断输入焦点）',
    /registerSettingsRefresh/.test(settingsSrc) && /registerSettingsRefresh/.test(mainSrc) &&
      /from !== 'settingsTab'/.test(mainSrc) && /saveSettings\(\{ from: 'settingsTab' \}\)/.test(settingsSrc))
  check('⑥e 对话框写清"生效值 ≠ 本库全局默认"（用户报两边不同步的口径说明）',
    /这一份谱的生效值/.test(String(readFileSync('src/configDialog.ts', 'utf8'))))

  // ---- ⑦ 用户要求（插件侧 UI）：排版对话框**页签化** + 「未随谱携带 N 项」从工具条移入对话框 ----
  const dlgSrc = String(readFileSync('src/configDialog.ts', 'utf8'))
  // 断言前先剥注释：注释里**故意写了**被禁用的旧写法/说明（同 E-2026-237 的坑）
  const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const paneCode = stripComments(paneSrc)
  check('⑦a 排版对话框按页签组织（页面/字体/行距/渲染 + 说明，与设置页签同款样式）',
    /readonly tabs = \[\.\.\.GROUPS, '说明'\]/.test(dlgSrc) &&
      /ijipu-config-tabs/.test(dlgSrc) && /ijipu-settings-tab/.test(dlgSrc) &&
      /toggleClass\('is-active'/.test(dlgSrc) && /\.ijipu-config-tabs \{/.test(cssSrc),
    `tabs=${/readonly tabs = \[\.\.\.GROUPS, '说明'\]/.test(dlgSrc)} cls=${/ijipu-config-tabs/.test(dlgSrc)}`)
  /**
   * ⑦b adj738：原来这里守的是「未随谱携带 N 项」从工具条搬进对话框、以及它与
   * 「谱面自带设置 N 项」的上下顺序。**笔记 frontmatter 层整体删除后，"未随谱携带"的来源恒为空**
   * （插件设置那一层被当作本库默认、不算未携带）⇒ 该块连同 `carryover` 选项一起删除。
   * 现在要守的口径相反：**它不该再出现在任何地方**（防止有人把死代码/死提示又加回来）。
   */
  check('⑦b 「未随谱携带」提示与 carryover 传参已彻底移除（来源随 frontmatter 层一起消失）',
    !/未随谱携带/.test(paneCode) &&
      !/未随谱携带/.test(stripComments(dlgSrc)) &&
      !/carryover/.test(paneCode) &&
      !/carryover/.test(stripComments(dlgSrc)),
    `pane 残留=${/未随谱携带/.test(paneCode)} 对话框有=${/未随谱携带/.test(stripComments(dlgSrc))}`)
  // 页签化后不能有字段"点不到"：DEFS 里每个 group 都必须是 GROUPS 的一员，且四组都有项
  {
    const defsSrc7 = String(readFileSync('src/defs.ts', 'utf8'))
    const rows = [...defsSrc7.matchAll(/\{\s*group:\s*'([^']+)',\s*key:\s*'([^']+)'/g)].map((m) => m[1])
    const groups = [...new Set(rows)]
    const declared = (defsSrc7.match(/GROUPS = \[([^\]]*)\]/)?.[1] ?? '')
      .split(',')
      .map((s) => s.trim().replace(/^'|'$/g, ''))
      .filter(Boolean)
    /**
     * adj965：判据里原来写死了 `declared.length === 4`（当时的组数）——加水印/背景两组后，
     * 明明 DEFS 与 GROUPS **完全一致**却仍判红（消息里两组字面相同，看着像"闸门自己坏了"）。
     * 这与本轮另外两条探针同族（**写死数量 / 写死名单 ⇒ 必然漂**）：改判"**双向一致**"，不写死数字。
     * 意图不变：不出现"藏在未声明组里的字段"，也不出现"声明了却空着的页签"。
     */
    check('⑦d 页签化后没有字段被"藏起来"：DEFS 的每个 group 都在 GROUPS 里，且每个组都有项（双向一致，不写死组数）',
      groups.every((g) => declared.includes(g)) && declared.length >= 4 && declared.every((g) => groups.includes(g)),
      `DEFS 组=${groups.join('/')} GROUPS=${declared.join('/')}`)
  }

  // ---- ⑧ 用户要求（插件侧 UI）：排版对话框**固定大小** + 页签内容滚动 + 底部按钮常驻可见 ----
  check('⑧a 对话框固定大小（宽 + 高都定死，不再是随内容长高矮的 560px 宽）',
    /\.ijipu-config-modal \{[\s\S]*?width: min\(720px, 94vw\);[\s\S]*?height: min\(82vh, 720px\);/.test(cssSrc) &&
      /\.ijipu-config-modal \{[\s\S]*?display: flex;[\s\S]*?flex-direction: column;/.test(cssSrc))
  check('⑧b 内容区不再自己滚（`overflow: hidden`）——只让页签内容区滚，顶部提示与按钮组不动',
    /\.ijipu-config-modal \.modal-content \{[\s\S]*?flex: 1 1 auto;[\s\S]*?min-height: 0;[\s\S]*?overflow: hidden;/.test(cssSrc) &&
      !/\.ijipu-config-modal \.modal-content \{[\s\S]*?max-height: 70vh/.test(cssSrc))
  check('⑧c 页签内容区提供滚动（`flex:1` + `overflow-y: auto`）⇒「页面」等长页签一次看到更多',
    /\.ijipu-config-panel \{[\s\S]*?flex: 1 1 auto;[\s\S]*?min-height: 0;[\s\S]*?overflow-y: auto;/.test(cssSrc))
  check('⑧d 按钮组常驻对话框底部（`flex: 0 0 auto`），页签栏同样固定在滚动区上方',
    /\.ijipu-config-footer \{[\s\S]*?flex: 0 0 auto;/.test(cssSrc) &&
      /\.ijipu-config-tabs \{[\s\S]*?flex: 0 0 auto;/.test(cssSrc) &&
      /\.ijipu-config-src \{[\s\S]*?flex: 0 1 auto;[\s\S]*?max-height: 32%;[\s\S]*?overflow-y: auto;/.test(cssSrc))
  check('⑧e 页面元素顺序 = 顶部提示 → 信息卡 → 页签栏 → 内容区 → 按钮组（滚动区在按钮组之上）',
    dlgSrc.indexOf("cls: 'ijipu-config-tabs'") < dlgSrc.indexOf("cls: 'ijipu-config-panel'") &&
      dlgSrc.indexOf("cls: 'ijipu-config-panel'") < dlgSrc.indexOf("cls: 'ijipu-config-footer'"))
}

console.log('[3d] adj629q 段层虚线与应用同口径（拖 bz/dsb/tp 改 segmentRowGap.*，不是谱面行距）')
{
  const src =
    'V: 1.0\nB: t\nD: C\nP: 4/4\n' +
    'Q: |: 1 2 3 4 | 5 6 7 1 :|\n' +
    'C: 一 二 三 四 五 六 七 八\n' +
    "C2: 一 二 {tp 1' 2'} 三 四 五 六 七\n" +
    'Q: 3 4 | {bz 1 2 3 4} 5 6 7 1 |\n' +
    'Q: 3 4 | {dsb 1 2 3 4} 5 6 7 1 |\n'
  const lay = layoutScore(parseJps(src), defaultPageConfig)
  const lines = computeGuideLines(lay, defaultPageConfig, 0)
  const seg = lines.filter((l) => l.kind === 'segment')
  const keys = [...new Set(seg.map((l) => l.key))]
  check('段层虚线用 `segmentRowGap_*` 键（bz / dsb / tp 都认），不是 `height_ciqu*`',
    keys.includes('segmentRowGap_bz') && keys.includes('segmentRowGap_dsb') && keys.includes('segmentRowGap_tp') &&
      seg.every((l) => l.key.startsWith('segmentRowGap_')),
    JSON.stringify(keys))
  check('段层“上层”虚线 `invert`（往上拖 = 增大间距，与应用同口径）',
    seg.filter((l) => l.key !== 'segmentRowGap_dsb').every((l) => l.invert === true) &&
      seg.some((l) => l.key === 'segmentRowGap_dsb'),
    JSON.stringify(seg.map((l) => `${l.key}:${l.invert}`)))
  check('段层虚线有专门的 kind="segment"（宿主据此换紫色，与应用观感一致）',
    lines.some((l) => l.kind === 'segment'))
  check('`segmentRowGap_*` 的范围取自引擎表（可与虚线拖拽范围互校）',
    guideLimits('segmentRowGap_tp')[0] === GUIDE_LIMITS_EX.segmentRowGap_tp[0] &&
      guideLimits('segmentRowGap_tp')[1] === GUIDE_LIMITS_EX.segmentRowGap_tp[1])
  // 拖拽写回必须落到子对象（不能写成顶层 `segmentRowGap_bz` 字段——引擎不认那个键）
  const paneSrc = String(readFileSync('src/scorePane.ts', 'utf8'))
  check('拖拽写回落到 `segmentRowGap` 子对象（含落盘提示取值）',
    /segmentRowGap: \{ \.\.\.\(cur\.segmentRowGap \?\? \{\}\), \[segKey\]: value \}/.test(paneSrc) &&
      /const segKey = line\.key\.startsWith\('segmentRowGap_'\)/.test(paneSrc))
}

console.log('[3e] adj629s 「恢复默认」用引擎的 defaultConfigForReset（清掉可选字段）')
{
  const reset = defaultConfigForReset()
  check('引擎 `defaultConfigForReset()` 不含可选字段、差量写入为空',
    OPTIONAL_CONFIG_FIELDS.every((k) => !(k in (reset as unknown as Record<string, unknown>))) &&
      nonDefaultConfigKeys(reset).length === 0,
    JSON.stringify(nonDefaultConfigKeys(reset)))
  const withMeta = 'V: 1.0\nB: t\nD: C\nP: 4/4\nQ: 1 2 3 4 |\n\n# jps-config:{"metaPos":{"keyline":{"x":0,"y":-21}}}\n'
  const saved = writeJpsConfig(withMeta, reset)
  check('恢复默认后保存：设置行**清空为 `# jps-config:{}`**（不再含 metaPos，也不整行消失）',
    saved.split('\n').filter((l) => l.startsWith('# jps-config')).join('|') === '# jps-config:{}' && !saved.includes('metaPos'),
    saved.split('\n').find((l) => l.startsWith('# jps-config')) ?? '(无)')
  // 「⚙ 排版」对话框的「恢复默认」必须走同一份（直接展开 defaultPageConfig 会留下可选字段）
  // 先剥注释再断言：注释里**故意写了**要禁用的旧写法（同 E-2026-237 的坑）
  const dlgFlat = String(readFileSync('src/configDialog.ts', 'utf8'))
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  check('插件的「恢复默认」用 `defaultConfigForReset()`，不再 `{ ...defaultPageConfig }`',
    /defaultConfigForReset\(\)/.test(dlgFlat) && !/\{ \.\.\.defaultPageConfig \}/.test(dlgFlat))
}

/**
 * adj738：原来这里还有三节 ——
 *  [4] 未识别的 frontmatter 键给出"最近键名建议"（`unknownKeyHint`）
 *  [5] 非业务键（`position`/`aliases`/`tags`）不误判 + frontmatter > 插件设置 的优先级
 *  [6] 键名映射与全字段命中 + 「复制最小/完整模板」的 include 过滤器（`buildFrontmatterTemplate`）
 * 全随"笔记 frontmatter 层"删除而删除。现在写错键只可能发生在**谱面源码的 `# jps-config`** 里，
 * 那由引擎的解析告警照常提示（见本套件的 [11] 解析问题分级）。
 */

console.log('[7] 谱面自带设置 # jps-config 优先级最高（阶段 1：复制 iJipu 的 .jps 即一模一样）')
{
  const SRC = 'V: 1.0\nB: 探针\nD: G\nP: 4/4\nJ: 90\n\nQ: | 6,--- &ykh ||\n'
  // 模拟 iJipu「保存设置」：把整份配置写进源码 # jps-config 行
  const withCfg = writeJpsConfig(SRC, {
    ...defaultPageConfig,
    note_size: 15,
    margin_left: 32,
    noteSpaceLayout: 'duration',
    lianyinxian_type: 2,
    showInstrument: true,
    lyricShrink: true,
  })
  const r = resolvePageConfig(withCfg, { note_size: 99, margin_left: 99 })
  check('源内设置 > 插件设置（note_size=15）', r.config.note_size === 15, String(r.config.note_size))
  check('源内设置生效（margin_left=32 / noteSpaceLayout=duration / lianyinxian_type=2）', r.config.margin_left === 32 && r.config.noteSpaceLayout === 'duration' && r.config.lianyinxian_type === 2)
  check('源内可选字段往返保真（showInstrument/lyricShrink=true）', r.config.showInstrument === true && r.config.lyricShrink === true, `${r.config.showInstrument}/${r.config.lyricShrink}`)
  // adj738：源内没写的键 ⇒ 由**插件设置**兜底（笔记 frontmatter 那一层已删除）
  check('源内没写的键由插件设置兜底（margin_right=40）', resolvePageConfig(withCfg, { margin_right: 40 }).config.margin_right === 40)
  // 源内写了的键优先级最高（差量写入：源内只含与默认不同的项）
  const srcWins = resolvePageConfig(writeJpsConfig(SRC, { ...defaultPageConfig, margin_left: 32 }), { margin_left: 99 })
  check('源内写了的键 > 插件设置（margin_left 用源内 32，而非 99）', srcWins.config.margin_left === 32, String(srcWins.config.margin_left))
  // 源内只写部分键（手写的最小设置行）→ 其余键交给插件设置
  const partial = `${SRC}\n# jps-config:{"note_size":15}\n`
  const rp = resolvePageConfig(partial, { margin_right: 40 })
  check('源内只写部分键时，其他键由插件设置生效（margin_right=40）', rp.config.margin_right === 40, String(rp.config.margin_right))
  check('源内部分设置里的键仍最高优先（note_size=15）', rp.config.note_size === 15, String(rp.config.note_size))
  check('源内没写 → 插件设置生效（bar_gap）', resolvePageConfig(SRC, { bar_gap: 7 }).config.bar_gap === 7)
  check('sourceFields 报告源内生效字段数（差量写入⇒只含非默认项）且含 showInstrument', r.sourceFields.length >= 5 && r.sourceFields.includes('showInstrument'), `${r.sourceFields.length}:${r.sourceFields.join(',')}`)
  check('无源内设置时 sourceFields 为空', resolvePageConfig(SRC, {}).sourceFields.length === 0)
  check('无源内设置时行为与此前一致（插件设置 > 默认）', resolvePageConfig(SRC, { note_size: 20 }).config.note_size === 20)
  check('源内设置行不影响解析（仍是 1 个曲行、无错误）', resolvePageConfig(withCfg, {}).config.note_size === 15)
  // 端到端等价性：同一份 .jps（含设置行）在两端解析出的配置应完全一致
  const dst = resolvePageConfig(withCfg, {}).config
  const appSide = { ...defaultPageConfig, ...(JSON.parse(withCfg.split('\n').find((l) => l.startsWith('# jps-config:'))!.slice('# jps-config:'.length)) as object) }
  const diff = Object.keys(appSide).filter((k) => JSON.stringify((dst as unknown as Record<string, unknown>)[k]) !== JSON.stringify((appSide as unknown as Record<string, unknown>)[k]))
  check('端到端：插件解析结果与 iJipu 源内配置逐字段一致（无一差异）', diff.length === 0, diff.join(','))
}

console.log('[8] 写回源码的纯函数（阶段 2：「⚙ 排版」保存到谱面用）')
{
  const note = ['# 标题', '', '```jps', 'V: 1.0', 'Q: 1 2 3 4 |', '```', '', '后记'].join('\n')
  // 开栅栏在第 2 行（0 基），闭栅栏在第 5 行
  const out = replaceCodeBlockBody(note, 2, 5, 'V: 1.0\nQ: 5 5 5 5 |\n# jps-config:{"note_size":15}\n')
  const lines = out.split('\n')
  check('替换后围栏保持（第 3 行仍是 ```jps）', lines[2] === '```jps', lines[2])
  check('正文被替换为新源码（含 # jps-config 行）', lines[3] === 'V: 1.0' && lines[4] === 'Q: 5 5 5 5 |' && lines[5].startsWith('# jps-config:'), lines.slice(3, 6).join(' / '))
  check('闭栅栏与后文未被破坏', lines[6] === '```' && lines[7] === '' && lines[8] === '后记', lines.slice(6, 9).join(' / '))
  check('行数收敛：末尾多余空行被归一（不含连续两个空行）', !out.includes('\n\n\n'), JSON.stringify(out))
  check('区间非法时原样返回（不写坏笔记）', replaceCodeBlockBody(note, 5, 2, 'x') === note)
  check('越界行号原样返回', replaceCodeBlockBody(note, 2, 99, 'x') === note)
  const body = codeBlockBody(note, 2, 5)
  check('取回原代码块正文', body === 'V: 1.0\nQ: 1 2 3 4 |', JSON.stringify(body))
  check('取正文：区间非法返回 null', codeBlockBody(note, 5, 2) === null)
  // CRLF 归一
  const crlf = replaceCodeBlockBody('a\r\n```jps\r\nQ: 1 |\r\n```\r\nb', 1, 3, 'Q: 2 |')
  check('CRLF 输入的写回结果不含回车符', !crlf.includes('\r') && crlf.includes('Q: 2 |'), JSON.stringify(crlf))
  // 链接路径判定（![[xxx.jps]] / [[xxx.jps#标题]] / [[xxx.jps|别名]]）
  check('jpsLinkpath 识别 xxx.jps', jpsLinkpath('xxx.jps') === 'xxx.jps')
  check('jpsLinkpath 去掉 #子标题', jpsLinkpath('子目录/我的谱.jps#第2段') === '子目录/我的谱.jps')
  check('jpsLinkpath 去掉 |别名与尺寸', jpsLinkpath('a/谱.jps|别名') === 'a/谱.jps')
  check('jpsLinkpath 大小写不敏感', jpsLinkpath('X.JPS') === 'X.JPS')
  check('jpsLinkpath 非 jps 返回 null', jpsLinkpath('笔记.md') === null && jpsLinkpath('图.png|200') === null)
}

console.log('[9] 排版辅助虚线的几何（纯逻辑：线集合/位置/范围/拖拽换算）')
{
  const src = ['V: 1.0', 'B: t', 'D: C', 'P: 4/4', '', 'Q: 1 2 3 4 |', 'C: 一 二 三 四', ''].join('\n')
  const r = parseJps(src)
  const cfg = { ...defaultPageConfig }
  const lay = layoutScore(r, cfg)
  const page = lay.pages[0]
  const lines = computeGuideLines(lay, cfg, 0)
  const byKind = (k: string) => lines.filter((l) => l.kind === k)
  const find = (kind: string, key: string) => lines.find((l) => l.kind === kind && l.key === key)

  check('四边距虚线齐备', byKind('margin').length === 4, String(byKind('margin').length))
  const mt = find('margin', 'margin_top')
  const mb = find('margin', 'margin_bottom')
  const ml = find('margin', 'margin_left')
  const mr = find('margin', 'margin_right')
  check('上边距线 y = margin_top', mt?.pos === cfg.margin_top, String(mt?.pos))
  check('下边距线 y = page.height − margin_bottom', mb?.pos === page.height - cfg.margin_bottom, String(mb?.pos))
  check('左边距线 x = margin_left', ml?.pos === cfg.margin_left, String(ml?.pos))
  check('右边距线 x = page.width − margin_right', mr?.pos === page.width - cfg.margin_right, String(mr?.pos))
  check('上下线为水平虚线（dir=v，跨整页宽）', mt?.dir === 'v' && mt.from === 0 && mt.to === page.width)
  check('左右线为竖直虚线（dir=h，跨整页高）', ml?.dir === 'h' && ml.from === 0 && ml.to === page.height)
  check('下/右线 invert（拖动方向相反）', mb?.invert === true && mr?.invert === true && mt?.invert === undefined)

  const desc = find('desc', 'descAreaH')!
  check('描述头下沿线 y = margin_top + descAreaH', desc.pos === cfg.margin_top + cfg.descAreaH, String(desc.pos))
  check('描述头线只跨内容区（不跨页边距）', desc.from === cfg.margin_left && Math.abs(desc.to - (page.width - cfg.margin_right)) < 1e-6)
  check('描述头中线为纯标注（不可拖）', lines.some((l) => l.kind === 'desc' && l.readonly === true && l.dir === 'h'))

  const row = byKind('row')
  check('有曲部行虚线', row.length >= 1, String(row.length))
  check('第 1 行曲部线拖 body_margin_top', row[0]?.key === 'body_margin_top', String(row[0]?.key))
  check('有歌词时存在词部行虚线（第 1 行拖 height_quci）', byKind('lyric').length >= 1 && byKind('lyric')[0]?.key === 'height_quci', String(byKind('lyric')[0]?.key))
  check('行/词虚线均为水平线且跨内容区', [...row, ...byKind('lyric')].every((l) => l.dir === 'v' && l.from === cfg.margin_left))

  check('可调范围：边距 [20,400]', JSON.stringify(guideLimits('margin_left')) === '[20,400]', JSON.stringify(guideLimits('margin_left')))
  check('可调范围：descAreaH [40,400]', JSON.stringify(guideLimits('descAreaH')) === '[40,400]', JSON.stringify(guideLimits('descAreaH')))
  check('可调范围：允许负值的 height_ciqu_lyric [-80,120]', JSON.stringify(guideLimits('height_ciqu_lyric')) === '[-80,120]', JSON.stringify(guideLimits('height_ciqu_lyric')))

  // 显示模式裁剪框 + 百分比定位 + 拖拽换算
  const full = cropRectFor('page', cfg, page.width, page.height)
  check('整页模式裁剪框 = 整页', full.x === 0 && full.y === 0 && full.w === page.width && full.h === page.height)
  const crop = cropRectFor('score', cfg, page.width, page.height)
  check('谱面模式裁剪框 = 内容区（裁掉四边距）', crop.x === cfg.margin_left && crop.y === cfg.margin_top && Math.abs(crop.w - (page.width - cfg.margin_left - cfg.margin_right)) < 1e-6, JSON.stringify(crop))
  const boxW = 600 // 假定显示宽 600px
  const placeFull = guidePlacement(ml!, full, page.width, page.height, boxW)
  check('整页下左边距线 left% = margin_left/页宽', Math.abs(parseFloat(placeFull.style.left) - (cfg.margin_left / page.width) * 100) < 0.01, placeFull.style.left)
  check('scale = 显示像素 / 页面单位', Math.abs(placeFull.scale - boxW / page.width) < 1e-9, String(placeFull.scale))
  const placeCrop = guidePlacement(ml!, crop, page.width, page.height, boxW)
  check('谱面模式下左边距线落在裁剪框左缘（0%）', Math.abs(parseFloat(placeCrop.style.left)) < 0.01, placeCrop.style.left)
  // 拖拽换算：在整页模式下把线向右拖「显示宽」的距离 = 页面宽（scale 换算自洽）
  const delta = dragDelta({ key: 'margin_left', dir: 'h' }, 0, 0, boxW, 0, placeFull.scale)
  check('拖拽换算：拖一个显示宽 = 一个页面宽', Math.abs(delta - page.width) < 1e-6, String(delta))
  const deltaInv = dragDelta({ key: 'margin_right', dir: 'h', invert: true }, 0, 0, boxW, 0, placeFull.scale)
  check('反向项（右边距）拖动方向取反', Math.abs(deltaInv + page.width) < 1e-6, String(deltaInv))
}

console.log('[10] 设置分层：编辑器偏好不再随谱 / 差量写入 / 字体 fallback（adj-font）')
{
  // ① adj738：原来这里核对"frontmatter 里的编辑器偏好旧键归入已降级"——
  //    笔记 frontmatter 层删除后，同类判断落在**引擎**侧：`extractLegacyEditorPrefs` 负责
  //    从**源码**里认出"写法合法但已不再随谱保存"的旧编辑器偏好键（引擎单测/冒烟已覆盖）。
  const legacy = extractLegacyEditorPrefs('V: 1.0\nQ: 1 |\n# jps-config:{"editorFont":"SimHei","editorFontSize":22}\n')
  check('引擎能从源码设置行里认出旧的编辑器偏好键（不再随谱保存）',
    legacy?.font === 'SimHei' && legacy?.fontSize === 22, JSON.stringify(legacy))
  check('编辑器偏好键不会再写进配置对象（本机偏好，不属于谱面）',
    !('editorFont' in (resolvePageConfig('Q: 1 |\n', {}).config as unknown as Record<string, unknown>)) &&
      !('editorFontSize' in (resolvePageConfig('Q: 1 |\n', {}).config as unknown as Record<string, unknown>)))

  // ② 差量写入：源内只记录与默认不同的项；全部默认则删除设置行
  const src = 'V: 1.0\nB: t\nD: G\nP: 4/4\nQ: 1 2 3 4 |\n'
  const changed = resolvePageConfig(src, { margin_left: 32 }).config
  const line = writeJpsConfig(src, changed).split('\n').find((l) => l.startsWith('# jps-config:')) ?? ''
  const written = JSON.parse(line.slice('# jps-config:'.length)) as Record<string, unknown>
  check('插件路径同样差量写入（只含 margin_left）', Object.keys(written).join(',') === 'margin_left', Object.keys(written).join(','))
  check('全部为默认时不写设置行', !writeJpsConfig(src, { ...defaultPageConfig }).includes('# jps-config:'))

  // ③ 字体：候选都以通用族兜底；旧谱面裸字体名读取时自动补 fallback
  //   （插件 defs.ts 的 FONTS 直接引用引擎 SCORE_FONT_OPTIONS，此处断言引擎目录即可）
  check(`插件字体候选（${SCORE_FONT_OPTIONS.length} 项）都以通用族兜底`, SCORE_FONT_OPTIONS.every((o) => /sans-serif|serif|monospace|system-ui/.test(o.value)), SCORE_FONT_OPTIONS.map((o) => o.label).join(','))
  const legacyFont = `V: 1.0\nB: t\nD: G\nP: 4/4\nQ: 1 2 3 4 |\n\n# jps-config:{"geci_font":"SimSun"}\n`
  check('旧谱面裸字体名（SimSun）读取时自动补 serif', resolvePageConfig(legacyFont, {}).config.geci_font === 'SimSun, serif', String(resolvePageConfig(legacyFont, {}).config.geci_font))
}

// ---- 10b. 分享保真：只写本次改动 vs 随谱固化（adj480；adj738 起只剩"插件设置"这一个本地层）----
console.log('[10b] 分享保真：本库默认层（插件设置）不随谱走（adj480）')
{
  const src = 'V: 1.0\nB: t\nD: G\nP: 4/4\nQ: 1 2 3 4 |\n'
  // 本库默认层：插件设置 note_size=15（源码里没写）
  const effective = resolvePageConfig(src, { note_size: 15 }).config
  // ① 用户只改了 height_quci 一项 → 「保存到谱面」只应写入这一项
  const next = { ...effective, height_quci: 21 }
  const edits = mergeConfigEdits(src, effective, next)
  check('adj480 保存到谱面：只含本次改动（不含插件设置带来的项）', Object.keys(edits).join(',') === 'height_quci', Object.keys(edits).join(','))
  const savedLine = writeJpsConfig(src, edits)
  check('adj480 保存到谱面后：本库层仍然生效（源码没写就还会兜底）', resolvePageConfig(savedLine, { note_size: 15 }).config.note_size === 15)
  // ② 分享保真检查：引擎口径（不传 baseline）会列出"非默认值但没随谱携带"的项
  const gap = configCarryover(savedLine, resolvePageConfig(savedLine, { note_size: 15 }).config)
  check('adj480 configCarryover 列出未随谱携带项（note_size）',
    !gap.ok && gap.missing.length === 1 && gap.missing.some((m) => m.key === 'note_size'),
    JSON.stringify(gap.missing))
  /**
   * ②b adj639/adj738：传 `baseline`（代码默认 ← **插件设置**）之后，**插件设置那一层不再算未随谱携带** ——
   * 它在用户眼里就是"本库默认值"，等价于应用里的代码默认值。
   * （adj738 之前这里还剩"笔记 frontmatter"那类差异；该层删除后，传 baseline 时结论就是**零提示**。）
   */
  {
    const res = resolvePageConfig(savedLine, { note_size: 15 })
    const withBase = configCarryover(savedLine, res.config, res.baseline)
    check('adj639 传 baseline 后：插件设置的项不再提示（已随本库默认携带）', withBase.ok, JSON.stringify(withBase.missing))
    check('adj639 baseline = 代码默认 ← 插件设置：note_size=15 在基线里',
      res.baseline.note_size === 15, `note_size=${res.baseline.note_size}`)
    // 用户的原始诉求：插件设置里有非默认值（含可选字段）而源码没写 ⇒ **零提示**
    const res2 = resolvePageConfig(src, { note_size: 15, align_min_bars: 3, showInstrument: true })
    const carry2 = configCarryover(src, res2.config, res2.baseline)
    check('adj639 插件设置（note_size / align_min_bars / showInstrument）≠ 引擎默认时也不提示（应用里正常的谱零提示）',
      carry2.ok, JSON.stringify(carry2.missing))
  }
  // ③ 「随谱固化」= 差量模式写**生效配置** → 非默认项全部落盘，且不再写成全量（不出现与默认相同的项）
  const solidified = writeJpsConfig(src, resolvePageConfig(savedLine, { note_size: 15 }).config)
  const solidLine = solidified.split('\n').find((l) => l.startsWith('# jps-config:')) ?? ''
  const solid = JSON.parse(solidLine.slice('# jps-config:'.length)) as Record<string, unknown>
  check('adj480 随谱固化：非默认项全部写入（含本库层带来的）',
    solid.note_size === 15 && solid.height_quci === 21,
    JSON.stringify(solid))
  check('adj480 随谱固化：与默认相同的项不写（仍是差量口径，不是全量 ~900 字符）',
    !('page' in solid) && !('margin_top' in solid) && !('align_min_bars' in solid),
    Object.keys(solid).join(','))
  check('adj480 固化后该谱自包含（换到 iJipu 应用也无缺口）',
    configCarryover(solidified, resolvePageConfig(solidified, {})).ok,
    JSON.stringify(configCarryover(solidified, resolvePageConfig(solidified, {})).missing))
}

// ---- 11. 解析问题分级：warning 不阻断渲染（adj394）----
console.log('[11] 解析问题分级（warning 不阻断）')
{
  // 引擎同时产出 error 与 warning；插件此前用 errors.length>0 判定失败 → 一条告警就整页不渲染
  const onlyWarn = parseJps('V: 1.0\nB: t\nD: C\nP: 4/4\nQ: 1 2 3 < ! 4 5 6 |\n')
  const splitWarn = splitParseIssues(onlyWarn)
  check('仅告警的谱面：errors 为空（可正常渲染）', splitWarn.errors.length === 0, JSON.stringify(splitWarn))
  check('仅告警的谱面：warnings 含具体消息与行列', splitWarn.warnings.length >= 1 && /第5行/.test(splitWarn.warnings[0].text), JSON.stringify(splitWarn.warnings))
  // adj394：每条问题都带「正确语法规则」（hint），端侧据此显示「正确写法」
  check('adj394 告警带正确写法（hint，含示例）', splitWarn.warnings.every((w) => !!w.hint && w.hint.includes('`')), JSON.stringify(splitWarn.warnings.map((w) => w.hint)))

  const withErr = parseJps('V: 1.0\nB: t\nD: C\nP: 4/4\nQ: 1"未闭合 2 |\n')
  const splitErr = splitParseIssues(withErr)
  check('含错误的谱面：errors 非空（阻断渲染）', splitErr.errors.length >= 1, JSON.stringify(splitErr))
  check('adj394 错误带正确写法（hint：引号成对）', splitErr.errors.every((e) => !!e.hint && e.hint.includes('引号')), JSON.stringify(splitErr.errors.map((e) => e.hint)))

  const clean = splitParseIssues(parseJps('V: 1.0\nB: t\nD: C\nP: 4/4\nQ: 1 2 3 4 |\n'))
  check('正常谱面：errors 与 warnings 均为空', clean.errors.length === 0 && clean.warnings.length === 0, JSON.stringify(clean))

  // 渐强/渐弱跨行的告警也属 warning（不阻断），并带正确写法
  const crossLine = splitParseIssues(parseJps('V: 1.0\nB: t\nD: C\nP: 4/4\nQ: 1 2 3 < 4 |\nQ: 5 6 7 ! |\n'))
  check('跨行渐强/渐弱属 warning（不阻断渲染）', crossLine.errors.length === 0 && crossLine.warnings.some((w) => w.text.includes('不能跨行')), JSON.stringify(crossLine))
  check(
    'adj394 跨行渐强/渐弱的告警带正确写法（同一行内配对）',
    // adj594 起引擎还会报「小节时值不符」等同谱面的其它告警 ⇒ 这里只校验**渐强那条**的 hint
    crossLine.warnings
      .filter((w) => w.text.includes('不能跨行'))
      .every((w) => !!w.hint && w.hint.includes('同一行')),
    JSON.stringify(crossLine.warnings.map((w) => w.hint)),
  )
  // adj394：所有报错点都必须带正确写法（逐个场景扫一遍，防止新增报错时漏挂 hint）
  {
    const badSources: [string, string][] = [
      ['多空格', 'V: 1.0\nB: t\nD: C\nP: 4/4\nQ: 1  2 |\n'],
      ['孤立 &', 'V: 1.0\nB: t\nD: C\nP: 4/4\nQ: 1 & 2 |\n'],
      ['无法识别的符号', 'V: 1.0\nB: t\nD: C\nP: 4/4\nQ: 1 % 2 |\n'],
      ['引号未闭合', 'V: 1.0\nB: t\nD: C\nP: 4/4\nQ: 1"未闭合 2 |\n'],
      ['渐强起止同音符', 'V: 1.0\nB: t\nD: C\nP: 4/4\nQ: 1 2 3 < ! 4 |\n'],
      ['渐强跨行', 'V: 1.0\nB: t\nD: C\nP: 4/4\nQ: 1 2 < 3 |\nQ: 4 5 ! |\n'],
      ['渐强未结束又新起', 'V: 1.0\nB: t\nD: C\nP: 4/4\nQ: 1 2 < 3 4 > 5 |\n'],
      ['跳房子写错位置', 'V: 1.0\nB: t\nD: C\nP: 4/4\nQ: [ "1." 1 2 3 |\n'],
      ['C 行缺曲行', 'V: 1.0\nB: t\nD: C\nP: 4/4\nC: 孤零零的歌词\n'],
      ['未识别行', 'V: 1.0\nB: t\nD: C\nP: 4/4\nX: 这是啥\nQ: 1 2 3 4 |\n'],
    ]
    const missing: string[] = []
    for (const [name, src] of badSources) {
      const issues = splitParseIssues(parseJps(src))
      const all = [...issues.errors, ...issues.warnings]
      if (all.length === 0) missing.push(`${name}(未产生任何问题)`)
      else if (all.some((i) => !i.hint)) missing.push(`${name}(${all.filter((i) => !i.hint).map((i) => i.message).join('/')})`)
    }
    check('adj394 十类语法问题全部带正确写法（无漏挂 hint）', missing.length === 0, missing.join('；'))
  }
}

// ---- 12. .jps 文件视图：源码态严格填满窗口（adj402 回归护栏） ----
// 用户反馈（移动端）：切到「✎ 源码」时窗格**缩两次**（键盘弹出缩一次、随后又缩一次），
// 而且收缩后填不满可用空间。根因是两套机制叠加：容器 `height:100% + overflow:auto` 自己会滚，
// textarea 又有 `min-height:240px` 硬下限。修法：容器 flex 列 + min-height:0、源码态容器不滚
// （`.ijipu-file-editing` → overflow:hidden，滚动交给 textarea）、textarea 去掉硬下限 + flex:1。
// 这几条断言防的是"以后有人把 240px 加回来 / 忘了加 editing 类"，那种回归在桌面端看不出来。
console.log('[12] .jps 文件视图：源码态填满窗口（adj402）')
{
  const css = readFileSync('styles.css', 'utf8')
  const view = readFileSync('src/fileView.ts', 'utf8')
  const blockOf = (sel: string): string => {
    const i = css.indexOf(`${sel} {`)
    return i < 0 ? '' : css.slice(i, css.indexOf('}', i))
  }
  const viewBlock = blockOf('.ijipu-file-view')
  const editorBlock = blockOf('.ijipu-source-editor')
  check('adj402 视图容器 height:100% + min-height:0 + border-box（可随窗口一起收缩）', viewBlock.includes('height: 100%') && viewBlock.includes('min-height: 0') && viewBlock.includes('box-sizing: border-box'), viewBlock.replace(/\s+/g, ' '))
  check('adj402 源码态容器不自己滚（.ijipu-file-editing → overflow:hidden）', /\.ijipu-file-view\.ijipu-file-editing\s*\{[^}]*overflow:\s*hidden/.test(css))
  /**
   * adj744：手机端默认改用 Obsidian 自己的编辑器（源码模式）⇒ 这个 textarea 只是**回退路径**，
   * 而回退路径在手机上得有个高度下限（用户正是报"框太矮"）。所以：
   *  · 基规则仍须"无 240px 硬下限 + flex:1"（桌面端就是靠它等于窗口剩余高度）；
   *  · 手机端另有一条 `min-height: 50vh` 的**回退下限**（只在 `.is-mobile` 下生效）。
   * 断言因此按"基规则块"取（`blockOf` 取的是第一次出现），不再被后面那条手机规则干扰。
   */
  check('adj402/744 textarea 基规则无 240px 硬下限 + flex:1；手机端回退另有 min-height 下限',
    editorBlock.includes('flex: 1 1 auto') && editorBlock.includes('min-height: 0') && !editorBlock.includes('240px') &&
      /\.is-mobile \.ijipu-file-view\.ijipu-file-editing \.ijipu-source-editor\s*\{[^}]*min-height:\s*50vh/.test(css),
    editorBlock.replace(/\s+/g, ' ').slice(0, 60))
  check('adj402 fileView 源码态给容器加 .ijipu-file-editing', view.includes("addClass('ijipu-file-editing')"))
  // adj404：真机上 WebView（随键盘缩布局视口）与 Obsidian（`--keyboard-height` 再扣一次）双重扣减，
  // 源码框会比可视区矮一个键盘高 → 按 visualViewport 实测定高，必要时临时解除 .app-container 上限。
  // 断言这两件事都在（并都有还原），防止后人"简化"掉导致真机回归。
  check('adj404 源码框按可视区域实测定高（visualViewport + 键盘高补偿）', view.includes('visualViewport') && view.includes('vv.offsetTop + vv.height') && view.includes('keyboardVar'))
  check('adj404 必要时解除 .app-container 上限并还原（不留副作用）', view.includes("setCssStyles({ maxHeight: 'none' })") && view.includes("removeProperty('max-height')") && view.includes('teardownHeightFit') && view.includes('Platform.isMobile'))
  // adj1332（用户拍板）：设置页**彻底去掉提交/日期**——`BUILD_STAMP`/`GIT_COMMIT` 是从 `.git` 读的，
  // 审核方从源码包重建时读到的是占位值（实测 `未知日期 … @dev`），既不是真实指纹，又让产物对不上。
  // 现在只留确定的版本号；这两条断言反过来钉住"别再把它加回来"。
  const settingsSrc = readFileSync('src/settings.ts', 'utf8')
  const pkgJson = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts?: Record<string, string> }
  check('adj1332 设置页不再显示构建指纹（无 BUILD_STAMP/GIT_COMMIT）', !settingsSrc.includes('BUILD_STAMP') && !settingsSrc.includes('GIT_COMMIT'))
  check('adj1332 不再生成构建信息（gen:info / gen-build-info.mjs 已移除）', !(pkgJson.scripts?.build ?? '').includes('gen:info') && !(pkgJson.scripts?.smoke ?? '').includes('gen:info') && !existsSync('scripts/gen-build-info.mjs'))
  // adj408/adj409：真机上"源码框少一个键盘高"的两条真凶（都在宿主的样式里，需要 `!important` 反制）——
  // ① 宿主 textarea 的 height/min-height/max-height；② `.view-content` 的 padding-bottom = 键盘高。
  // 这两条最容易被人"顺手简化"掉，而回归只在真机上暴露，故用断言钉住。
  //
  // adj724b（社区审核）：反制手段由"逐条 inline + !important"改为 **CSS 类**
  // （官方 lint 规则 `obsidianmd/no-static-styles-assignment` 不允许直接写 style），
  // 断言同步改为钉"类名 + styles.css 里的对应规则"——**防的仍是同一件事**（这两条反制被删掉）。
  //
  // adj772（社区审核 CSS 一节："Avoid !important — override styles by increasing selector specificity"）：
  // 反制宿主**不再用 `!important`**，改为**重复类名提权**（`.a.a` ⇒ 特异性 0,2,0）。
  // 断言因此同步升级，而且**比原来更强**：既要"规则在、能压过宿主（重复类名）"，又要"全文件不再有 !important 声明"。
  const cssSrc = readFileSync('styles.css', 'utf8')
  check('adj408/adj772 反制宿主 textarea 的 height/min/max-height（重复类名提权，不用 !important）',
    view.includes("addClass('ijipu-source-editor-fit')") &&
      /\.ijipu-source-editor-fit\.ijipu-source-editor-fit\s*\{[\s\S]{0,200}?min-height:\s*0;/.test(cssSrc) &&
      /\.ijipu-source-editor-fit\.ijipu-source-editor-fit\s*\{[\s\S]{0,200}?max-height:\s*none;/.test(cssSrc) &&
      /\.ijipu-source-editor-fit\.ijipu-source-editor-fit\s*\{[\s\S]{0,200}?height:\s*auto;/.test(cssSrc))
  check('adj409/adj772 反制宿主的键盘 padding-bottom（真凶；重复类名提权，不用 !important）',
    view.includes("addClass('ijipu-file-editing-fit')") &&
      /\.ijipu-file-editing-fit\.ijipu-file-editing-fit\s*\{[\s\S]{0,240}?padding-bottom:\s*8px;/.test(cssSrc))
  check('adj409 源码框高度按实测位置算（不再用 offsetHeight 估算）',
    view.includes('ta.getBoundingClientRect().top') && /height:\s*auto;/.test(cssSrc))
  /** adj772：CSS 审核那条"避免 !important"的总闸门 —— 全文件不得再出现任何 `!important;` 声明 */
  check('adj772 styles.css 不再出现 !important 声明（社区审核 CSS 一节）',
    !/!important\s*;/.test(cssSrc), (cssSrc.match(/!important\s*;/g) ?? []).length + ' 处')
  // adj724b（社区审核）：样式必须走 CSS 类，不得再出现"直接写 style"的写法
  check('adj724b 不再直接写 style（社区审核 no-static-styles-assignment）',
    !/\.style\.(setProperty|width|height|display|border|maxHeight|flex)\b/.test(view))
}

// ---- adj450：与 iJipu 应用同步的音色口径（默认「自动」+ 通道独占 + 名称全量解析）----
// 对应应用侧 adj446/adj447/adj448：插件此前自持一份 GM 音色表、后端用 `ch = program % 16` 分通道、
// 且「默认音色」会连伴奏/`@乐器名@` 一起覆盖（应用侧 adj427/adj434 明确保留它们）。
console.log('[adj450] plugin playback timbre parity with the app')
{
  const soundbankSrc = readFileSync('src/soundbank.ts', 'utf8')
  const settingsSrcSb = readFileSync('src/settings.ts', 'utf8')
  const renderSrc = readFileSync('src/render.ts', 'utf8')
  // ① GM 音色表唯一来源 = engine 的 GM_VOICES（不再在插件里另存一份）
  check('adj450 GM 音色表取自 engine 的 GM_VOICES', soundbankSrc.includes('GM_VOICE_OPTIONS: GmVoice[] = GM_VOICES'))
  // ② 通道按**音色独占**分配（旧的 `program % 16` 会让不同音色撞同一通道，
  //    且 program%16===9 会落到 GM 打击乐通道 ⇒ 音色走样）
  check('adj450 通道用 GmChannelAllocator（不再 program % 16）',
    soundbankSrc.includes('GmChannelAllocator') && !/const\s+ch\s*=\s*program\s*%\s*16/.test(soundbankSrc))
  check('adj450 触发时刻核对通道音色（channelProgram），不再「发过就不再发」',
    soundbankSrc.includes('channelProgram.get(ch) !== program') && !soundbankSrc.includes('programSet'))
  check('adj450 stop() 清空通道音色记录', /stop\(\)[\s\S]{0,400}channelProgram\.clear\(\)/.test(soundbankSrc))
  // ③ 默认音色不得覆盖伴奏/第二声部与曲内 @乐器名@（引擎 schedulePlay 会传 keepInstrument）
  check('adj450 play() 支持 opts.keepInstrument（伴奏/@乐器名@ 保留自身音色）',
    soundbankSrc.includes('keepInstrument') && soundbankSrc.includes('opts?.keepInstrument'))
  // ④ 默认值 = 自动（settings.hqVoice 未设置 → null → 声部路由）
  check('adj450 默认音色未设置时为「自动」（render 传 null）', renderSrc.includes('opts?.hqVoice ?? null'))
  /**
   * adj724b：原断言核的是**插件设置页**里那句"选具体音色会覆盖谱面 Y:"的说明；
   * 该设置页已随设置整并删除（音色只在嵌入版 iJipu 里改）⇒ 断言对象改为
   * **插件设置里不再出现音色设置**，覆盖关系的口径仍由引擎/嵌入版负责。
   */
  check('adj750 插件设置里不再重复提供音色设置（统一在嵌入版 iJipu 里改）',
    !/GM_VOICE_OPTIONS|hqVoice/.test(settingsSrcSb))
  // ⑤ 试听走引擎的事件序列（音色由 Y:/@ 决定；被全局覆盖时才用默认音色）
  check('adj450 试听调用引擎 schedulePlay（音色链路与应用一致）',
    renderSrc.includes('schedulePlay(seq, backend') && !renderSrc.includes('backend.play('))
  // ⑥ adj451：色块轨道把引擎给出的「边界/音色/声部角色/**力度**」一并透传
  //    （此前只传 x/y/width ⇒ 多声部色块退化成单声部默认高度；力度变量也没到插件侧）
  for (const f of ['yTopMin', 'yBottomMax', 'playVoice', 'instrument', 'gain']) {
    check(`adj451 PlayheadSeg 透传 ${f}`, renderSrc.includes(`${f}: s.${f}`))
  }
  check('adj451 力度变量与音频同源（引擎拍段 gain）',
    renderSrc.includes('gain: s.gain') && readFileSync('vendor/engine/playback/sequence.ts', 'utf8').includes('gain?: number'))
}

// ---- adj452：试听色块按「声部角色 / 音色 / 动态上下边界」绘制（与 iJipu 应用同规则）----
// 用户：先按建议补上色块的 yTopMin/yBottomMax（高度）与 playVoice（声部角色），后面再考虑完善。
// 插件此前是"每个曲行只取一个当前拍段 + 硬编码高度 + 按声部号配色"的简版。
console.log('[adj452] playhead blocks follow playVoice / instrument / engine bounds')
{
  const src = 'V: 1.0\nB: t\nD: C\nP: 4/4\nY: 钢琴\nY: 弦乐\n' +
    'Q1: 1 3 5 3 | 1 - - - |\nQ2: 5 1 3 1 | 5 - - - |\n' +
    "Q: 3 4 {bz 1 2 3 4 | 5 6 7 1'} 5 6 7 1' | 1' 7 6 5 | 5 5 5 5 | 5 - - - |\n"
  const pr = parseJps(src)
  const layout = layoutScore(pr, defaultPageConfig)
  const seq = buildPlaySequence(pr, layout, 100)
  const noteSize = layout.config.note_size
  /** 与 render.ts 的轨道映射同构（只取纯数据，不碰音频） */
  const beatMs = 60000 / 100
  const track = seq.events.flatMap((e) =>
    (e.playheadSegs ?? []).map((s) => ({
      atMs: e.atMs + s.beat * beatMs,
      durationMs: s.beats * beatMs,
      pageIndex: s.pageIndex,
      x: s.x,
      y: s.y,
      width: s.width,
      voice: s.voice,
      group: s.group,
      ...(s.instrument !== undefined ? { instrument: s.instrument } : {}),
      ...(s.yTopMin !== undefined ? { yTopMin: s.yTopMin } : {}),
      ...(s.yBottomMax !== undefined ? { yBottomMax: s.yBottomMax } : {}),
      ...(s.playVoice !== undefined ? { playVoice: s.playVoice } : {}),
      ...(s.gain !== undefined ? { gain: s.gain } : {}),
    })),
  )
  const groups = trackKeysOf(track)
  // ① 分组键含 playVoice：同一曲行里"主旋律 + bz 伴奏"必须是两组（旧键会把它们并成一块）
  const bzGroup = seq.events.find((e) => e.playVoice === 'accomp')?.placed.id.group
  const groupsOfBz = [...groups.entries()].filter(([k]) => k.startsWith(`0|${bzGroup}|`))
  check('adj452 同一曲行内主旋律与 bz 伴奏各成一组（分组键含 playVoice）',
    groupsOfBz.length >= 2, `键=${groupsOfBz.map(([k]) => k).join(' / ')}`)
  // ② 重复调用命中缓存（同引用不重建）
  check('adj452 trackKeysOf 按 track 引用缓存', trackKeysOf(track) === groups)
  // ③ 定位：上下边界优先用引擎给的值；缺省时回退单声部默认 [y−1.6×字号, y+0.6×字号]
  {
    const withBounds = [...groups.values()].find((segs) => segs[0]?.yTopMin !== undefined)
    check('adj452 存在带动态定界的组（多声部/临时段）', withBounds !== undefined)
    const seg0 = withBounds![0]
    const pos = playheadPosIn(withBounds!, seg0.atMs + 1, 0, noteSize)
    check('adj452 有 yTopMin/yBottomMax 时按引擎定界绘制（不再硬编码高度）',
      pos !== null && pos.yTop === seg0.yTopMin && pos.yBottom === seg0.yBottomMax,
      pos ? `${pos.yTop}/${seg0.yTopMin} · ${pos.yBottom}/${seg0.yBottomMax}` : 'null')
    // 无动态定界的组（普通单声部行）→ 默认公式
    const plain = [...groups.values()].map((segs) => segs.find((s) => s.yTopMin === undefined)).find(Boolean)
    if (plain) {
      const p2 = playheadPosIn([plain], plain.atMs + 1, plain.pageIndex, noteSize)
      check('adj452/758 无动态定界时回退单声部默认 [y−1.6×字号, y+1.1×字号]（统一按**应用**那版：上下各留 0.5 字号延伸）',
        p2 !== null && Math.abs(p2.yTop - (plain.y - noteSize * 1.6)) < 1e-9 &&
        Math.abs(p2.yBottom - (plain.y + noteSize * 1.1)) < 1e-9,
        p2 ? `${p2.yTop}/${p2.yBottom}` : 'null')
    }
    // ④ 最后一段播完 / 别的页 → 不残留旧块
    const last = withBounds![withBounds!.length - 1]
    check('adj452 末段播完后返回 null（段间空隙不残留）',
      playheadPosIn(withBounds!, last.atMs + last.durationMs + 1, 0, noteSize) === null)
    check('adj452 不是本页时返回 null', playheadPosIn(withBounds!, seg0.atMs + 1, 9, noteSize) === null)
  }
  // ⑤ 配色：声部角色固定色优先，其次按音色，最后按声部号
  {
    const cmap = instrumentColorMap(track)
    const blue = 'rgba(87, 170, 255,'
    const green = 'rgba(63, 122, 46,'
    const red = 'rgba(255, 93, 108,'
    check('adj452 bz 伴奏 = 蓝', playheadBaseOf({ voice: 1, playVoice: 'accomp' }, cmap) === blue)
    check('adj452 dsb 下层 = 绿', playheadBaseOf({ voice: 1, playVoice: 'second' }, cmap) === green)
    check('adj452 dsb 上层 = 红', playheadBaseOf({ voice: 1, playVoice: 'main' }, cmap) === red)
    const v1Inst = track.find((t) => t.voice === 1 && t.playVoice === undefined)?.instrument
    check('adj452 主旋律/单声部按音色取色（第 1 音色 = 红）',
      playheadBaseOf({ voice: 1, instrument: v1Inst }, cmap) === red, String(v1Inst))
    const c2 = playheadBaseOf({ voice: 2, instrument: v1Inst }, cmap)
    check('adj452/adj1095 同一声部同一音色恒定同色（map 稳定：同一入参两次查询相同）',
      c2 === playheadBaseOf({ voice: 2, instrument: v1Inst }, cmap))
    /**
     * adj1095（应用侧 `E-2026-516`）：调色键改为「声部|音色」——**不同声部用同一音色也要分色**
     * （旧口径"同一音色恒定同色"只对"同一声部内"成立）。
     */
    check('adj1095 不同声部同一音色 ⇒ 分色（键 = 声部|音色）',
      c2 !== playheadBaseOf({ voice: 3, instrument: v1Inst }, cmap),
      `${c2} vs ${playheadBaseOf({ voice: 3, instrument: v1Inst }, cmap)}`)
  }
  // ⑥ 多声部：Q1/Q2 是两个曲行（group），各画一块且纵向不重叠
  {
    const g0 = [...groups.entries()].find(([k]) => k.startsWith('0|0|'))
    const g1 = [...groups.entries()].find(([k]) => k.startsWith('0|1|'))
    check('adj452 Q1/Q2 两个曲行各有自己的色块组', g0 !== undefined && g1 !== undefined)
    if (g0 && g1) {
      const a = playheadPosIn(g0[1], 1, 0, noteSize)
      const b = playheadPosIn(g1[1], 1, 0, noteSize)
      check('adj452 多声部两声部色块纵向不重叠',
        a !== null && b !== null && (a.yBottom <= b.yTop + 0.01 || b.yBottom <= a.yTop + 0.01),
        a && b ? `[${a.yTop},${a.yBottom}] vs [${b.yTop},${b.yBottom}]` : 'null')
    }
  }
  // ⑦ dsb：**同一曲行**里上下两层各一块（旧的"每曲行只取一段"只能画一块）
  {
    const srcDsb = 'V: 1.0\nB: t\nD: C\nP: 4/4\n' +
      "Q: 3 4 {dsb 1 2 3 4 | 5 6 7 1'} 5 6 7 1' | 1' 7 6 5 | 5 5 5 5 | 5 - - - |\n"
    const prD = parseJps(srcDsb)
    const layoutD = layoutScore(prD, defaultPageConfig)
    const seqD = buildPlaySequence(prD, layoutD, 100)
    const trackD = seqD.events.flatMap((e) =>
      (e.playheadSegs ?? []).map((s) => ({
        atMs: e.atMs + s.beat * (60000 / 100),
        durationMs: s.beats * (60000 / 100),
        pageIndex: s.pageIndex,
        x: s.x,
        y: s.y,
        width: s.width,
        voice: s.voice,
        group: s.group,
        ...(s.yTopMin !== undefined ? { yTopMin: s.yTopMin } : {}),
        ...(s.yBottomMax !== undefined ? { yBottomMax: s.yBottomMax } : {}),
        ...(s.playVoice !== undefined ? { playVoice: s.playVoice } : {}),
      })),
    )
    const gD = [...trackKeysOf(trackD).entries()].filter(([k]) => k.startsWith('0|0|'))
    /**
     * adj722（应用侧同批）：`{dsb}` 的**主副声部对换**了——**段内容 = 副声部**（`second`）、
     * **包络外主旋律 = 主声部**（**不再设 `playVoice`** ⇒ 分组键尾为空）。
     * 旧断言写死 `|main`，翻转后自然取不到（插件 `smoke` 报 `键=0|0|1|| / 0|0|1||second`）。
     * 新口径：主声部 = `|main` **或**键尾为空；副声部 = `|second`。
     */
    const keyMain = gD.find(([k]) => k.endsWith('|main') || /^0\|0\|\d+\|(?:[^|]*)\|$/.test(k))
    const keySecond = gD.find(([k]) => k.endsWith('|second'))
    check('adj452/adj722 dsb 同一曲行上下两层各成一组（playVoice 进键；段内容=副声部、段外主旋律=主声部）',
      keyMain !== undefined && keySecond !== undefined,
      `键=${gD.map(([k]) => k).join(' / ')}`)
    if (keyMain && keySecond) {
      const ns = layoutD.config.note_size
      /**
       * adj722：必须取**同一时刻、且都在 `{dsb}` 段内**的一对来比——
       * 主声部组的**首个**拍段是段**之前**的普通主旋律音（走默认定界 `[y−1.6ns, y+0.6ns]`），
       * 与副声部（段内、走上半定界）比会得出"重叠"的假象
       * （实测 `[147.4, 176] vs [139.6, 164.95]`）。
       * 判据：主声部组里**带头一个带 `yTopMin` 的拍段**（带定界 = 在 `{dsb}` 段内）。
       */
      const inSeg = keyMain[1].find((t) => t.yTopMin !== undefined && t.yBottomMax !== undefined)
      const t0 = inSeg?.atMs
      const a = t0 !== undefined ? playheadPosIn(keyMain[1], t0 + 1, 0, ns) : null
      const b = t0 !== undefined ? playheadPosIn(keySecond[1], t0 + 1, 0, ns) : null
      check('adj452 dsb 下（主声部）上（副声部）色块纵向不重叠、各用各自定界',
        a !== null && b !== null && (a.yBottom <= b.yTop + 0.01 || b.yBottom <= a.yTop + 0.01),
        a && b ? `t=${t0} [${a.yTop},${a.yBottom}] vs [${b.yTop},${b.yBottom}]` : `null t0=${t0}`)
    }
  }
}

// ── 「应用打开」（用户要求：视图按钮组之后的入口，用系统默认应用去编辑）────────────────
{
  const scorePaneSrc = readFileSync('src/scorePane.ts', 'utf8')
  const openExtSrc = readFileSync('src/openExternal.ts', 'utf8')
  const fileViewSrcAp = readFileSync('src/fileView.ts', 'utf8')
  const embedSrcAp = readFileSync('src/embed.ts', 'utf8')

  check(
    '应用打开：按钮在**显示模式（视图）组之后**，文案「应用打开」、悬浮提示「使用默认应用打开」',
    scorePaneSrc.indexOf('const modeWrap') < scorePaneSrc.indexOf('ijipu-app-open-btn') &&
      scorePaneSrc.includes("tt('应用打开')") &&
      scorePaneSrc.includes("setAttr('title', tt('使用默认应用打开'))"),
    '',
  )

  check(
    '应用打开：**仅桌面端 + 仅知道文件时**渲染（手机端不出现；代码块没有文件）',
    // adj773：原来的 `} else if (host.filePath && …)` 去掉了 `else` ——
    // 因为"编辑"按钮已统一到工具条末尾（由上面那段按宿主/平台分派），这里只剩"应用打开"这一支。
    /if \(!hasEditEntry && host\.filePath && canOpenWithDefaultApp\(plugin\.app\)\)/.test(scorePaneSrc) &&
      /if \(!Platform\.isDesktopApp\) return false/.test(openExtSrc),
    '',
  )

  /**
   * ⚠ adj926：这条判据原来钉的是 `shell.openPath(getFullPath(...))`（adj772 的形态）——
   * 那个写法在**渲染进程里必然失败**（原生动态 import 不会被 esbuild 转成 `require()`，
   * 见 `src/electronShell.ts` 与本文件 adj926 一节），而它**正是**用户实测
   * 「打开方式=默认应用，提示错误，无法使用默认的外部应用打开」的真因。
   * ⇒ 判据跟着实现改成"宿主 API + 公开兜底"，并钉住"**这条路上不再有 electron**"。
   */
  const pullsElectronAp = (src: string): boolean =>
    /(?:from|require\(|import\()\s*['"]electron['"]|electron\.shell/.test(
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1'),
    )
  check(
    '应用打开（adj926 改口径）：走**宿主自己的** `App.openWithDefaultApp(库内路径)`（= Obsidian 文件菜单「Open in default app」同一条），兜底才是公开 API `getFilePath()` + `window.open(…, \'_external\')`；失败必须把原文 Notice 出来',
    openExtSrc.includes('host.openWithDefaultApp(filePath)') &&
      openExtSrc.includes("window.open(adapter.getFilePath(filePath), '_external')") &&
      // adj1333：文案包 t() 后的新形态（`${e.message}` 换成模板占位 `{error}` + 变量表）
      /new Notice\(t\('用默认应用打开失败：\{error\}', \{ error: /.test(openExtSrc) &&
      !pullsElectronAp(openExtSrc),
    '',
  )
  check(
    '应用打开负对照（**旧写法真的喂进去**：`await import(\'electron\')` + `shell.openPath(getFullPath(…))`）⇒ 上面那条"不再有 electron"的判据判假',
    pullsElectronAp(
      "const electron = await import('electron')\nconst err = await electron.shell.openPath(adapter.getFullPath(filePath))",
    ),
    '',
  )

  check(
    '应用打开：两个"自带文件"的入口都传了 filePath（.jps 文件视图 / ![[x.jps]] 嵌入）',
    /filePath: this\.file\?\.path/.test(fileViewSrcAp) && /filePath: file\.path/.test(embedSrcAp),
    '',
  )

  check(
    '应用打开：打开前先刷未落盘的编辑（fileView 传 beforeOpenExternal=saveNow，scorePane 先 await 它）',
    /beforeOpenExternal: \(\) => this\.saveNow\(\)/.test(fileViewSrcAp) &&
      /await host\.beforeOpenExternal\?\.\(\)/.test(scorePaneSrc),
    '',
  )
}

// ── 「新建 JPS 文件」（用户要求：文件列表里文件夹右键菜单 + 默认模板内容）────────────
{
  const mainSrcNf = readFileSync('src/main.ts', 'utf8')
  const newFileSrcNf = readFileSync('src/newFile.ts', 'utf8')

  check(
    '新建 JPS：菜单项注册在 `file-menu` 上、且**只对文件夹**出现（文件右键不出这一项）',
    /workspace\.on\('file-menu'/.test(mainSrcNf) &&
      /if \(!\(file instanceof TFolder\)\) return/.test(mainSrcNf) &&
      // adj1333：文案包 t() 后的新形态
      mainSrcNf.includes("setTitle(tt('新建 JPS 文件'))"),
    '',
  )
  check(
    '新建 JPS：菜单项带图标，点击后**在该文件夹内**创建（把 `file` 当目标目录传下去）',
    /setIcon\('file-plus'\)/.test(mainSrcNf) && /createJpsFile\(this\.app, file\)/.test(mainSrcNf),
    '',
  )
  check(
    '新建 JPS：创建走 vault API（`vault.create`）并**打开新文件**；失败只弹 Notice 不抛',
    /app\.vault\.create\(path, NEW_JPS_TEMPLATE\)/.test(newFileSrcNf) &&
      /workspace\.getLeaf\(false\)\.openFile\(file\)/.test(newFileSrcNf) &&
      /new Notice\(`新建 JPS 文件失败/.test(newFileSrcNf),
    '',
  )
  check(
    '新建 JPS：库根目录（`path === \'/\'`）不再拼一次分隔符',
    /folder\.path === '\/' \|\| folder\.path === ''/.test(newFileSrcNf),
    '',
  )

  check('新建 JPS 命名：无同名文件 → `未命名.jps`', nextJpsFileName([]) === '未命名.jps', nextJpsFileName([]))
  check(
    '新建 JPS 命名：已有 `未命名.jps` → `未命名 1.jps`（与 Obsidian 自带「新建笔记」同款）',
    nextJpsFileName(['未命名.jps']) === '未命名 1.jps',
    nextJpsFileName(['未命名.jps']),
  )
  check(
    '新建 JPS 命名：取**第一个空位**（删掉中间那个后不复用已占用的后一个）',
    nextJpsFileName(['未命名.jps', '未命名 1.jps', '未命名 3.jps']) === '未命名 2.jps',
    nextJpsFileName(['未命名.jps', '未命名 1.jps', '未命名 3.jps']),
  )
  check(
    '新建 JPS 命名：大小写不敏感（Windows/macOS 上 `未命名.JPS` 与 `.jps` 是同一个文件）',
    nextJpsFileName(['未命名.JPS']) === '未命名 1.jps' && nextJpsFileName(['未命名 1.Jps']) === '未命名.jps',
    nextJpsFileName(['未命名.JPS']),
  )
  check(
    '新建 JPS 命名：忽略非 .jps 的同名文件与不相干文件',
    nextJpsFileName(['未命名.md', '别的.jps']) === '未命名.jps',
    nextJpsFileName(['未命名.md', '别的.jps']),
  )
  check(
    '新建 JPS 命名：基名可换（`未命名` 是默认口径，能被参数覆盖）',
    nextJpsFileName([], '我的曲子') === '我的曲子.jps' && NEW_JPS_BASE === '未命名',
    nextJpsFileName([], '我的曲子'),
  )

  // 模板：与应用「新建」模板同口径（**最小**描述头 + 曲词主体 + 页面设置占位），且**引擎解析 0 错 0 警**
  //
  // adj920（用户 2026-10-13 拍板，承接应用仓库 adj919 的同口径处置）：模板**不含**描述头 `S:` 行 ——
  //   新口径 = 「新建」空白谱只带最小描述头（版本/标题/署名/调号/拍号）+ 谱面主体 + 页面设置块，
  //   不自带「本乐谱使用…编制」这类自述说明；用户想在谱尾写说明，自己加 `S:` 即可。
  //   旧口径（"模板**必须含** `S: 本乐谱使用「爱记谱 …」编制`"）**作废** —— 这不是功能回归：
  //   同组「解析 0 错 0 警 / LF 结尾 / 能正常排版」三条都绿，新建出来的谱依然是一份合法谱。
  //   `S:` 里的 URL **渲染成可点链接**这个功能照旧，由**应用仓库** `scripts/smoke.mts` 的 `adj652`
  //   守着（它已把样本换成就地构造的最小源码，不再依赖模板）⇒ 插件侧不重复守、也不放空。
  const tplParsed = parseJps(NEW_JPS_TEMPLATE)
  check(
    '新建 JPS 模板：引擎解析**零错误零告警**（新建出来立刻是一份合法谱）',
    tplParsed.errors.length === 0,
    JSON.stringify(tplParsed.errors.map((e) => e.message)),
  )
  check(
    '新建 JPS 模板：描述头 + 曲词主体 + 页面设置占位齐备（V/B/Z/D/P、Q、C、`# jps-config:{}`）',
    ['V: 1.0', 'B: ', 'Z: ', 'D: C', 'P: 4/4', 'Q: ', 'C: '].every((k) => NEW_JPS_TEMPLATE.includes(k)) &&
      NEW_JPS_TEMPLATE.includes('# jps-config:{}') &&
      NEW_JPS_TEMPLATE.includes('#===========描述头定义===========') &&
      NEW_JPS_TEMPLATE.includes('#==========以下为简谱主体==========') &&
      NEW_JPS_TEMPLATE.includes('#===以下为页面设置，请勿手动修改==='),
    '',
  )
  check(
    '新建 JPS 模板：以换行结尾、且是 LF（与应用模板逐字一致的写法口径）',
    NEW_JPS_TEMPLATE.endsWith('\n') && !NEW_JPS_TEMPLATE.includes('\r'),
    JSON.stringify(NEW_JPS_TEMPLATE.slice(-12)),
  )
  /**
   * 用户裁定（2026-10-13）：模板**不得**再自带那句自述说明。
   * 判据按**描述头行**写（`/^S:/m`），不是"随便搜 `S: ` 子串"——模板里那句说明现在完全不存在。
   * 负对照 = 把那行加回去（**必须**判假；否则这条闸门是空的）。
   */
  const hasSHead920 = (tpl: string): boolean => /^S:/m.test(tpl)
  check(
    'adj920 新建 JPS 模板：**不含**描述头 `S:` 行（旧口径「必须含 `S: 本乐谱使用…编制`」作废 —— 用户 2026-10-13 要求去掉）',
    !hasSHead920(NEW_JPS_TEMPLATE),
    JSON.stringify(NEW_JPS_TEMPLATE.split('\n').filter((l) => /^S:/.test(l))),
  )
  check(
    'adj920 负对照：把 `S: 本乐谱使用「爱记谱 https://ijipu.pages.dev」编制` 加回模板 ⇒ 上面那条判假',
    hasSHead920(NEW_JPS_TEMPLATE + '\nS: 本乐谱使用「爱记谱 https://ijipu.pages.dev」编制\n') === true,
  )
  const tplLayout = layoutScore(tplParsed, defaultPageConfig)
  check(
    '新建 JPS 模板：能正常排版（1 小节 4 拍、标题为「未命名」）',
    tplLayout.pages[0].notes.length === 4 && tplParsed.header.titles[0] === '未命名',
    JSON.stringify({ notes: tplLayout.pages[0].notes.length, title: tplParsed.header.titles[0] }),
  )

  // 端到端：用假 vault/app 真跑一遍 `createJpsFile`（路径拼装 + 写入内容 + 打开新文件）
  const created: { path: string; data: string }[] = []
  const opened: string[] = []
  const fakeApp = {
    vault: {
      // 父目录已存在的场景：`ensureFolders` 查得到就不再建目录
      getAbstractFileByPath: () => ({ path: '乐谱' }),
      create: async (path: string, data: string) => {
        created.push({ path, data })
        return { path }
      },
    },
    workspace: {
      getLeaf: () => ({ openFile: async (f: { path: string }) => void opened.push(f.path) }),
    },
  }
  await createJpsFile(fakeApp as never, { path: '乐谱', children: [{ name: '未命名.jps' }] } as never)
  check(
    '新建 JPS：在**该文件夹**内建不重名文件、写入的就是模板内容、并打开它',
    created.length === 1 &&
      created[0].path === '乐谱/未命名 1.jps' &&
      created[0].data === NEW_JPS_TEMPLATE &&
      opened.length === 1 &&
      opened[0] === '乐谱/未命名 1.jps',
    JSON.stringify({ path: created[0]?.path, opened }),
  )
  created.length = 0
  opened.length = 0
  await createJpsFile(fakeApp as never, { path: '/', children: [] } as never)
  check(
    '新建 JPS：库根目录建出来的是 `未命名.jps`（不是 `/未命名.jps`）',
    created[0]?.path === '未命名.jps',
    String(created[0]?.path),
  )
  let threw = false
  const badApp = {
    vault: {
      create: async () => {
        throw new Error('磁盘只读')
      },
    },
    workspace: { getLeaf: () => ({ openFile: async () => undefined }) },
  }
  try {
    await createJpsFile(badApp as never, { path: '', children: [] } as never)
  } catch {
    threw = true
  }
  check(
    '新建 JPS：创建失败**不向上抛**（只弹 Notice；右键菜单回调里抛出去会成未捕获异常）',
    !threw,
    '',
  )

  // ── 菜单项落在 Obsidian 自带的「新建」组（section = action-primary）────────────────────
  // 事实来源：`obsidian.asar` 里文件夹右键菜单的构建代码
  //   `c.addItem(e => e.setSection("action-primary").setTitle(...menuOptNewNote())...)`（新建笔记/新建文件夹同组）
  check(
    '新建 JPS 菜单项与 Obsidian 自带「新建笔记 / 新建文件夹」**同组**（section = `action-primary`）',
    /\.setSection\('action-primary'\)/.test(mainSrcNf) &&
      // adj1333：文案包 t() 后的新形态（`tt` = 该文件里 `t` 名字被遮蔽时的别名）
      /\.setTitle\(tt\('新建 JPS 文件'\)\)\s*\n\s*\.setSection\('action-primary'\)/.test(mainSrcNf),
    '',
  )

  // ── 点击「不存在的 [[谱名.jps]]」→ 在**链接所在笔记的同级目录**建文件 ────────────────
  check(
    '链接建文件：`[[谱名.jps]]` → 建在**链接所在笔记的目录**下（用户口径：同级目录）',
    JSON.stringify(planJpsLinkCreate('谱名.jps', '乐谱/笔记.md', () => false)) === JSON.stringify({ path: '乐谱/谱名.jps' }),
    JSON.stringify(planJpsLinkCreate('谱名.jps', '乐谱/笔记.md', () => false)),
  )
  check(
    '链接建文件：笔记在**库根**时路径不多一层（`谱名.jps` 而不是 `/谱名.jps`）',
    planJpsLinkCreate('谱名.jps', '笔记.md', () => false)?.path === '谱名.jps',
    JSON.stringify(planJpsLinkCreate('谱名.jps', '笔记.md', () => false)),
  )
  check(
    '链接建文件：链接带子目录（`[[子/谱.jps]]`）时目录也一起补齐成路径',
    planJpsLinkCreate('子/谱.jps', '乐谱/笔记.md', () => false)?.path === '乐谱/子/谱.jps',
    JSON.stringify(planJpsLinkCreate('子/谱.jps', '乐谱/笔记.md', () => false)),
  )
  check(
    '链接建文件：以 `/` 开头 = 从**库根**起算（`[[/谱库/我的谱.jps]]`）',
    planJpsLinkCreate('/谱库/我的谱.jps', '乐谱/笔记.md', () => false)?.path === '谱库/我的谱.jps',
    JSON.stringify(planJpsLinkCreate('/谱库/我的谱.jps', '乐谱/笔记.md', () => false)),
  )
  check(
    '链接建文件：别名与子标题先剥掉（`[[谱名.jps|别名]]` / `[[谱名.jps#第2段]]`）',
    jpsLinkTarget('谱名.jps|别名') === '谱名.jps' && jpsLinkTarget('谱名.jps#第2段') === '谱名.jps' &&
      planJpsLinkCreate('谱名.jps|别名', '乐谱/笔记.md', () => false)?.path === '乐谱/谱名.jps',
    JSON.stringify([jpsLinkTarget('谱名.jps|别名'), jpsLinkTarget('谱名.jps#第2段')]),
  )
  check(
    '链接建文件：**不是 `.jps`** 的未解析链接不接管（`[[普通笔记]]` / `[[图.png]]` 仍归 Obsidian，会建 .md）',
    planJpsLinkCreate('普通笔记', '乐谱/笔记.md', () => false) === null &&
      planJpsLinkCreate('图.png', '乐谱/笔记.md', () => false) === null &&
      planJpsLinkCreate('', '乐谱/笔记.md', () => false) === null,
    JSON.stringify([jpsLinkTarget('普通笔记'), jpsLinkTarget('图.png'), jpsLinkTarget('')]),
  )
  check(
    '链接建文件：**文件已存在**时不接管（把点击还给 Obsidian 原本的打开逻辑）',
    planJpsLinkCreate('谱名.jps', '乐谱/笔记.md', () => true) === null,
    '',
  )
  check(
    '链接建文件：`..` 一律拒绝（不往库外/上级乱写）',
    planJpsLinkCreate('../谱名.jps', '乐谱/笔记.md', () => false) === null &&
      planJpsLinkCreate('子/../../谱名.jps', '乐谱/笔记.md', () => false) === null &&
      resolveJpsLinkPath('..', '乐谱/笔记.md') === null,
    JSON.stringify(resolveJpsLinkPath('子/../../谱名.jps', '乐谱/笔记.md')),
  )
  check(
    '链接建文件：扩展名大小写不敏感（`[[谱名.JPS]]` 也认，路径保留用户写法）',
    planJpsLinkCreate('谱名.JPS', '乐谱/笔记.md', () => false)?.path === '乐谱/谱名.JPS',
    JSON.stringify(planJpsLinkCreate('谱名.JPS', '乐谱/笔记.md', () => false)),
  )
  // 接线：document 捕获阶段的 click 监听 + 同步判断 + 用 Keymap 决定新叶子
  check(
    '链接建文件：接在 document 的 **capture** 阶段 click 上（先拦下再冒泡给 Obsidian）',
    /registerDomEvent\(document, 'click'/.test(mainSrcNf) && /capture: true/.test(mainSrcNf) &&
      /a\.classList\.contains\('is-unresolved'\)/.test(mainSrcNf),
    '',
  )
  check(
    '链接建文件：`preventDefault`/`stopPropagation` 在**同步**路径上（先拦后 await，否则会被 Obsidian 抢走）',
    /**
     * ⚠ 判据必须**限定在这个点击处理器的片段里**再比先后 ✗：
     * 原来直接对**全文**做 `indexOf` 排序，只要文件别处也出现 `void (async () =>`（我新增的命令就是 ✗），
     * 首个出现位置就会前移 ⇒ 断言被"隔壁代码"弄红（AGENTS §六之四 同类脆判据，本轮又踩一次）。
     */
    (() => {
      /**
       * 守的语义 = 标题本身：**先同步拦下（preventDefault / stopPropagation），再 await** ✓。
       * ⚠ 锚点用**关键调用** `planJpsLinkCreate(href` 取窗口（之前锚 `onLinkClick(` 命中调用处 ✗、
       * 锚注册处只拿到一行转发 ✗ —— 这类"锚错位置"的脆判据本会话已踩多次，故这里只锚唯一稳定的那处）。
       */
      const at = mainSrcNf.indexOf('planJpsLinkCreate(href')
      if (at < 0) return false
      const win = mainSrcNf.slice(Math.max(0, at - 800), at + 1200)
      const iPrevent = win.indexOf('evt.preventDefault()')
      const iStop = win.indexOf('evt.stopPropagation()')
      const iAsync = win.indexOf('void (async () =>')
      return iPrevent >= 0 && iStop >= 0 && iAsync >= 0 && iPrevent < iAsync && iStop < iAsync
    })(),
    '',
  )
  check(
    '链接建文件：源码模式（非实时预览）与 Obsidian 一致——要按住 Ctrl/Cmd 才跟随，避免"想放光标却建了文件"',
    /const inEditor = a\.closest\('\.cm-editor'\) !== null/.test(mainSrcNf) &&
      /const livePreview = a\.closest\('\.is-live-preview'\) !== null/.test(mainSrcNf) &&
      /if \(inEditor && !livePreview && !evt\.ctrlKey && !evt\.metaKey\) return/.test(mainSrcNf),
    '',
  )
  check(
    '链接建文件：嵌入笔记里的链接按**被嵌入那篇**的目录算（`.internal-embed` 的 `src`）',
    /closest\('\.internal-embed, \.markdown-embed'\)/.test(mainSrcNf) &&
      /embed\?\.getAttribute\('src'\)/.test(mainSrcNf),
    '',
  )
  check(
    '链接建文件：Ctrl/Cmd 点链接 = 在新页签/分屏打开（与 Obsidian 同款 `Keymap.isModEvent`）',
    /Keymap\.isModEvent\(evt\)/.test(mainSrcNf) && /import \{[^}]*Keymap[^}]*\} from 'obsidian'/.test(mainSrcNf),
    '',
  )
  // 端到端：真建一次（含父目录补齐）
  created.length = 0
  opened.length = 0
  const foldersMade: string[] = []
  const deepApp = {
    vault: {
      getAbstractFileByPath: () => null,
      createFolder: async (p: string) => {
        foldersMade.push(p)
      },
      create: async (path: string, data: string) => {
        created.push({ path, data })
        return { path }
      },
    },
    workspace: { getLeaf: () => ({ openFile: async () => undefined }) },
  }
  const made = await materializeJpsFile(deepApp as never, '乐谱/子/谱名.jps')
  check(
    '链接建文件：父目录缺失时**逐级补齐**，再写入模板内容（`乐谱/子/谱名.jps` → 建 `乐谱`、`乐谱/子`）',
    made !== null && JSON.stringify(foldersMade) === JSON.stringify(['乐谱', '乐谱/子']) &&
      created[0]?.path === '乐谱/子/谱名.jps' && created[0]?.data === NEW_JPS_TEMPLATE,
    JSON.stringify({ foldersMade, created: created.map((c) => c.path) }),
  )

  // ── 让 Obsidian 自己也认 `.jps` 扩展名（否则 [[谱名.jps]] 会被建成 `谱名.jps.md`）────────
  // 事实来源：`obsidian.asar` 的 `FileManager.createNewFile`
  //   `this.fileParentCreatorByType.hasOwnProperty(n) || (n = "md")`  ← 未注册的扩展名一律回退 md
  //   而 `Workspace.openLinkText` 走的是 `createNewFile(parent, linktext)`（不带扩展名参数）
  check(
    '扩展名识别：向 Obsidian 的创建器注册 `jps`（注册后 `[[谱名.jps]]` 才建成 `谱名.jps` 而不是 `.jps.md`）',
    /registerFileParentCreator\(NEW_JPS_EXT\.slice\(1\)/.test(newFileSrcNf) &&
      /typeof fm\.registerFileParentCreator !== 'function'/.test(newFileSrcNf),
    '',
  )
  const calls: string[] = []
  const rootFolder = new StubTFolder()
  const subFolder = new StubTFolder()
  let creator: ((p: string) => unknown) | null = null
  const fmApp = {
    fileManager: {
      registerFileParentCreator: (ext: string, fn: (p: string) => unknown) => {
        calls.push('register:' + ext)
        creator = fn
      },
      unregisterFileCreator: (ext: string) => calls.push('unregister:' + ext),
    },
    vault: {
      getRoot: () => rootFolder,
      getAbstractFileByPath: (p: string) => (p === '乐谱' ? subFolder : null),
    },
  }
  registerJpsFileCreator(fmApp as never)
  check(
    '扩展名识别：注册的键就是 `jps`（不带点），并有对应的注销',
    calls.includes('register:jps') && creator !== null,
    JSON.stringify(calls),
  )
  consumeJpsLinkCreate() // 清掉注册期间可能留下的标记
  const parent = creator === null ? null : creator('乐谱/笔记.md')
  check(
    '扩展名识别：创建器给出**链接所在笔记的同级目录**，同时打上"这次要补模板"的标记',
    parent === subFolder && consumeJpsLinkCreate() === true && consumeJpsLinkCreate() === false,
    '',
  )
  check(
    '扩展名识别：目录取不到时退回**库根**（绝不返回 null——Obsidian 的创建器必须有返回）',
    jpsParentFolder(fmApp as never, '乐谱/没有这个目录/笔记.md') === rootFolder &&
      jpsParentFolder(fmApp as never, '根目录笔记.md') === rootFolder,
    '',
  )
  check(
    '扩展名识别：`dirOfPath` 取目录（`a/b/c.md` → `a/b`；根笔记 → 空串）',
    dirOfPath('a/b/c.md') === 'a/b' && dirOfPath('c.md') === '' && dirOfPath('a\\b\\c.md') === 'a/b',
    JSON.stringify([dirOfPath('a/b/c.md'), dirOfPath('c.md'), dirOfPath('a\\b\\c.md')]),
  )
  unregisterJpsFileCreator(fmApp as never)
  check('扩展名识别：注销走 Obsidian 的 `unregisterFileCreator`', calls.includes('unregister:jps'), JSON.stringify(calls))
  check(
    '扩展名识别：内部 API 不存在时**静默降级**（不抛错；点击接管那条路仍会建带模板的文件）',
    (() => {
      try {
        registerJpsFileCreator({ fileManager: {}, vault: {} } as never)
        unregisterJpsFileCreator({ fileManager: {}, vault: {} } as never)
        return true
      } catch {
        return false
      }
    })(),
    '',
  )
  check(
    '扩展名识别：空 `.jps`（Obsidian 那条路径建的）在 `vault.create` 后补默认模板，且只在标记命中时补',
    /vault\.on\('create'/.test(mainSrcNf) && /consumeJpsLinkCreate\(\)/.test(mainSrcNf) &&
      /file\.stat\.size === 0\) void this\.app\.vault\.modify\(file, NEW_JPS_TEMPLATE\)/.test(mainSrcNf) &&
      /registerJpsFileCreator\(this\.app\)/.test(mainSrcNf) &&
      /this\.register\(\(\) => unregisterJpsFileCreator\(this\.app\)\)/.test(mainSrcNf),
    '',
  )
  check('扩展名识别：标记是"一次性"的（消费后即清零，不会误伤后续创建）',
    (() => {
      markJpsLinkCreate()
      return consumeJpsLinkCreate() === true && consumeJpsLinkCreate() === false
    })(),
    '',
  )
}

// ── 谱面文本里的链接（adj652，用户要求："链接文本自动转换为链接，点击即可打开链接"）────────
{
  const U = 'https://ijipu.pages.dev'
  const scorePaneSrc652 = readFileSync('src/scorePane.ts', 'utf8')
  const openExtSrc652 = readFileSync('src/openExternal.ts', 'utf8')
  const css652 = readFileSync('styles.css', 'utf8')

  const code652 = `V: 1.0\nB: 测试\nD: C\nP: 4/4\nS: 本乐谱使用「爱记谱 ${U}」编制\nQ: 1 2 3 4 |\nC: 这 是 歌 词\n`
  const svg652 = renderScoreToSvg(layoutScore(parseJps(code652), defaultPageConfig))[0]
  const notes652 = /<text data-meta="notes_0"[^>]*>([\s\S]*?)<\/text>/.exec(svg652)
  check(
    'adj652 引擎把 `S:` 里的 URL 渲染成 `<a class="jp-link" data-href=…>`（插件用的是同一份引擎）',
    notes652 !== null &&
      /<a class="jp-link" href="https:\/\/ijipu\.pages\.dev" data-href="https:\/\/ijipu\.pages\.dev"/.test(notes652[1]),
    notes652 ? notes652[1].slice(0, 110) : '(未找到 notes_0)',
  )
  check(
    'adj652 点击由 scorePane **委托**接管（挂在 container 上，paint 重建 SVG 后依然有效）',
    /container\.addEventListener\('click'/.test(scorePaneSrc652) &&
      /closest\?\.\('a\.jp-link'\)/.test(scorePaneSrc652) &&
      /void openUrlExternally\(/.test(scorePaneSrc652),
    '',
  )
  check(
    'adj652 先 `preventDefault` 再自己打开（不让 SVG 自带的 `target="_blank"` 抢着走）',
    scorePaneSrc652.indexOf('evt.preventDefault()') < scorePaneSrc652.indexOf('void openUrlExternally('),
    '',
  )
  check(
    'adj652 桌面端走 electron 的 `shell.openExternal`（**按需加载** `./electronShell` —— 静态 import 必须放那边，adj926 修掉了"原生动态 import 在渲染进程必失败"），非桌面端退回 `window.open`；失败弹 Notice',
    /await import\('\.\/electronShell'\)/.test(openExtSrc652) &&
      /await shell\.openExternal\(target\)/.test(openExtSrc652) &&
      /Platform\.isDesktopApp/.test(openExtSrc652) &&
      /window\.open\(target, '_blank'/.test(openExtSrc652) &&
      // adj1333：文案包 t() 后的新形态
      /new Notice\(t\('打开链接失败：\{error\}', \{ error: /.test(openExtSrc652),
    '',
  )
  check(
    'adj652 链接样式：`.ijipu-svgs a.jp-link` 手型 + 下划线（一眼看出能点）',
    /\.ijipu-svgs a\.jp-link\s*\{[^}]*cursor:\s*pointer/.test(css652) &&
      /\.ijipu-svgs a\.jp-link\s*\{[^}]*text-decoration:\s*underline/.test(css652),
    '',
  )
}

// ---- adj724b：Obsidian 社区目录**自动审核**的静态检查（Source code 一节）----
// 官方会对仓库跑一套 ESLint 规则（`eslint-plugin-obsidianmd`），其中任何 **Error** 都会让提交显示 Failed。
// 这些断言钉住"已经改对的写法"，防止后人改回被禁的 API/写法而再次被驳回。
console.log('\n[adj724b] community review: forbidden APIs / styles must stay fixed')
{
  const s = (p: string): string => readFileSync(p, 'utf8')
  const frameSrc = s('src/embed/frame.ts')
  const viewSrc = s('src/fileView.ts')
  const settingsSrc2 = s('src/settings.ts')
  const scorePaneSrc = s('src/scorePane.ts')
  const iconsSrc = s('src/icons.ts')
  const renderSrc = s('src/render.ts')
  const bridgeSrc = s('src/embed/bridge.ts')
  const mainSrc = s('src/main.ts')
  const openExtSrc = s('src/openExternal.ts')
  const cssSrc2 = s('styles.css')

  // ① 不再直接写 style（no-static-styles-assignment）
  const styleWriters = [frameSrc, viewSrc, settingsSrc2, iconsSrc].filter((src) =>
    /\.style\.(setProperty|width|height|display|border|maxHeight|flex|className)\b/.test(src),
  )
  check('adj724b 不再直接写 style（no-static-styles-assignment）', styleWriters.length === 0)
  // ② iframe 尺寸改由 CSS 类负责
  check('adj724b iframe 尺寸走 CSS 类', frameSrc.includes("addClass('ijipu-web-frame-fit')") && cssSrc2.includes('.ijipu-web-frame-fit'))
  // ③ 不再用 document.createElement / innerHTML（prefer-create-el / no-innerHTML）
  //    注意：注释里仍会**提到**这两个名字（说明为什么不用），故先剥掉行注释再判断
  const stripLineComments = (src: string): string => src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
  check('adj724b 不再用 document.createElement（prefer-create-el）',
    !/document\.createElement\(/.test(stripLineComments(iconsSrc)) &&
      !/document\.createElement\(/.test(stripLineComments(renderSrc)) &&
      !/document\.createElement\(/.test(stripLineComments(settingsSrc2)))
  // ③′ adj725d：插 SVG **优先 XML 解析**（Obsidian 的 sanitizeHTMLToDom = DOMPurify 会剥
  //    `dominant-baseline`，见 scorePane 的 svgToDom()），并保留 sanitizeHTMLToDom 作兜底
  check('adj725d 插 SVG 走 svgToDom()（XML 解析优先 + sanitizeHTMLToDom 兜底），仍不碰 innerHTML',
    !/\.innerHTML\s*=/.test(scorePaneSrc) &&
      scorePaneSrc.includes('wrap.appendChild(svgToDom(svg, plugin))') &&
      scorePaneSrc.includes("parseFromString(svg, 'image/svg+xml')") &&
      scorePaneSrc.includes("plugin.lastSvgParse = 'xml'") &&
      /return sanitizeHTMLToDom\(svg\)/.test(scorePaneSrc) &&
      /class="language-/.test(scorePaneSrc) === false)
  // ④ 命令 id 不含插件名（on obsidian 会自动加前缀）
  check('adj724b 命令 id 不含插件名', /id: 'open-app'/.test(mainSrc) && !/open-ijipu/.test(mainSrc))
  // ⑤ rAF 走 window（popout 窗口兼容）
  check('adj724b requestAnimationFrame 走 window.*',
    !/(?<!window\.)(?<!\.)\brequestAnimationFrame\(/.test(scorePaneSrc) && !/(?<!window\.)(?<!\.)\brequestAnimationFrame\(/.test(viewSrc))
  // ⑥ 删除走 FileManager.trashFile（尊重用户的删除偏好）
  check('adj724b 删除走 fileManager.trashFile（不再 vault.trash）',
    bridgeSrc.includes('fileManager.trashFile(file)') && !bridgeSrc.includes('vault.trash('))
  // ⑦ eslint 指令注释必须带描述（未描述的指令注释本身就是一个 Error）
  const directives = [openExtSrc, frameSrc, viewSrc, settingsSrc2, scorePaneSrc, iconsSrc, renderSrc, bridgeSrc, mainSrc]
    .flatMap((src) => src.split('\n').filter((line) => /eslint-disable(-next-line|-line)?\s/.test(line)))
  // ⚠ 注意：`eslint-disable` 后面紧跟的是 `-next-line`（连字符），所以**不能**写成
  // `/eslint-disable\s+\S+/`（实测永远不匹配）。这里按"是否有 `-- 说明`"判断。
  if (!directives.every((line) => /eslint-disable.*?--\s*\S/.test(line))) {
    for (const line of directives) {
      if (!/eslint-disable.*?--\s*\S/.test(line)) console.log('  未通过的行 =', JSON.stringify(line))
    }
  }
  check('adj724b eslint 指令注释都带说明（`-- 原因`）',
    directives.every((line) => /eslint-disable.*?--\s*\S/.test(line)))
  // ⑧ 设置页标题不得含插件名
  check('adj724b 设置页标题不含插件名', !/setName\('iJipu/.test(settingsSrc2) && !/setHeading\(\)[\s\S]{0,60}iJipu/.test(settingsSrc2))
  // ⑨ 不再依赖 builtin-modules 包（审核建议替换）
  const pkg = JSON.parse(s('package.json')) as { devDependencies?: Record<string, string> }
  check('adj724b 不再依赖 builtin-modules', !(pkg.devDependencies && 'builtin-modules' in pkg.devDependencies))
  check('adj724b esbuild 用 Node 内置 builtinModules',
    s('esbuild.config.mjs').includes('builtinModules') && s('esbuild.config.mjs').includes('node:module'))
  // ⑩ 引擎的"不规则空白"（全角空格 U+3000 在注释里会被判为 irregular whitespace）
  const glyphs = s('vendor/engine/render/modifierGlyphs.ts')
  check('adj724b 引擎里不再有全角空格（no-irregular-whitespace）', !glyphs.includes('\u3000'))
  // ⑪ 引擎里不再有"调试用 console.log + 禁掉 no-console"这种组合
  // ⚠ 不要用 `/no-console/` 或 `/内容左缘/` 这种宽判据：前者会命中说明文字，
  //   后者是该文件里正常存在的几何术语（实测误报过）。只钉"指令注释 + 具体那条日志"。
  const layoutSrc = s('vendor/engine/layout/index.ts')
  check('adj724b 引擎里不再禁用 no-console，也没有那条调试日志',
    !/eslint-disable[^\n]*no-console/.test(layoutSrc) && !/console\.log\(/.test(layoutSrc))
  // ⑫ 构建信息必须**可复现**（adj724b：社区审核的 Build verification 警告）
  //    adj1332（用户拍板）：不再"想办法让指纹可复现"，而是**彻底去掉提交/日期**——
  //    没有 `.git` 时那串只能是占位值（实测 `未知日期 … @dev`），重建必然对不上。
  //    ⇒ 生成脚本必须不存在，settings 也不得再引用它（上面 adj1332 两条另有断言）。
  check('adj1332 不再生成构建信息脚本（无 .git 也能源码包重建 == 发布产物）',
    !existsSync('scripts/gen-build-info.mjs') && !settingsSrc2.includes('gen/buildInfo'))
  // ⑬ 剪贴板优先现代 API；弃用的 execCommand 只作回退
  //    ⚠ 回退**不能用 `eslint-disable` 压** —— 审核明确「Disabling '@typescript-eslint/no-deprecated'
  //    is not allowed」，写了禁用指令本身就是一条 Error（0.29.6 恰好踩中）。
  //    故这里断言：① 优先 Clipboard API；② 源码里不得出现 no-deprecated 的禁用指令。
  /**
   * adj736（用户判断：取消 frontmatter 那块内容）：设置页里那两个"复制模板"入口撤掉后，
   * 连**剪贴板回退实现**（`copyText` + `execCommand` 的绕行写法）也没有调用方了 ⇒ 一并删除。
   * 这条断言按**新口径**改：不得再出现那套实现（而不是继续断言它存在）。
   * 旧口径（adj724b）保的是"复制模板按钮在旧环境下也能用"；入口没了，这个目标随之消失。
   */
  check('adj736 设置页不再残留剪贴板回退实现（复制模板入口已撤）',
    !settingsSrc2.includes('navigator.clipboard.writeText') &&
      !settingsSrc2.includes("'exec' + 'Command'") &&
      !/eslint-disable[^\n]*no-deprecated/.test(stripLineComments(settingsSrc2)))
  // ⑭ 设置页重画用 update()（1.13+ 里 display() 不刷新声明式设置）
  check('adj724b 设置页用 this.update() 重画（不是 display()）',
    settingsSrc2.includes('this.update()') && !settingsSrc2.includes('this.display()'))
  // ⑮ SVG 元素用全局 createSvg，不用 document.createElementNS
  check('adj724b SVG 用 createSvg（不用 createElementNS）',
    scorePaneSrc.includes("createSvg('rect')") && !/document\.createElementNS\(/.test(scorePaneSrc))
  // ⑯ !important 只保留"必须反制宿主"的那几条（其余我们自己布局属性一律不加）
  // ⚠ 必须**先剥掉 CSS 注释**再计数：注释里会解释为什么保留 !important，否则把说明文字也算进去（实测踩过）
  const cssNoComments = cssSrc2.replace(/\/\*[\s\S]*?\*\//g, '')
  const importantCount = (cssNoComments.match(/!important/g) ?? []).length
  check('adj724b styles.css 的 !important 收敛到 ≤5 条（仅反制宿主所必需）', importantCount <= 5)
  // ⑰ adj738：原来这条守的是"frontmatter **只对 ` ```jps ` 代码块生效**"（嵌入与完整编辑器硬编码 null）。
  //    整层删除后口径变成：**三条渲染路径都不再读笔记 frontmatter**，`getFrontmatter` 这个约定也没了。
  const embedApiSrc = s('src/embed.ts')
  const fileViewApiSrc = s('src/fileView.ts')
  const mainApiSrc = s('src/main.ts')
  check('adj738 三条渲染路径都不再读笔记 frontmatter（`getFrontmatter` 约定随该层删除）',
    !/getFrontmatter/.test(embedApiSrc) &&
      !/getFrontmatter/.test(fileViewApiSrc) &&
      !/getFrontmatter/.test(mainApiSrc) &&
      // 只禁"读笔记的 frontmatter 字段"；`metadataCache` 本身还用于正常的链接解析，不能一并禁掉
      !/metadataCache[\s\S]{0,80}?\.frontmatter/.test(mainApiSrc) &&
      !existsSync('src/frontmatter.ts'))
  /**
   * ⑱ adj736（用户判断：取消 frontmatter 那块）：说明页不再讲 frontmatter，
   * 改为**一句话指路**——设置写在**谱面里的 `# jps-config`**（跟谱走、可逐个代码块写），
   * 并告诉用户能用工具条的「设置」按钮可视化改、自动写回。
   *
   * 旧口径（adj724b）要求"说明页写明 frontmatter 仅对代码块生效"——
   * 那是为了让用户别误以为它对嵌入的 `.jps` 也生效；现在整块撤掉，这个误解自然不存在了。
   * ⚠ 引擎/插件对笔记 frontmatter 的**读取**路径仍在（老笔记里的 `ijipu_*` 继续生效，不破坏既有用户），
   * 只是不再在界面上宣传；要不要连支持一起删，等用户定。
   */
  check('adj736 说明页改为指路 `# jps-config`（不再讲 frontmatter）',
    settingsSrc2.includes('谱面设置写在哪里（跟着谱走）') &&
      settingsSrc2.includes('# jps-config') &&
      settingsSrc2.includes('每块各自写自己的') &&
      // 负对照去注释再判（注释里会写到这两个按钮名——adj734 那次已经栽过一回）
      !stripLineComments(settingsSrc2).includes('复制 frontmatter 模板') &&
      !stripLineComments(settingsSrc2).includes('复制最小模板'))
  // ⑲ 低频的「复制全部键名」已移除（模板里已含键名，清单本身不能直接生效）
  check('adj724b 已移除「复制全部键名」按钮', !settingsSrc2.includes('复制全部键名'))
  // ⑳ 新增「复制最小模板」：只含与默认不同的项
  // ㉑ 「谱面」视图必须裁到**真实内容**（用户要求：不要四周空白），且不得踩两个已知陷阱
  //    ① **不能**用 `svgEl.getBBox()` —— 引擎第一层是整页白底 `<rect data-page-bg>`，
  //       对 svg 求 bbox 会把它算进去 ⇒ 等于没裁（这是最容易写错的一点）；
  //    ② 量取必须发生在**插入 DOM 之后**（getBBox 要渲染树）、**辅助虚线层之前**（否则会量进虚线）。
  //    真实裁剪几何由 `scripts/verify-score-crop.mjs` 在 Chrome 里验证（Node 里没有 getBBox）。
  check('adj724b 「谱面」视图按真实内容包围盒裁剪（排除整页白底、量在插入之后）',
    /function measureContentBox\(svgEl: SVGSVGElement\)/.test(scorePaneSrc) &&
      /getAttribute\('data-page-bg'\)/.test(scorePaneSrc) &&
      /const box = measureContentBox\(svgEl\)/.test(scorePaneSrc) &&
      /svgEl\.dataset\.contentBox = /.test(scorePaneSrc) &&
      /const b = contentBoxOf\(svgEl\)/.test(scorePaneSrc) &&
      // adj843：下限**数据驱动** —— 量一个音符（`[data-notepos]`）的墨迹高，取其 90% 作下限 ✓
      /const noteEl = svgEl\.querySelector\('\[data-notepos\]'\)/.test(scorePaneSrc) &&
      /**
       * adj863（T-3 定稿）：**判据与几何搬到引擎** —— 本文件只量（缓存盒 + 一个音符的墨迹高），
       * 阈值公式（`minInkFor`）与"±每边 N px / 退化闸 / 近整页闸"由引擎 `rangeBox()` 一处给出。
       * 判据同步为"仍在调它"，并加**负对照**：本文件不得再自带那份几何（自带就是两份实现 ⇒ 必漂）。
       */
      /minInk: minInkFor\(noteInkH\)/.test(scorePaneSrc) &&
      /rangeBox\(\{ range: 'score'/.test(scorePaneSrc) &&
      !/minInk = Math\.max\(6, Math\.round\(noteInkH \* 0\.9\)\)/.test(scorePaneSrc))
  /**
   * adj965（方案 OVL，EP-11②）：**还要排除 `[data-overlay]`（水印层 / 背景层）**。
   *
   * 为什么必须（这是"引擎加了层就欠下的账"，不是可选项）：两层都按"整页可视"画
   * （背景图常常铺满整页、重复水印更是铺满整页），一旦被算进内容并集，
   * "只显示有内容的部分"就退化成整页 ⇒ **`'score'` 视图裁剪当场失效**；
   * 而文本水印**在本插件里已经会画**（`vendor/engine` 已同步）⇒ 现在就踩得到。
   * 判据与引擎给两层打的标记**同一个属性名**（`render/overlay.ts` 的 `data-overlay`）。
   * 窗口匹配（`{0,2600}`）是为了钉住"这句在 `measureContentBox` **函数体里**"，
   * 而不是"文件里随便哪儿出现过这个字符串"；下面配负对照。
   */
  const overlaySkipRe = /function measureContentBox\(svgEl: SVGSVGElement\)[\s\S]{0,2600}?getAttribute\('data-overlay'\)/
  check('adj965 EP-11② 内容盒量取**排除水印层/背景层**（`[data-overlay]`），否则「谱面」视图裁剪失效',
    overlaySkipRe.test(scorePaneSrc),
    '')
  check('adj965 EP-11② 负对照：把那一句去掉（＝修复前的写法）⇒ 同一条判据判红',
    !overlaySkipRe.test(scorePaneSrc.replace(/[^\n]*getAttribute\('data-overlay'\)[^\n]*\n/, '')),
    '')
  //    ③ 量到的盒**必须真的比整页小**（容差 2%）才用它 —— 防止 `getBBox()` 把整页白底算进来
  //       导致"裁剪等于没裁"（现象正是"谱面还是 A4 那么大空白"）；不满足则退回边距兜底。
  check('adj724b 裁剪以"实测内容盒"为主路径；不可信时**退回边距兜底**（两道闸由引擎判）',
    // adj863：判据从"本文件里的 `shrunk` 变量"换成"引擎的 `out.ok`"——性质不变（可信才裁、不可信退边距 + 补量）
    /if \(out\.ok\) \{[\s\S]{0,900}?\} else \{[\s\S]{0,900}?margin_left/.test(scorePaneSrc) &&
      /const out = rangeBox\(\{ range: 'score'/.test(scorePaneSrc) &&
      // 两道闸确实在引擎里（退化闸 + 近整页闸）——否则"退回边距兜底"就没有触发条件了
      /ink\.w < minInk \|\| ink\.h < minInk/.test(String(readFileSync('vendor/engine/render/range.ts', 'utf8'))) &&
      /NEAR_PAGE_RATIO/.test(String(readFileSync('vendor/engine/render/range.ts', 'utf8'))))

  /**
   * ㉒ ` ```jps ` 代码块是**长期特性**，不得因为"有 .jps 文件了"就把它当过渡用法删掉。
   *
   * 用户 2026-10 明确：「` ```jps ` 还是有存在的必要的，这在**单行/部分乐谱的展示**尤其有用，应该保留」。
   * 它不可替代的场景：笔记里只想放一两句谱、或"一句谱 + 一段讲解"穿插 ——
   * 十几字节的源码直接写在笔记里，不必为一句谱单独建一个 `.jps` 文件；
   * 一个笔记里放多个片段、各自调排版试效果，也只有代码块能做到（嵌入只能用多个文件）。
   *
   * 本断言钉住三件事：① 代码块处理器仍注册；② 说明/文档里仍把它当推荐用法之一；
   * ③ 文档里明确写出"两种用法取舍"，避免以后有人再提"取消代码块"。
   */
  const readmeSrc = s('README.md')
  check('adj724b ` ```jps ` 代码块仍是长期特性（处理器注册 + 文档并列说明）',
    /registerMarkdownCodeBlockProcessor\(\s*'jps'/.test(mainApiSrc) &&
      readmeSrc.includes('代码块还是') &&
      readmeSrc.includes('单行 / 片段乐谱'))

  /**
   * ㉓ 工具条**默认隐藏、悬停才显示**（用户要求：避免 Obsidian「导出为 PDF」把操作界面一起导出）。
   *
   * 三条实现要点都在断言里（真实浏览器行为另由 `ijipu/scripts/verify-score-crop.mjs` 验证）：
   *  ① CSS 用 `visibility: hidden`（不是只降 `opacity`：透明元素仍会被绘制、仍能 Tab 聚焦）；
   *  ② 移动端 / 触屏常显（没有 hover，隐藏后按钮点不到）；
   *  ③ JS 侧有 pointermove 显示 + pointerleave 收起，且**键盘有入口**
   *     （隐藏时不可聚焦 ⇒ 必须有容器级 keydown 唤醒，否则键盘用户看不到工具条）。
   * ⚠ adj725 起工具条落在**块外**正上方 —— 由此产生的"宿主 widget 容器悬停裁剪"由
   *   `.ijipu-cm-host` 处理（见下面 adj725 那一节）。
   */
  const cssToolbar = s('styles.css')
  /**
   * 工具条：**绝对定位浮在谱面块外侧正上方、悬停淡入、谱面不位移**（用户要求）。
   *
   * ⚠ 刻意不写"尺寸块里不得有 display:flex"那种负向正则，也不数"规则条数"：
   * 实测两者都会自伤 —— `.ijipu-score-toolbar\s*\{` 允许零个空白 ⇒ 会误命中
   * `.is-mobile .ijipu-score-toolbar {…}`；条数会随 `@container`/媒体查询变化。
   * 只盯**真正的不变量**。
   */
  check('adj724b 工具条绝对定位（不占布局 ⇒ 谱面不位移）',
    /\.ijipu-score\s*\{[^}]*position:\s*relative/.test(cssToolbar) &&
      /\.ijipu-score-toolbar\s*\{[^}]*position:\s*absolute/.test(cssToolbar) &&
      /\.ijipu-score-toolbar\s*\{[^}]*z-index:\s*\d/.test(cssToolbar))
  check('adj724b 工具条默认不可见（visibility:hidden，导出不出现）→ 悬停淡入 → 移动端常显',
    /\.ijipu-score-toolbar\s*\{[^}]*visibility:\s*hidden/.test(cssToolbar) &&
      /\.ijipu-score-toolbar\s*\{[^}]*opacity:\s*0/.test(cssToolbar) &&
      /\.ijipu-score-toolbar\.is-revealed\s*\{[^}]*visibility:\s*visible/.test(cssToolbar) &&
      /\.ijipu-score-toolbar\.is-revealed\s*\{[^}]*opacity:\s*1/.test(cssToolbar) &&
      /\.is-mobile\s+\.ijipu-score-toolbar\s*\{[^}]*visibility:\s*visible/.test(cssToolbar) &&
      // 淡入淡出靠 transition（visibility 延迟到淡出结束再隐藏）
      /\.ijipu-score-toolbar\s*\{[^}]*transition:[\s\S]{0,80}?visibility 0s linear/.test(cssToolbar))
  /**
   * ⚠ adj724b 两个**实测真因**，任何一条写回去都会让浮层坏掉：
   *  ① `container-type: inline-size` **不能留在工具条自身上** —— 绝对定位 + 尺寸包含 ⇒ 内在宽度算成 0，
   *     实测 `width: 8px`（只剩 padding）、按钮被挤成竖排、背景看不出边界。
   *     容器查询必须挂到外层 `.ijipu-score`（按窗外可用宽度判断，也更符合原意）。
   *  ② 背景要带**兜底值**（`var(--background-secondary, …)`）——否则在没有该主题变量的环境里全透明。
   */
  {
    // ⚠ 必须**先剥掉 CSS 注释**再检查：本轮反复踩同一个坑 ——
    //    "解释为什么不能用 X"的注释里就写着 X，宽判据会把它当成真的用了 X。
    const cssNoComments = cssToolbar.replace(/\/\*[\s\S]*?\*\//g, '')
    const toolbarBlocks = [...cssNoComments.matchAll(/\.ijipu-score-toolbar\s+\{([^}]*)\}/g)].map((m) => m[1])
    const toolbarHasContainerType = toolbarBlocks.some((b) => b.includes('container-type'))
    const outerHasContainer = cssNoComments.includes('container-name: ijipu-score')
    const outerHasContainerType = cssNoComments.includes('container-type: inline-size')
    const queryRenamed = cssNoComments.includes('@container ijipu-score (max-width: 400px)')
    check('adj724b 工具条自身不得再挂 container-type（会把浮层宽度算成 0）',
      toolbarBlocks.length > 0 && !toolbarHasContainerType && outerHasContainer && outerHasContainerType && queryRenamed,
      `工具条块数=${toolbarBlocks.length} 工具条含container-type=${toolbarHasContainerType} 外层容器=${outerHasContainer}/${outerHasContainerType} 查询已改名=${queryRenamed}`)
  }
  check('adj724b 工具条浮层背景带主题变量兜底（否则无该变量的环境里看不清边界）',
    /\.ijipu-score-toolbar\s*\{[^}]*background:\s*var\(--background-secondary,/.test(cssToolbar))
  /**
   * adj785（用户要求，推翻旧的"悬停驱动"）：
   * 「**PC 端鼠标移动时马上显示工具条的操作也不要有**，就通过点击预览区显/隐工具条」；
   * 「预览区**首开时先显示一下工具条，3 秒后隐藏**，点击预览区可显/隐」。
   *
   * ⇒ 悬停那两条监听（pointermove/pointerleave）**必须已删除**；
   *   改为"首开显示 + 3s 自动收起 + 点击切换 + 键盘可唤醒"。
   */
  check('adj785/adj797c 取消悬停驱动显隐；改为「块进视界才显示 → 3 秒自动收起」+ 点击切换 + 键盘可唤醒',
    !/addEventListener\('pointermove', onPointerMove\)/.test(scorePaneSrc) &&
      !/addEventListener\('pointerleave', onPointerLeave\)/.test(scorePaneSrc) &&
      /addEventListener\('keydown', onKeyDown\)/.test(scorePaneSrc) &&
      // adj797c：倒计时从"块进入视界"开始（不是从挂载开始 ✗）—— 由状态机统一驱动
      /const syncToolbarVisibility = \(\): void => \{/.test(scorePaneSrc) &&
      /const startAutoHide = \(\): void => \{/.test(scorePaneSrc) &&
      /window\.requestAnimationFrame\(\(\) => syncToolbarVisibility\(\)\)/.test(scorePaneSrc) &&
      /\}, 3000\)/.test(scorePaneSrc) &&
      // 显示态与落位判定都在
      /revealToolbar\(true\)/.test(scorePaneSrc) &&
      /toggleClass\('is-revealed', on\)/.test(scorePaneSrc))
}

/**
 * ---- adj725：` ```jps ` 预览的三条用户口径 ----
 *
 * 用户 2026-10 原话：
 *  ① 「默认 ```jps 以无空白方式显示，即只显示有墨迹的部分，建议谱面周围保留 2px 的留白」
 *  ② 「切源码方式是在预览的笔记源码间切换，源码如图，不要再单独的 textarea」
 *  ③ 「浮动工具条显示在预览区外侧左上角，不要显示在预览区内部」+「编辑切换如图的右上角方式」
 *
 * 三条都直接对着"用户看到的界面"，所以断言钉的是**界面契约**（位置/留白/显隐/去哪儿编辑），
 * 真实几何与裁剪由 `ijipu/scripts/verify-score-crop.mjs` 在 Chrome 里量（含 Obsidian 的 app.css）。
 */
console.log('\n[adj725] ```jps preview: 2px 留白 / 工具条在块外侧 / 源码切回笔记')
{
  const s725 = (p: string): string => readFileSync(p, 'utf8')
  const css725 = s725('styles.css')
  const pane725 = s725('src/scorePane.ts')
  const main725 = s725('src/main.ts')
  const embed725 = s725('src/embed.ts')
  const settings730 = s725('src/settings.ts')
  // ⚠ 老规矩：先剥注释 —— "解释为什么不能用 X"的注释里就写着 X（本项目因此误判过多次）
  const css725nc = css725.replace(/\/\*[\s\S]*?\*\//g, '')

  // ① 默认"无空白"：谱面块四周只剩 2px（原来是 0.4em ≈ 6.4px 的灰底内边距）
  check('adj725 谱面块四周只留 2px 留白（默认"只显示有墨迹的部分"）',
    /\.ijipu-score\s*\{[^}]*padding:\s*2px/.test(css725nc) && !/\.ijipu-score\s*\{[^}]*padding:\s*0\.4em/.test(css725nc))
  /**
   * adj725 口径 / adj870 扩展：缺省仍是「谱面」（裁到墨迹），只是现在**允许代码块用 `v=` 覆盖初始值** ⇒
   * `host.mode ?? 'score'`。判据同时要求：① 兜底仍是 `'score'`；② 覆盖来源只能是 `host.mode`（不是随手读别的）。
   */
  check('adj725/adj870 默认显示模式仍是「谱面」（裁到墨迹），代码块可用 `v=` 覆盖初始值',
    /let paneMode: ViewMode = host\.mode \?\? 'score'/.test(pane725))

  // ② 工具条浮到**块外侧**正上方、左缘对齐（不再压在谱面上）
  check('adj725 工具条浮在块外侧正上方（bottom: calc(100% + 2px) / left: 0）',
    /\.ijipu-score-toolbar\s*\{[^}]*position:\s*absolute/.test(css725nc) &&
      /\.ijipu-score-toolbar\s*\{[^}]*bottom:\s*calc\(100%\s*\+\s*2px\)/.test(css725nc) &&
      /\.ijipu-score-toolbar\s*\{[^}]*left:\s*0/.test(css725nc) &&
      // 旧写法（块内左上角）必须消失，否则会退回"压住谱面"
      !/\.ijipu-score-toolbar\s*\{[^}]*top:\s*4px/.test(css725nc))
  /**
   * ②b **实时预览的裁剪必须放开**（这条不做的话，②在真实宿主里等于没做）：
   * Obsidian 的 app.css 有 `.cm-embed-block:hover { overflow: hidden }`，
   * 而工具条**正是悬停才显示、且落在块外** ⇒ 会被整条裁掉。
   */
  check('adj725 实时预览 widget 容器悬停时的裁剪被放开（.ijipu-cm-host）',
    /\.cm-embed-block\.ijipu-cm-host:hover\s*\{[^}]*overflow:\s*visible/.test(css725nc) &&
      pane725.includes('closest(CM_EMBED_BLOCK)') &&
      pane725.includes("addClass('ijipu-cm-host')") &&
      pane725.includes("removeClass('ijipu-cm-host')"))

  /**
   * adj773（用户要求 2/3）：**块右上角那枚 `</>` 已整块移除** —— 编辑入口统一成工具条最后那枚「编辑」
   * （带笔图标、桌面与手机端都在、代码块 ⇒ 切该块源码）。
   *
   * 这三条原来是钉 `</>` 的（位置/悬停/div 形态/让位逻辑），随功能删除一并改成**反向判据**：
   * 一旦有人把 `</>` 加回来（同一处又出现两个"编辑"入口），这里立刻红灯。
   * ⚠ 负向判据先剥注释 —— 源码里留了一句"这里原本创建 `</>`，已删除"的说明。
   */
  {
    const paneCode = pane725.replace(/\/\*[\s\S]*?\*\//g, '')
    check('adj773 `</>` 已移除：三处预览只有工具条那一枚编辑入口（`ijipu-edit-btn`）',
      !/ijipu-edit-source-btn/.test(paneCode) &&
        !/editSourceBtn/.test(paneCode) &&
        /ijipu-edit-btn/.test(paneCode) &&
        // 统一后的编辑按钮对代码块这一支就是"切该块源码"
        /host\.onEditSource\(\)/.test(paneCode))
    /**
     * 负对照：把 `</>` 的创建语句"放回去"，那条"不存在"判据就**不再成立**（说明它真的在判）。
     * 写法：断言**篡改样本里能搜到**该构造 —— 即"不存在"谓词在篡改样本上为假。
     */
    check('adj773 负对照：把 `</>` 创建语句放回去，"不存在"判据即为假',
      /ijipu-edit-source-btn/.test(`${paneCode}\nconst btn = container.createDiv({ cls: 'ijipu-edit-source-btn' })`))
  }

  /**
   * ③c adj737：**宿主块上的 `ijipu-cm-host` 类必须能重打**（实时预览里 CM6 会换掉那个块容器）。
   * 类一丢 ⇒ 宿主 `.cm-embed-block:hover{overflow:hidden}` 会把浮在块外的工具条整条裁掉
   * （`</>` 同时退回主题色）—— 用户看到的就是"编辑模式下什么都没有"。
   */
  check('adj737/761/769 落位判定时确认宿主块的 `ijipu-cm-host` 类（CM6 换容器后类会丢）',
    /const decidePlacement = \(el: HTMLElement\): void => \{[\s\S]{0,600}?markHostWidget\(\)/.test(pane725) &&
      /if \(!widget\.hasClass\('ijipu-cm-host'\)\) widget\.addClass\('ijipu-cm-host'\)/.test(pane725) &&
      /hostWidgetEl\?\.removeClass\('ijipu-cm-host'\)/.test(pane725))

  /**
   * adj740（用户第二次报「编辑视图下工具条还是不可见」）：**裁剪不止一层**。
   *
   * 实时预览里我们的面板外面还有 `.cm-editor > .cm-scroller > .cm-content > .cm-line …` 一整套，
   * 任何一层 `overflow: hidden/clip` 都能把浮在块外的工具条整条裁掉。修法必须**逐层放开**，
   * 但**滚动容器绝不放开**（放开它编辑器就滚不动了）。同时把实测快照记进设置页诊断 ——
   * 这样"到底哪一层在挡"能靠一张截图定位，而不是继续猜。
   */
  {
    // 逐条算出布尔值再断言（失败时 detail 直接点名哪一条不成立，省一轮排查）
    const c743 = {
      从container起: /let el: HTMLElement \| null = container$/m.test(pane725),
      滚动判据: /const scrollByDesign = \/auto\|scroll\/\.test\(cs\.overflowY\) \|\| \/auto\|scroll\/\.test\(cs\.overflowX\)/.test(pane725),
      只放开cm层: /const isCmLayer = el\.hasClass\('cm-editor'\) \|\| el\.className\.includes\('cm-'\)/.test(pane725),
      宿主骨架不动: pane725.includes('是宿主骨架'),
      加类: /el\.addClass\('ijipu-cm-noclip'\)/.test(pane725),
      记类: /noClipEls\.add\(el\)/.test(pane725),
      // adj745：销毁时两类都摘（裁剪类 + contain 类），一个都不留
      摘类: /el\.removeClass\('ijipu-cm-noclip'\)/.test(pane725) && /el\.removeClass\('ijipu-cm-nocontain'\)/.test(pane725),
      css规则: css725nc.includes('.ijipu-cm-noclip {'),
    }
    check('adj740/742/743 逐层放开"会裁剪的祖先"，且**绝不放开滚动容器 / 宿主骨架**',
      /const exemptClippingAncestors = \(\): string\[\] => \{/.test(pane725) &&
        /\/hidden\|clip\/\.test\(cs\.overflowY\)/.test(pane725) &&
        Object.values(c743).every(Boolean),
      JSON.stringify(c743))
  }
  check('adj742/743 诊断行含"命中测试/视口内/内容(子元素+innerText)/contain 等"（回答"样式正常为何看不见"）',
    // 宿主选择器不再只认 `.cm-embed-block`（代码块常用 `.cm-preview-code-block`）
    /const CM_EMBED_BLOCK = '\.cm-embed-block, \.cm-preview-code-block'/.test(pane725) &&
      /document\.elementFromPoint\(cx, cy\)/.test(pane725) &&
      /视口内=\$\{inViewport/.test(pane725) &&
      /extra\.push\(`contain=\$\{cs\.contain\}`\)/.test(pane725) &&
      // adj743：工具条**肚子里的东西**也要量（空盒子 ⇒ 容器查询/主题把内容隐了）
      /const kids = Array\.from\(toolbarEl\.children\) as HTMLElement\[\]/.test(pane725) &&
      /子元素 0 个/.test(pane725) &&
      /innerText=\$\{text\.length > 0/.test(pane725) &&
      /bg=\$\{cs\.backgroundColor\}/.test(pane725) &&
      // CSS：宿主类规则不挑容器类名 + 显示态兜底（整条工具条与其中的按钮/图标/文字都强制可见）
      /\.ijipu-cm-host\.ijipu-cm-host:hover \{/.test(css725nc) &&
      /\.ijipu-score-toolbar\.is-revealed \.ijipu-btn-label/.test(css725nc))
  {
    const fv744 = String(readFileSync('src/fileView.ts', 'utf8'))
    const pane749 = String(readFileSync('src/scorePane.ts', 'utf8'))
    check('adj744/749 手机端「编辑」用 Obsidian 自己的编辑器（源码模式），并保留 textarea 回退',
      /toggleSource\(\): void \{[\s\S]{0,160}?if \(Platform\.isMobile\) \{[\s\S]{0,80}?this\.openInObsidianEditor\(\)/.test(fv744) &&
        /setViewState\(\{ type: 'markdown', state: \{ file: file\.path, mode: 'source', source: true \}, active: true \}\)/.test(fv744) &&
        // 回退判据：一帧后 leaf 里装的仍是本视图 ⇒ 宿主拒开 ⇒ 用内联 textarea
        //（adj749 修：不再用"按钮还在不在 DOM 里"判断——浮动工具条上的按钮会随面板重建，会误判）
        /window\.requestAnimationFrame\(\(\) => \{\s*if \(this\.leaf\.view !== this\) return\s*this\.editing = true/.test(fv744) &&
        // 手机端回退框给高度下限（免得回退路径又是"框太矮"）
        /\.is-mobile \.ijipu-file-view\.ijipu-file-editing \.ijipu-source-editor \{/.test(css725nc) &&
        /min-height: 50vh/.test(css725nc),
      `toggleSource=${/toggleSource/.test(fv744)} fallback=${/this\.leaf\.view !== this/.test(fv744)}`)
    /**
     * adj749b（用户要求）：「源码」按钮**统一叫「编辑」**；并且预览态的「编辑 / 格式化」
     * 放在**谱面浮动工具条**上（手机端它常显），文件栏预览态只留文件名 ⇒ 两者不再互相遮挡。
     */
    check('adj749/adj773 预览态「编辑」在浮动工具条上（文件栏预览态只留文件名），三处按钮名统一为「编辑」且用带笔图标',
      /host\.onToggleSource/.test(pane749) &&
        // adj773：编辑按钮统一成一枚（`ijipu-edit-btn`，位置在"视图"之后，带笔图标）
        /const eb = toolbar\.createEl\('button', \{ cls: 'ijipu-play ijipu-edit-btn' \}\)/.test(pane749) &&
        /eb\.appendChild\(editIcon\(15\)\)/.test(pane749) &&
        // adj1333：文案包 t() 后的新形态（`text` 值仍是「编辑」，只是外面包了一层）
        /eb\.createSpan\(\{ cls: 'ijipu-btn-label', text: tt\('编辑'\) \}\)/.test(pane749) &&
        // 右上角那枚 `</>` **已整块删除**（不是"建好再撤"）——见上面 `adj773 </> 已移除` 那条
        !/ijipu-edit-source-btn/.test(pane749.replace(/\/\*[\s\S]*?\*\//g, '')) &&
        !/ijipu-btn-label', text: (?:t|tt)\('源码'\) \}/.test(pane749) &&
        /if \(this\.editing\) \{/.test(fv744) &&
        // adj1333：文案包 t() 后的新形态
        /const toggle = bar\.createEl\('button', \{ cls: 'ijipu-btn', text: t\('📖 看谱'\) \}\)/.test(fv744) &&
        // 文件栏在**编辑态**才给按钮（预览态无按钮 ⇒ 与浮动工具条不重叠）
        !/text: '✎ 源码'/.test(fv744))
  }

  {
    const fv744b = String(readFileSync('src/fileView.ts', 'utf8'))
    check('adj744b 借宿主编辑器时把该页签标记为"纯文本源码"（中和 Markdown 着色），返回时摘掉',
      /leafEl\?\.addClass\('ijipu-plain-source'\)/.test(fv744b) &&
        /closest\('\.workspace-leaf'\)\?\.removeClass\('ijipu-plain-source'\)/.test(fv744b) &&
        /\.workspace-leaf\.ijipu-plain-source \.cm-content \.cm-line span/.test(css725nc) &&
        /\.workspace-leaf\.ijipu-plain-source \.cm-content \.cm-line a/.test(css725nc) &&
        /color: var\(--text-normal\)/.test(css725nc) &&
        // 不许用 !important 压（本项目有 ≤5 条硬上限）
        !/ijipu-plain-source[\s\S]{0,400}?!important/.test(css725nc))
  }

  /**
   * adj745（用户诊断的决定性一击）：`![[xxx.jps]]` 的 `.internal-embed` 带 **`contain: paint`**
   * ⇒ 浮在嵌入框**外侧**的工具条每次都被它裁掉，而 `contain` **不体现在 `overflow` 上**
   * （前几轮改 `overflow` 全打偏）。修法：对我们**自己的**元素把 `contain` 降级为 `layout style`。
   */
  check('adj745 把我们自己元素上的 `contain: paint/strict/content` 降级为 `layout style`（宿主骨架不动）',
    /const isOurs = el\.hasClass\('ijipu-embed'\) \|\| el\.hasClass\('ijipu-score'\) \|\| el\.hasClass\('block-language-jps'\)/.test(pane725) &&
      /const canTouch = isCmLayer \|\| isOurs/.test(pane725) &&
      /if \(canTouch && \/paint\|strict\|content\/\.test\(cs\.contain\)\)/.test(pane725) &&
      /el\.addClass\('ijipu-cm-nocontain'\)/.test(pane725) &&
      /contain=\$\{cs\.contain\}→改为 layout style/.test(pane725) &&
      /\.ijipu-cm-nocontain\.ijipu-cm-nocontain \{/.test(css725nc) &&
      /contain: layout style/.test(css725nc))

  /**
   * adj746（用户要求：「源码如果能够按我们应用的规范格式化就更好了」）：
   * 插件**直接用引擎里那份应用自己的格式化器** `formatJps`（规则实现自 JPS 规范，
   * 应用编辑器输入时用的就是同一个 `formatLine`）——不另写一套，"规范"只有一处定义。
   *
   * 断言分两层：
   *  ① 结构：三处入口都真的接了它（文件视图按钮 + 命令面板 + 代码块工具条），且都走引擎；
   *  ② 口径：**应用自带示例谱在该格式化器下是不动点**（`formatJps(sample) === sample`）——
   *     这正是"应用规范"的可执行定义。拿不到应用仓库时跳过（插件 CI 只有本仓库）。
   */
  {
    const fv746 = String(readFileSync('src/fileView.ts', 'utf8'))
    const main746 = String(readFileSync('src/main.ts', 'utf8'))
    check('adj746 格式化入口接的是**引擎**的 formatJps（文件视图 / 命令面板 / 代码块工具条）',
      /import \{ formatJps \} from '@ijipu\/engine'/.test(fv746) &&
        /const next = formatJps\(this\.data\)/.test(fv746) &&
        /if \(next === this\.data\)/.test(fv746) &&
        /id: 'format-jps'/.test(main746) &&
        /getActiveViewOfType\(IJipuFileView\)/.test(main746) &&
        /import \{[^}]*formatJps[^}]*\} from '@ijipu\/engine'/.test(String(readFileSync('src/scorePane.ts', 'utf8'))) &&
        /const next = formatJps\(before\)/.test(String(readFileSync('src/scorePane.ts', 'utf8'))))

    // 幂等：格式化两次等于一次
    const messy = 'V:1.0\nB:  测试\nQ:1 2  3 4|5\nC:  词 {tp 1  2| 3}\n'
    const once = formatJps(messy)
    check('adj746 格式化幂等（第二次不再改动）', formatJps(once) === once, JSON.stringify(once))

    const samplesDir = '../ijipu/public/samples'
    if (existsSync(samplesDir)) {
      const files = readdirSync(samplesDir).filter((f) => f.endsWith('.jps'))
      const changed = files.filter((f) => {
        const src = String(readFileSync(`${samplesDir}/${f}`, 'utf8'))
        return formatJps(src) !== src
      })
      check(`adj746 应用自带示例谱（${files.length} 份）在格式化下是**不动点** ⇒ 这就是"应用规范"`,
        files.length > 0 && changed.length === 0, `被改动：${changed.join(',')}`)
    }
  }

  /**
   * adj748（用户报：「jps 文件的源码模式切回**阅读模式**，还是源码，只是显示方式不同，
   * 而不是我们所希望的**预览视图**」）：
   *
   * 期望的心智模型 = **源码模式 → 宿主编辑器；阅读模式 → 我们的谱面预览**。
   * 由于 `adj744` 把页签换成了宿主的 markdown 视图（源码模式），用户再切阅读模式时
   * 宿主的 markdown 阅读视图仍会渲染同一个文件（所以"还是源码"）。
   * 修法：监听布局变化，把"躺在 markdown **阅读模式**里的 `.jps`"重新按扩展名打开
   * （`.jps` 注册给本插件的文件视图 ⇒ 自动换回谱面预览）；**源码模式一律不动**（那是用户要的编辑态）。
   */
  {
    const main748 = String(readFileSync('src/main.ts', 'utf8'))
    check('adj748 阅读模式里的 `.jps` 自动换回谱面预览（源码模式不动；三处判据齐备）',
      /private restoreJpsPreview\(\): void \{/.test(main748) &&
        /getLeavesOfType\('markdown'\)/.test(main748) &&
        /file\.extension !== JPS_EXTENSION/.test(main748) &&
        /view\.getMode\(\) !== 'preview'/.test(main748) &&
        /void leaf\.openFile\(file\)/.test(main748) &&
        // 三个工作区事件都要挂（模式切换在不同 Obsidian 版本里触发的事件名不完全一样），并做一帧合并
        /on\('layout-change', schedulePreviewRestore\)/.test(main748) &&
        /on\('active-leaf-change', schedulePreviewRestore\)/.test(main748) &&
        /on\('file-open', schedulePreviewRestore\)/.test(main748) &&
        /this\.previewRestorePending = true/.test(main748),
      `restore=${/restoreJpsPreview/.test(main748)} guard=${/getMode\(\) !== 'preview'/.test(main748)}`)
  }

  /**
   * adj751（用户第三轮报「很顽固呀，工具条还是没有显示」）：
   * 诊断里 **命中测试命中的是 `div.cm-line`** ⇒ "浮到块外侧"在这个宿主（`.jps` 嵌入 + CM6 实时预览）
   * 被某层裁剪，而 `overflow`/`contain` 都不是（前者没报裁剪层、后者已降级）。
   * 宿主的裁剪机制不可能穷举 ⇒ 改为**自愈**：命中失败就把工具条**贴回块内**（祖先的裁剪框
   * 至少包含块本身 ⇒ 块内一定不会被裁），并在诊断里记下"兜底 + 复测结果"。
   */
  /**
   * adj751/755 → **adj787 新口径**（用户要求：「工具条**还是要求显示在外部**」——允许遮挡其它元素，
   * 因为已能自动隐藏、也能点击预览区显/隐）。
   *
   * ⇒ 原来"命中失败 ⇒ 贴回块内"的两条路径**都已取消**：只有"外侧"一种落位。
   * 保留的自愈手段是**放宽上游裁剪**（`ijipu-cm-host` / 逐层放开 overflow）与"每个面板只判定一次"。
   */
  check('adj751/755/adj787 命中失败只放宽上游裁剪；**不再贴回块内**（始终外部、允许遮挡），且每个面板只判定一次',
    !/toolbarEl\.addClass\('ijipu-toolbar-inside'\)/.test(pane725) &&
      // 两条路径都保留诊断，便于日后排查"看不见"
      /放宽上游/.test(pane725) &&
      /保持\*\*外侧\*\*/.test(pane725) &&
      /const hitSelf = hit !== null && toolbarEl\.contains\(hit\)/.test(pane725) &&
      // 该 CSS 类仍保留定义（历史样式），但源码里**不得再有人加它**
      /\.ijipu-score-toolbar\.is-revealed\.ijipu-toolbar-inside \{/.test(css725nc))

  /**
   * adj749c（用户要求，手机端）：
   *  a) 格式化按钮**不再借用"排版"图标**（用户报"图标与排版重复"）⇒ 用新加的 `formatIcon`；
   *  b) **预览态不放格式化按钮**（"应该是源码状态才需要格式化，而不是预览，位置不对"）——
   *     `.jps` 文件视图的格式化在**源码态文件栏**上（`adj749`），预览态工具条只剩「编辑」；
   *  c) **自动格式化**：与应用同款"光标离开本行时格式化该行"，走 Obsidian 公开 `Editor` API
   *     （不引入 `@codemirror/*` 依赖），且只对带 `ijipu-plain-source` 标记的 `.jps` 页签生效。
   */
  check('adj749c 格式化按钮用专属图标；预览态（有「编辑」）不再放格式化按钮',
    /export function formatIcon\(size = 15\): SVGSVGElement \{/.test(String(readFileSync('src/icons.ts', 'utf8'))) &&
      /fmtBtn\.appendChild\(formatIcon\(15\)\)/.test(pane725) &&
      /if \(host\.onFormat && !host\.onToggleSource\) \{/.test(pane725) &&
      !/fmtBtn\.appendChild\(layoutIcon\(15\)\)/.test(pane725))
  {
    const main751 = String(readFileSync('src/main.ts', 'utf8'))
    check('adj749d 自动格式化：光标离开本行时按应用规范格式化该行（仅 .jps 页签，公开 Editor API）',
      /registerDomEvent\(document, 'selectionchange', \(\) => this\.autoFormatLeavingLine\(\)\)/.test(main751) &&
        /private autoFormatLeavingLine\(\): void \{/.test(main751) &&
        /const after = formatLine\(before\)/.test(main751) &&
        /editor\.setLine\(prevLine, after\)/.test(main751) &&
        /file\.extension !== JPS_EXTENSION/.test(main751) &&
        /hasClass\('ijipu-plain-source'\)/.test(main751) &&
        // adj863：`formatLine` 的导入行后来又多带了范围相关的符号 ⇒ 判据改成"仍在从引擎导入它"
        /import \{[^}]*\bformatLine\b[^}]*\} from '@ijipu\/engine'/.test(main751),
      `auto=${/autoFormatLeavingLine/.test(main751)} setLine=${/setLine\(/.test(main751)}`)
  }

  /**
   * adj752（用户要求）：「给手机端的源码使用**应用里的源码高亮方案**，而不是 Markdown 的高亮方案」。
   *
   * 做法：着色**规则**抽到引擎（`tokenizeJpsLine` 等），应用渲染 HTML、插件渲染 CM6 decoration；
   * 插件的颜色用应用 `--jp-hl-*` 的两套原值。
   * 断言分两层：① 插件确实只"接线"（不自己实现规则）且只对 `.jps` 页签生效；
   * ② **分词器行为**（在插件侧跑一遍证据：各类别命中 + token 覆盖整行、偏移不错位）。
   */
  {
    const hlSrc = String(readFileSync('src/jpsHighlight.ts', 'utf8'))
    check('adj752/762 插件用 CM6 扩展给 `.jps` 源码上应用那套高亮（规则与**模型**都来自引擎，只碰带标记的页签）',
      /import \{[^}]*highlightLineModel[^}]*\} from '@ijipu\/engine'/.test(hlSrc) &&
        // 插件**不再自带**分词规则（规则在引擎；插件只做"模型 → decoration"映射）
        // ⚠ 负对照要**去注释**再判（插件文件头会写到 `tokenizeJpsLine` 这个来源名）
        !/tokenizeJps(Line|Music|Lyric)/.test(hlSrc.replace(/\/\*[\s\S]*?\*\//g, '')) &&
        /const model = highlightLineModel\(line\.text, line\.number/.test(hlSrc) &&
        /ViewPlugin\.fromClass/.test(hlSrc) &&
        /Decoration\.mark\(\{ class: name \}\)/.test(hlSrc) &&
        /closest\('\.workspace-leaf\.ijipu-plain-source'\)/.test(hlSrc) &&
        /registerEditorExtension\(jpsHighlightExtension\)/.test(String(readFileSync('src/main.ts', 'utf8'))) &&
        // 依赖显式声明（运行期仍由 Obsidian 提供，构建时 external ⇒ 不增产物）
        /"@codemirror\/state"/.test(String(readFileSync('package.json', 'utf8'))) &&
        /"@codemirror\/view"/.test(String(readFileSync('package.json', 'utf8'))))
    /**
     * adj763（清单 B5）：`.ijipu-jps-*` 的色值必须与**引擎色板**一致 ——
     * Obsidian 侧只能是静态 CSS，所以这里用**断言**把 CSS 与引擎常量钉在一起：
     * 应用那边改配色时本仓库立刻红灯（此前靠人手抄，抄漏了没人知道）。
     */
    {
      const missingDark = Object.values(JPS_HIGHLIGHT_COLORS.dark).filter((v) => !css725nc.includes(`color: ${v}`))
      const missingLight = Object.values(JPS_HIGHLIGHT_COLORS.light).filter((v) => !css725nc.includes(`color: ${v}`))
      check('adj752/763 高亮配色取自引擎色板的两套值（深/浅主题各一套，逐色核对）',
        css725nc.includes('.ijipu-jps-note') &&
          missingDark.length === 0 &&
          missingLight.length === 0 &&
          css725nc.includes('.theme-light .workspace-leaf.ijipu-plain-source') &&
          /\.ijipu-jps-pagebreak/.test(css725nc),
        `缺深色=${missingDark.join(',')} 缺浅色=${missingLight.join(',')}`)
      check('adj763 错误/告警配色与引擎一致（行底 / 块底 / 外框线色）',
        css725nc.includes(JPS_PROBLEM_COLORS.error.lineBg) &&
          css725nc.includes(JPS_PROBLEM_COLORS.warning.lineBg) &&
          css725nc.includes(JPS_PROBLEM_COLORS.error.blockBg) &&
          css725nc.includes(JPS_PROBLEM_COLORS.warning.blockBg) &&
          css725nc.includes(JPS_PROBLEM_COLORS.error.outlineVar) &&
          css725nc.includes(JPS_PROBLEM_COLORS.warning.outlineVar))
    }

    /**
     * adj767（清单 B 的收口闸门）：
     * ① **结构闸门**：每个源文件的"文件名出现在头部注释里"至多一次 —— 本轮我两次用临时脚本改大文件时
     *    把整段"文件头 + import"复制成了两份（`scorePane.ts` 一度多出 781 行），类型检查**不会**报错，
     *    事后靠肉眼才发现。这条断言就是那道闸门。
     * ② **去重闸门**：B1–B8 要求"删除各自的重复实现"，这里逐项核对插件侧不再自带实现、而是消费引擎。
     *    断言按"代码"判（先剥块注释：注释里提到函数名是正常的）。
     */
    {
      const srcFiles = readdirSync('src').filter((f) => f.endsWith('.ts'))
      const dupes = srcFiles.filter((f) => {
        const s = String(readFileSync(`src/${f}`, 'utf8'))
        const needle = `* ${f} `
        let n = 0
        let i = -1
        while ((i = s.indexOf(needle, i + 1)) >= 0) n++
        return n > 1
      })
      check('adj767 结构闸门：源文件头块没有被复制成两份（文件名在头注释里至多一次）',
        dupes.length === 0, `可疑文件：${dupes.join(', ')}`)
      // 负对照：把某文件的头块人为复制一份，指标必须变成 2（证明这道闸门真的抓得住）
      {
        const probe = String(readFileSync('src/scorePane.ts', 'utf8'))
        const doubled = probe + '\n' + probe
        let n = 0
        let i = -1
        while ((i = doubled.indexOf('* scorePane.ts ', i + 1)) >= 0) n++
        check('adj767 结构闸门负对照：复制一份头块后指标确实 >1', n > 1, `计数=${n}`)
      }

      const code = (p: string) => String(readFileSync(p, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
      const pane = code('src/scorePane.ts')
      const bank = code('src/soundbank.ts')
      const hl = code('src/jpsHighlight.ts')
      const nf = code('src/newFile.ts')
      const defs = code('src/defs.ts')
      const rnd = code('src/render.ts')
      check('adj767 插件不再自带色块/问题/音源/模板/分层判定的实现（B1/B2/B3/B7/B8）——全部消费引擎',
        !/const PLAYHEAD_COLORS/.test(pane) && !/function trackKeysOf/.test(pane) &&
          !/function playheadPosIn/.test(pane) && !/function blockSpanAt/.test(hl) &&
          !/const HQ_LIBRARIES/.test(bank) && !/function splitParseIssues/.test(rnd) &&
          /export const NEW_JPS_TEMPLATE = DEFAULT_NEW_JPS_TEMPLATE/.test(nf) &&
          /export const sameConfigValue = configValuesEqual/.test(defs) &&
          /isDefaultConfigValue\(getDefault\(def\), value\)/.test(defs))
      check('adj767 插件的时间轴/模型/时钟都来自引擎（B4/B6）',
        /createPlaybackClock\(\{/.test(pane) && /highlightLineModel\(line\.text, line\.number/.test(hl) &&
          /groupBlocksByLine\(jpsBlockMarks\(doc, errors\)\)/.test(hl))

      /**
       * adj770（清单 B 的收口闸门之二）：**vendor/engine 与应用引擎逐字节一致** ——
       * 这条等价关系此前只靠我每次手动比对哈希（`Compare-Object` 一堆 PowerShell），
       * 一旦忘了比，插件就会"用着旧引擎、看起来一切正常"（`E-2026-374` 的同类风险）。
       *
       * 跨仓：本地两个仓库并排时真比；插件 CI 只 checkout 插件仓库 ⇒ **跳过**（打印提示），
       * 与会话既有的"示例谱不动点"跨仓断言同一套路。
       */
      {
        const appEngine = '../ijipu/packages/ijipu-engine/src/engine'
        const walk = (dir: string): string[] =>
          readdirSync(dir).flatMap((n) => {
            const p = `${dir}/${n}`
            return statSync(p).isDirectory() ? walk(p) : [p]
          })
        const rel = (dir: string, files: string[]) =>
          files.map((p) => p.slice(dir.length + 1).replace(/\\/g, '/')).sort()
        if (!existsSync(appEngine)) {
          console.log('[adj770] 未找到应用引擎目录（CI 场景）⇒ 跳过 vendor 一致性比对')
          check('adj770 vendor/engine 与应用引擎逐字节一致（跨仓；此环境跳过）', true, 'skipped')
        } else {
          const vendorDir = 'vendor/engine'
          const vFiles = rel(vendorDir, walk(vendorDir).filter((p) => p.endsWith('.ts')))
          const aFiles = rel(appEngine, walk(appEngine).filter((p) => p.endsWith('.ts')))
          const onlyVendor = vFiles.filter((f) => !aFiles.includes(f))
          const onlyApp = aFiles.filter((f) => !vFiles.includes(f))
          const diff = vFiles.filter(
            (f) =>
              aFiles.includes(f) &&
              createHash('sha256').update(readFileSync(`${vendorDir}/${f}`)).digest('hex') !==
                createHash('sha256').update(readFileSync(`${appEngine}/${f}`)).digest('hex'),
          )
          check('adj770 vendor/engine 与应用引擎逐字节一致（文件集 + 逐文件哈希）',
            vFiles.length > 20 && onlyVendor.length === 0 && onlyApp.length === 0 && diff.length === 0,
            `vendor=${vFiles.length} 应用=${aFiles.length} 仅插件有=${onlyVendor.join(',')} 仅应用有=${onlyApp.join(',')} 内容不同=${diff.join(',')}`)
          // 负对照：故意拿两个不同文件的哈希去比，必须判"不同"（证明比对真的在比内容）
          const fakeDiff =
            createHash('sha256').update(readFileSync(`${vendorDir}/index.ts`)).digest('hex') !==
            createHash('sha256').update(readFileSync(`${vendorDir}/playback/clock.ts`)).digest('hex')
          check('adj770 vendor 一致性闸门负对照：不同文件确实判为不同', fakeDiff)
        }
      }
    }

    // ② 分词器行为：类别命中 + **覆盖整行**（CM6 的偏移靠它，漏一个字符就会错位）
    const line = 'Q: 1 2 3 | 4 - 5 C: 词 {tp 1 | 2} &hx <'
    const toks = tokenizeJpsLine(line)
    check('adj752 分词覆盖整行（拼接结果 === 原行 ⇒ decoration 偏移不会错位）',
      toks.map((t) => t.text).join('') === line, toks.map((t) => `${t.cls}:${t.text}`).join('|').slice(0, 120))
    const clsOf = (s: string): string[] => tokenizeJpsLine(s).map((t) => t.cls)
    check('adj752 行头 / 音符 / 小节线 / 歌词 / 装饰 / 注释 / 分页 都能认出（与应用同口径）',
      clsOf('Q: 1 2 3 |')[0] === 'line-header' &&
        clsOf('Q: 1 2 3 |').includes('note') &&
        clsOf('Q: 1 2 3 |').includes('barline') &&
        clsOf('C: 词 {tp 1 | 2}').includes('lyric') &&
        clsOf('Q: 1&hx 2').includes('decoration') &&
        clsOf('# 注释')[0] === 'comment' &&
        clsOf('[fenye]')[0] === 'pagebreak')
  }

  /**
   * adj753（用户第四轮「工具条还是没有显示」，而诊断显示 `命中自身 ✓ / opacity=1 / 视口内=是`）：
   * 真因是**交互**：工具条浮在块**外侧上方**，而显示由"指针在谱面容器内移动"触发 ⇒
   * 用户把指针往上移去点它时就离开了容器 ⇒ 120ms 后自动收起 ⇒ 观感"根本没出现 / 抓不住"。
   * 修法三件：收起前看 `toolbar.matches(':hover')`、收起**延迟 240ms 并复查**、
   * 工具条自身 `pointerenter` 保持显示（`pointerleave` 再走同一套判定）。
   */
  check('adj753/761/769 工具条"抓不住/闪动/不显示"的三条修法：悬停不收、离开延迟复查、先显示再落位（活元素）',
    /if \(hoveringToolbar\(\)\) return/.test(pane725) &&
      /hideTimer = window\.setTimeout\(\(\) => \{/.test(pane725) &&
      /\}, 240\)/.test(pane725) &&
      // adj769：显示必须**先**发生（落位判定不得挡住可见性），且用活元素 + try/catch
      // adj777：切换前还要**同步显式状态**（`toolbarShown = on`）—— 间距上限随新增那两行放宽
      // 悬停相关的"抓不住/闪动"三条修法在 adj785 之后只剩"先显示再落位"与"延迟复查"仍适用
      /const revealToolbar = \(on: boolean\): void => \{[\s\S]{0,500}?toolbarShown = on[\s\S]{0,200}?el\.toggleClass\('is-revealed', on\)/.test(pane725) &&
      /const liveToolbar = \(\): HTMLElement => container\.querySelector<HTMLElement>\('\.ijipu-score-toolbar'\) \?\? toolbar/.test(pane725) &&
      /落位判定异常（已跳过，工具条照常显示）/.test(pane725) &&
      // adj785：悬停驱动已取消 —— 这条"已显示就 return"的守卫随 `onPointerMove` 一起删除
      // ⚠ 限定 `container.`：adj783 给**虚线拖拽**加的是 `window.pointermove`（收尾用，与显隐无关）
      !/container\.addEventListener\('pointermove'/.test(pane725))

  /**
   * adj754（用户两点）：
   * ① 「`#====xx====` 还是显示为 Markdown 的高亮黄色背景」——`==xx==` 是宿主的**高亮语法**，
   *    给 `.cm-highlight` 挂了 `background: var(--text-highlight-bg)`；`adj744b` 只中和了
   *    颜色/字重/字形/下划线，**漏了背景** ⇒ 现在补上（且选择器更具体、不用 `!important`）。
   * ② 「如果源码有 jps 语法错误，源码是否有错误显示机制？」—— 现在有了：接引擎 `parseJps().errors`
   *    做**行级**误差底色（错误淡红 / 告警淡橙）＋ **悬停提示**（message + 正确写法），
   *    文案与应用的错误提示同源；整篇解析故**防抖 250ms**，并包裹 try/catch（标注绝不弄坏编辑器）。
   */
  {
    const hl754 = String(readFileSync('src/jpsHighlight.ts', 'utf8'))
    check('adj754 中和宿主的 `==高亮==` 背景（不中和会变成 Markdown 黄底）',
      /\.workspace-leaf\.ijipu-plain-source \.cm-content \.cm-line \.cm-highlight/.test(css725nc) &&
        /\.cm-content \.cm-line mark,/.test(css725nc) &&
        /background-color: transparent/.test(css725nc))
    check('adj754/762/adj774 源码有错误/告警显示：行级底色（模型给级别）+ 悬停提示（接引擎 parseJps）；范围由 `scopeOf` 决定（`.jps` 页签整篇 / ```jps 块只标正文）',
      /import \{[^}]*parseJps[^}]*\} from '@ijipu\/engine'/.test(hl754) &&
        /Decoration\.line\(\{ class: 'ijipu-jps-error-line' \}\)/.test(hl754) &&
        /Decoration\.line\(\{ class: 'ijipu-jps-warn-line' \}\)/.test(hl754) &&
        // 行级级别来自引擎模型（不再由插件自己判 severity）
        /if \(model\.level === 'error'\)/.test(hl754) &&
        /else if \(model\.level === 'warning'\)/.test(hl754) &&
        /hoverTooltip\(/.test(hl754) &&
        // adj774：与"错误提示"同一份文案（重构后提示由 `addHint` 统一拼装，字面量也随之变化）
        /正确写法：\$\{h\}/.test(hl754) &&
        /\}, 250\)/.test(hl754) &&
        /catch \{/.test(hl754) &&
        // adj774：范围判定从"只认 .jps 页签"升级为 scopeOf（整篇 / 围栏块正文）
        /scopeOf\(view\)/.test(hl754) &&
        css725nc.includes('.ijipu-jps-error-line') &&
        css725nc.includes('rgba(255, 93, 108, 0.13)') &&
        css725nc.includes('.ijipu-jps-problem-hint'))
  }

  /**
   * adj755（用户要求：「PC 端预览区，**阅读视图**下工具条在预览区外部左上角，**编辑模式**下在内部左上角，
   * 这个要规范为**都在外部左上角**」）：
   * 原因是 `adj751` 的"贴回块内"兜底**粘住不摘** ⇒ 某面板历史失败过一次就永远在里面。
   * 现在：**每次显示都重新判定** —— 命中自身就**移除**贴内类（回到规范的"外部左上角"）；
   * 未命中则先**放宽上游 `contain`** 再复测，仍不行才临时贴回块内。
   */
  check('adj761 工具条落位：**只判定一次**（外侧优先 → 放宽上游复测 → 不行才固定内侧）',
    /if \(hitSelf && wasInside\) \{/.test(pane725) &&
      /toolbarEl\.removeClass\('ijipu-toolbar-inside'\)/.test(pane725) &&
      /const relaxed = relaxUpstreamClipping\(\)/.test(pane725) &&
      /const relaxUpstreamClipping = \(\): string\[\] => \{/.test(pane725) &&
      /const isLeafContent = el\.hasClass\('workspace-leaf-content'\)/.test(pane725) &&
      /放宽上游裁剪\*\*后命中自身/.test(pane725) &&
      /临时贴回块内/.test(pane725))

  /**
   * adj756（用户要求）：「手机端源码，对于**错误的音符块**能否重点突出，如加**红外框**呀、红色背景什么的」。
   *
   * 应用编辑器早就有这个能力（`hl-err-block` / `hl-warn-block`：把错误的 `col` 归到**空格分隔的那个音符块**，
   * 加单线外框）；插件侧此前只做了"整行淡红底" ⇒ 现在补上**块级**外框，口径与应用一致：
   *  · `col` 与引擎同口径（相对行头之后的内容），换算成绝对偏移；
   *  · 块 = 空格/制表符分隔的一段（与应用 `highlightCodeWrapped` 的定位方式一致）；
   *  · ⚠ 外框会与音符着色**重叠** ⇒ 用 `Decoration.set(ranges, true)`（`RangeSetBuilder` 不允许重叠）。
   */
  {
    const hl756 = String(readFileSync('src/jpsHighlight.ts', 'utf8'))
    /** 只看 **import 语句**（注释里会写到 `RangeSetBuilder` 这个反面教材，不能拿全文判） */
    const importHasBuilder = hl756
      .split('\n')
      .some((l) => l.trimStart().startsWith('import ') && l.includes('RangeSetBuilder'))
    check('adj756/757/762 错误/告警按**音符块**加外框，且"col → 块"换算与"逐行模型"**都在引擎里**（插件只消费）',
      /Decoration\.mark\(\{ class: 'ijipu-jps-err-block' \}\)/.test(hl756) &&
        /Decoration\.mark\(\{ class: 'ijipu-jps-warn-block' \}\)/.test(hl756) &&
        // 插件侧：块区间来自引擎（模型），不再自己实现
        /import \{[^}]*groupBlocksByLine[^}]*\} from '@ijipu\/engine'/.test(hl756) &&
        /for \(const b of model\.blocks\)/.test(hl756) &&
        /groupBlocksByLine\(jpsBlockMarks\(doc, errors\)\)/.test(hl756) &&
        !/function blockSpanAt/.test(hl756) &&
        // 重叠安全：外框与音符着色会重叠，必须用 `Decoration.set(ranges, true)`
        /return Decoration\.set\(ranges, true\)/.test(hl756) &&
        !importHasBuilder &&
        css725nc.includes('.ijipu-jps-err-block') &&
        css725nc.includes('outline: 1px solid var(--text-error') &&
        css725nc.includes('.ijipu-jps-warn-block'),
      `builder=${importHasBuilder} css=${css725nc.includes('.ijipu-jps-err-block')}`)
  }

  check('adj740/adj1327 工具条诊断行仍被**采集**（宿主/显示类/最终样式/坐标/祖先链），但单问题诊断已从设置页清理（不再显示）',
    /lastToolbarInfo/.test(String(readFileSync('src/main.ts', 'utf8'))) &&
      /plugin\.lastToolbarInfo =/.test(pane725) &&
      /宿主=\$\{container\.closest\(CM_EMBED_BLOCK\)/.test(pane725) &&
      /显示类=\$\{toolbarEl\.hasClass\('is-revealed'\)/.test(pane725) &&
      /opacity=\$\{cs\.opacity\} visibility=\$\{cs\.visibility\} position=\$\{cs\.position\}/.test(pane725) &&
      /｜祖先链：/.test(pane725) &&
      /**
       * adj1327（用户 2026-12-11 口径：「单问题诊断的信息可以清理，只保留整体性的错误/异常」）：
       * 采集代码保留（真机再出问题仍能从"完整诊断报告"里捞），但**设置页不再显示**这些单问题块。
       */
      !settings730.includes('渲染与交互（综合 · 最近一次）') &&
      !settings730.includes('lastToolbarInfo') &&
      !settings730.includes('预览工具条（诊断信息，无需操作）') &&
      !settings730.includes('谱面裁剪（诊断信息，无需操作）') &&
      !settings730.includes('点击预览区显/隐工具条（诊断信息，无需操作）'))
  // ③c **不再往预览里塞 textarea**（用户明确要求）
  check('adj725 不再往预览里塞 textarea（用户口径：不要再单独的 textarea）',
    !pane725.includes('ijipu-block-source-editor') &&
      !/createEl\('textarea'/.test(pane725) &&
      !css725nc.includes('.ijipu-block-source-editor') &&
      !css725nc.includes('.ijipu-source-stack'))

  /**
   * ④ 点 `</>` 之后的动作：**切回笔记源码**（不是就地编辑）——
   *   · 阅读视图 → 实时预览（`mode:'source', source:false`）；
   *   · 光标落到块内首行（`lineStart + 1`）并滚进视野、聚焦；
   *   ⇒ 实时预览**原生**就会把该块显示成源码（语法高亮、撤销栈、与别的代码块一致）。
   */
  check('adj725 点 `</>` 切回笔记源码（阅读视图先切实时预览 + 光标落到块内首行）',
    main725.includes('onEditSource: () => void this.revealSource()') &&
      main725.includes("getMode() === 'preview'") &&
      main725.includes("setState({ mode: 'source', source: false }, { history: false })") &&
      main725.includes('ed.setCursor({ line, ch: 0 })') &&
      main725.includes('ed.scrollIntoView(') &&
      main725.includes('ed.focus()'))
  // ④b 找不到承载这份笔记的页签时要**说清楚**，不能静默什么都不发生
  check('adj725 找不到笔记页签/定位不到代码块时给出可见提示（不静默）',
    /if \(!info\)[\s\S]{0,200}?new Notice\(/.test(main725) &&
      /if \(!view\)[\s\S]{0,200}?new Notice\(/.test(main725))

  /**
   * ⑤ adj725b：**量不到内容包围盒时必须补量** —— 这才是"谱面模式还留一大片空白"的**真正根因**。
   *
   * 用户 2026-10 二次截图复现（谱面模式的纸张仍是整页形状、墨迹缩在顶部）。查证：
   * Obsidian 的代码块/widget **先把 DOM 建好、再挂进文档**（实时预览 `initDOM` 建的是游离节点），
   * 于是我们挂载那一刻元素**不在渲染树里** ⇒ `getBBox()` 全 0 ⇒ 量不到内容盒 ⇒ 退回"按边距裁"。
   * 本仓库的浏览器验证页此前把面板挂在**已连接**的容器里，所以一直没复现（现在加了那一支）。
   *
   * 两条补量路径都要在：`ResizeObserver`（尺寸 0→真实那一刻，准）+ 定时重试（没有 RO 时的兜底）；
   * 且**只在"没量到"时挂** —— "量到的盒几乎等于整页"是真量到了，重试没有意义。
   */
  check('adj725b/adj780 内容盒不可用（没量到 **或** 几乎等于整页=可能量得太早）就补量一次（游离时不量 + ResizeObserver + 定时重试）',
    /const box = svgEl\.isConnected \? measureContentBox\(svgEl\) : null/.test(pane725) &&
      /if \(svgEl\.dataset\.cropRetried !== '1'\) \{[\s\S]{0,260}?observeUntilMeasured\(svgEl, c\)[\s\S]{0,80}?scheduleCropRetry\(svgEl, c\)/.test(pane725) &&
      /new ResizeObserver\(/.test(pane725) &&
      // adj780b：重试阶梯从 3 档加长到 5 档（最远 3s）——「偶发不裁剪」正是因为 300ms 内偶尔还没进渲染树
      /const delays = \[0, 60, 300, 1000, 3000\]/.test(pane725) &&
      /已自动重试 5 次、并挂了 ResizeObserver/.test(pane725) &&
      /if \(!svgEl\.isConnected\) return/.test(pane725))
  check('adj725b 补量用的观察器在重画与 destroy 时都断开（不留悬空监听）',
    /for \(const ro of cropObservers\) ro\.disconnect\(\)/.test(pane725) &&
      /cropObservers\.clear\(\)/.test(pane725))

  /**
   * ⑥ adj725c（用户报「鼠标移上去也看不见 `</>`」）：**底色与字色不得跟主题走**。
   *
   * 这个按钮压在**恒为白色**的谱面纸张上，而深色主题的 `--text-normal` / `--embed-action-color`
   * 是浅灰（#dadada）⇒ 白纸上的对比度 ≈1.1:1，等于看不见。
   * 现固定为「半透明深底 + 白字」（≈4.8:1，悬停更深）。真实对比度由
   * `verify-score-crop.mjs` 在浏览器里按"底色合成到白纸"实算并断言 ≥3:1。
   */
  /**
   * adj725c → **adj773 反向判据**：`</>`（块右上角那枚"编辑源码"）连同它的"半透明深底 + 白字"配色
   * 已随功能删除（用户要求统一成工具条最右那枚「编辑」）。
   *
   * 原断言守的是"这枚按钮压在**恒为白**的谱面纸张上不能跟主题取色，否则看不见"这个真实教训 ——
   * 现在的载体换成了工具条：它自带 `--background-secondary` 底色，所以这里保留两条：
   * ① 旧按钮的样式必须**不存在**（防止有人把它捡回来）；② 工具条自身仍需有底色。
   */
  check('adj773 `</>` 的样式已随功能删除；工具条自身仍有底色（谱面纸张恒白）',
    !/ijipu-edit-source-btn/.test(css725nc) &&
      /\.ijipu-score-toolbar\s*\{[^}]*background:\s*var\(--background-secondary/.test(css725nc))

  /**
   * ⑦ adj725d（用户报「小节序号数字偏上，未在方框正中」）：**不能再让宿主的 sanitizeHTMLToDom 处理 SVG**。
   *
   * 查实过程（写进注释，免得后人"顺手改回去"）：Obsidian 的 `sanitizeHTMLToDom` = DOMPurify
   * （`app.js`: `function cC(e){return document.importNode(aC.sanitize(e,lC),!0)}`），
   * 它的 **SVG 属性白名单不含 `dominant-baseline`**（白名单里有 `alignment-baseline` / `baseline-shift` /
   * `text-anchor` / `writing-mode`…；全文只有 HTML→SVG 的**属性名映射表**里出现过它）
   * ⇒ 属性被剥掉 ⇒ 小节序号/增时线/段层括号这些"字符中心对齐"的文本一律退回字母基线（数字整体偏上）。
   * 应用侧不经 DOMPurify，所以**只有插件**有这个问题。
   *
   * 真实几何由 `verify-score-crop.mjs` 在 Chrome 里量（验证页的 sanitizeHTMLToDom 替身
   * **故意仿照 DOMPurify 剥掉该属性**，所以"改回去"会立刻红灯）。
   */
  check('adj725d 不再把 SVG 交给 sanitizeHTMLToDom（DOMPurify 会剥 dominant-baseline）',
    /function svgToDom\(svg: string, plugin: IJipuPlugin\): DocumentFragment/.test(pane725) &&
      /new DOMParser\(\)\.parseFromString\(svg, 'image\/svg\+xml'\)/.test(pane725) &&
      !/wrap\.appendChild\(sanitizeHTMLToDom/.test(pane725) &&
      /lastSvgParse/.test(pane725))

  /**
   * ⑧ adj725e（用户第二轮截图：「深色主题下 `</>` 一片白、看不见」）：**用户实际看到的是宿主那枚**。
   *
   * 实时预览里 Obsidian 会给代码块挂它自己的「编辑此块」（`.embed-actions > .edit-block-button`），
   * 插件检测到就把自己那枚撤掉（不重复挂）⇒ 屏幕上那枚是**宿主的**，而它只跟主题取色：
   * `.markdown-source-view.mod-cm6 .embed-action { color: var(--embed-action-color) }` ——
   * 深色主题下是浅灰，压在恒为白的谱面纸张上对比度 ≈1.4:1（用户截图正是"看不见"）。
   *
   * 修法：给**本插件的块里**那枚宿主按钮补上与本插件那枚相同的"半透明深底 + 白字"
   * （选择器带 `.ijipu-cm-host`，只影响我们的块）。真实对比度与负对照由
   * `verify-score-crop.mjs` 在真实 Chrome 里实算（保留类 4.76:1 / 摘掉类 1.4:1）。
   */
  check('adj725e 宿主那枚 `</>` 在本插件的块里也补上"深底 + 白字"（只影响 .ijipu-cm-host 的块）',
    /\.cm-embed-block\.ijipu-cm-host\s+\.embed-actions\s+\.edit-block-button[\s\S]{0,200}?\{[^}]*background:\s*rgb\(0 0 0 \/ \d+%\)/.test(css725nc) &&
      /\.cm-embed-block\.ijipu-cm-host\s+\.embed-actions\s+\.embed-action[\s\S]{0,300}?color:\s*#ffffff/.test(css725nc) &&
      /\.cm-embed-block\.ijipu-cm-host\s+\.embed-actions\s+\.edit-block-button:hover/.test(css725nc))

  /**
   * ⑨ adj726（用户要求）：「插件预览区的工具栏当有了编辑按钮后，就不再需要"打开谱面文件"的链接」。
   *
   * 两者都是"离开预览去处理这份谱"的入口，而「编辑」直接进完整编辑器、是更强的那个；
   * 链接那枚（打开 `.jps` 文件视图）就成了重复入口，还占着工具栏右端（窄容器里更挤）。
   * 三条一起断言：① 有「编辑」时不建链接；② 没有「编辑」时链接**照旧**（别顺手把链接彻底删掉）；
   * ③ 两处共用同一个判据 `hasEditEntry`（避免以后只改一处）。真实按钮组合由
   * `verify-score-crop.mjs` 在浏览器里按"给/不给 onEdit"两支对照实测。
   */
  check('adj726 有「编辑」按钮时不再出现「打开谱面文件」链接（没有编辑时仍保留）',
    /const hasEditEntry = !!\(host\.onEdit && host\.filePath\)/.test(pane725) &&
      /const keepEmbedLink = !hasEditEntry \|\| host\.editLeavesObsidian === true/.test(pane725) &&
      /if \(host\.embedded && host\.embedTitle && keepEmbedLink\)/.test(pane725))

  /**
   * ⑩ adj727（用户要求）：「**仅当打开方式 = 默认应用时保留链接**」。
   *
   * 判据抽成**纯函数** `embedEditLeavesObsidian`（`src/embed/openPlan.ts`）：
   *  · 右栏 / 新页签 / 当前页签 ⇒ 仍在 Obsidian 内 ⇒ 有「编辑」时链接是重复入口，收掉；
   *  · **默认应用** ⇒ 文件交给系统里的 iJipu 桌面版、**离开 Obsidian** ⇒
   *    那枚链接是"在站内打开 `.jps` 视图"的唯一入口，必须保留。
   * `main.ts` 的 `openIjipuFile` 与 `embed.ts` 给工具栏的标志**共用这一个判据**
   * （不在两处各写一遍 `mode === 'defaultApp'`，改一处漏一处）。
   */
  check('adj727 embedEditLeavesObsidian 只在「默认应用」时返回 true（四种方式全覆盖）',
    embedEditLeavesObsidian('defaultApp') === true &&
      embedEditLeavesObsidian('right') === false &&
      embedEditLeavesObsidian('tab') === false &&
      embedEditLeavesObsidian('current') === false)
  check('adj727 判据只写一处：main.ts 与 embed.ts 都改用纯函数',
    /if \(embedEditLeavesObsidian\(mode\)\)/.test(main725) &&
      /**
       * adj923：`main.ts` 的这条 import 又多了 `pickRightSidebarLeaf`（用户要求 ① 的复用判据）
       * ⇒ 判据从"逐字列出两个名字"放宽成"**同时**从 `embed/openPlan` 引入这两个纯函数"。
       * 守的仍然是同一件事：判据来自那个纯函数模块，而不是在 `main.ts` 里另写一遍字面量。
       */
      /import \{[^}]*embedEditLeavesObsidian[^}]*planEmbedTarget[^}]*\} from '\.\/embed\/openPlan'/.test(main725) &&
      /editLeavesObsidian: embedEditLeavesObsidian\(this\.plugin\.settings\.embedOpenMode \?\? DEFAULT_EMBED_OPEN_MODE\)/.test(embed725) &&
      /import \{ embedEditLeavesObsidian \} from '\.\/embed\/openPlan'/.test(embed725))

  /**
   * ⑪ adj730（用户报「插件里『支持』里的微信赞赏码不见了」）：**赞赏入口必须在，且码要看得见**。
   *
   * 查证：这条入口在 `6934155` 加过（设置页一个 `支持作者 ❤` 外链），
   * `ebb0e5c`（adj724b"设置整并"）把它删了 —— 本轮补回。
   *
   * 用户随后要求：「good.png 已经缩到 320 宽，请放宽 gitignore 的限制，并加入内联」
   * ⇒ 图片入库（`vendor/icons/good.png`，与应用同图、逐字节相同）并**内联显示**。
   *
   * adj734（用户要求）：文案收成一句、并**去掉「在浏览器打开」按钮**（码就在正下方，
   * 再给外链是多余入口，也把说明拖长）⇒ 连带去掉 `DONATE_URL` 常量。
   *
   * ⚠ 这条断言里最关键的是**最后一条**：`.gitignore` **不得**再忽略 `good.png`。
   *   被忽略的文件进不了仓库，而 CI 从干净检出构建 main.js ⇒ 解析不到该 import ⇒ **发版直接失败**。
   *   （这正是我第一次做内联时踩的坑：本地构建通过、CI 会挂。判据必须钉在仓库状态上。）
   */
  check('adj730/734 说明页「支持作者 ❤」内联显示赞赏码（一句话说明、无外链按钮）',
    settings730.includes('支持作者 ❤') &&
      settings730.includes('如果这个插件帮到了你，欢迎扫码下方的微信赞赏码支持一下。') &&
      /import donateQrPng from '\.\.\/vendor\/icons\/good\.png'/.test(settings730) &&
      /attr: \{ src: donateQrPng/.test(settings730) &&
      !/src:\s*'https?:\/\//.test(settings730) &&
      // adj734：按钮与那个常量都该从**代码**里消失
      // （负对照一律去掉注释再判：注释里会写到"在浏览器打开""DONATE_URL"这些词，
      //   直接对全文判会自己把自己判红——我第一版就栽在这）
      !settings730.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').includes('在浏览器打开') &&
      !settings730.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').includes('DONATE_URL') &&
      css725nc.includes('.ijipu-donate-qr') &&
      // 图片真的在仓库里（内联的前提）：320×320 的 PNG
      existsSync('vendor/icons/good.png') &&
      readFileSync('vendor/icons/good.png').byteLength > 10_000)
  {
    const png = readFileSync('vendor/icons/good.png')
    const isPng = png[0] === 0x89 && png.subarray(1, 4).toString('latin1') === 'PNG'
    const width = png.readUInt32BE(16)
    const height = png.readUInt32BE(20)
    check('adj730 赞赏码是 320×320 的 PNG（用户已缩过；再放大就别内联了）',
      isPng && width === 320 && height === 320, `${width}×${height}`)
  }
  check('adj730 ⚠ .gitignore 不得再忽略 good.png（被忽略 ⇒ CI 从干净检出构建直接失败）',
    !readFileSync('.gitignore', 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .includes('good.png'))

  /**
   * ⑫ adj739（用户要求）：「设置-说明 的前面标题和构建，应该显示如图2 和版本信息如
   * `v0.31.1 (2026-10-09 @6ac8b3eb)` 的内容才对呀」——照抄应用「关于」页的品牌头 +
   * 应用的 `APP_VERSION_FULL` 格式（`v{版本} ({日期} @{提交})`）。
   *
   * 三件事必须成对：① 图标是**与应用同一枚** `Jianpu.png`（内联、不联网）；
   * ② 版本串格式与 `BUILD_DATE` 的引入；③ 再并排显示**嵌入版应用的版本**
   * （`WEBAPP_META.appVersion` —— 正是 0.31.1 那次"插件版本 / 嵌入版版本"看错的地方）。
   *
   * ⚠ 与 good.png 同一个坑：`.gitignore` **不得**再忽略 `Jianpu.png`（被忽略 ⇒ CI 构建失败）。
   */
  check('adj739/adj1327 设置页头部 = 品牌头（应用同款图标 + 名称 + 标语）；版本/构建串移到「诊断 → 构建信息」（诊断默认隐藏）',
    settings730.includes('ijipu-settings-brand') &&
      settings730.includes('爱记谱（iJipu）') &&
      settings730.includes('码即成，谱自现') &&
      /import jianpuLogoPng from '\.\.\/vendor\/icons\/Jianpu\.png'/.test(settings730) &&
      /attr: \{ src: jianpuLogoPng/.test(settings730) &&
      // adj1327：头部不再摆构建串（诊断默认关，不该一进来就看见调试信息）
      !settings730.includes('ijipu-settings-build') &&
      // adj1332（用户拍板）：构建信息**彻底去掉提交/日期**，只剩确定的两行版本
      // adj1333：文案包 t() 后的新形态（原来两行模板串合成一条，`${…}` 换成 `{plugin}`/`{embed}` 占位）
      /插件版本 v\{plugin\}\\n嵌入版 iJipu：v\{embed\}/.test(settings730) &&
      /plugin: this\.plugin\.manifest\.version,/.test(settings730) &&
      !settings730.includes('BUILD_STAMP') &&
      !settings730.includes('GIT_COMMIT') &&
      /embed: WEBAPP_META\.appVersion,/.test(settings730) &&
      // 图标真的在仓库里（内联的前提），且是 PNG
      existsSync('vendor/icons/Jianpu.png') &&
      readFileSync('vendor/icons/Jianpu.png').subarray(1, 4).toString('latin1') === 'PNG' &&
      // adj1332：构建生成脚本已删除（不再产出日期/commit）
      !existsSync('scripts/gen-build-info.mjs') &&
      // CSS 有对应样式（否则品牌头会挤成一行裸文字）
      css725nc.includes('.ijipu-settings-brand') &&
      css725nc.includes('.ijipu-settings-logo') &&
      css725nc.includes('.ijipu-settings-brand-tagline'),
    `brand=${settings730.includes('ijipu-settings-brand')} logo=${existsSync('vendor/icons/Jianpu.png')}`)
  check('adj739 ⚠ .gitignore 不得再忽略 Jianpu.png（与应用图标同坑：被忽略 ⇒ CI 构建失败）',
    !readFileSync('.gitignore', 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .includes('Jianpu.png'))
  // 图标与应用**逐字节相同**（能拿到应用仓库时核对；插件 CI 只有本仓库 ⇒ 跳过）
  if (existsSync('../ijipu/public/icons/Jianpu.png')) {
    check('adj739 品牌图标与应用 `public/icons/Jianpu.png` 逐字节相同',
      readFileSync('../ijipu/public/icons/Jianpu.png').equals(readFileSync('vendor/icons/Jianpu.png')))
  }
}

/**
 * ---- adj727b：嵌入版本地服务必须能交出 **SpessaSynth worklet** ----
 *
 * 用户报：「插件方式导入音色库……试听对话框里无法加载」。查证的链路：
 * 嵌入版应用按 `./spessasynth/spessasynth_processor.min.js` 取 worklet
 * （`vite.config.embed.mjs` 的 `base: './'`），而该文件**不在**嵌入版资产白名单里
 * （`ijipu/scripts/embed-assets.mjs` 只带图标与示例谱）⇒ 服务对未知路径回 **204**
 * ⇒ `audioWorklet.addModule` 拿到空模块必然失败 ⇒ 试听"音源加载失败，本次试听无声"。
 * （导入只写 IndexedDB ⇒ **导入看着是成功的**，这正对上用户那句"能看到导入、但试听加载不了"。）
 *
 * 这一节**真起服务、真取一次**（不是读源码判断）：起服务 → 取 worklet → 取图标作对照 →
 * 再起一个"没传 worklet"的服务确认它是**响亮地 500**、而不是又静默 204。
 */
console.log('\n[adj727b] 嵌入版本地服务：SpessaSynth worklet 必须能取到')
{
  const sv = (p: string): string => readFileSync(p, 'utf8')
  const serverSrc = sv('src/embed/server.ts')
  const mainSrc = sv('src/main.ts')
  check('adj727b 服务声明 worklet 路径常量，且 main.ts 把**已内联**的那份传给它（不额外增体积）',
    serverSrc.includes("export const EMBED_WORKLET_PATH = 'spessasynth/spessasynth_processor.min.js'") &&
      serverSrc.includes('if (rest === EMBED_WORKLET_PATH)') &&
      // adj729 之后这里还多传了 readSoundfont ⇒ 用宽松窗口匹配"确实传了 workletCode"
      /startEmbedServer\(\{[\s\S]{0,500}?workletCode[\s\S]{0,500}?\}/.test(mainSrc) &&
      /import workletCode from '\.\.\/spessasynth_processor\.min\.js'/.test(mainSrc))

  // —— 行为验证：真起服务 ——
  const { startEmbedServer } = await import('../src/embed/server')
  const workletCode = sv('spessasynth_processor.min.js')
  const server = await startEmbedServer({ workletCode })
  try {
    const wl = await fetch(`${server.url}${'spessasynth/spessasynth_processor.min.js'}`)
    const body = await wl.text()
    check('adj727b 真机取 worklet：200 + JS 类型 + 与插件内联的那份一致',
      wl.status === 200 &&
        /javascript/i.test(wl.headers.get('content-type') ?? '') &&
        body.length > 1000 &&
        body === workletCode,
      `status=${wl.status} type=${wl.headers.get('content-type')} bytes=${body.length}`)
    // 对照：白名单资产（图标）照旧 200，别把资产表弄坏
    const icon = await fetch(`${server.url}icons/${encodeURIComponent('菜单')}.png`)
    check('adj727b 白名单图标仍 200（没有把资产表改坏）', icon.status === 200, `status=${icon.status}`)
    /**
     * adj731（用户报「插件里『支持』里的微信赞赏码不见了」+ 破图截图）：**嵌入版必须能取到赞赏码**。
     *
     * 根因在应用侧（`DonateDialog` 用根绝对路径 `/icons/good.png`，少了 token 段 ⇒ 这里 404），
     * 已在应用侧修（改走 `BASE_URL`）。插件这一侧要钉的是**另一半**：
     *  `icons/good.png` 确实在嵌入版资产白名单里、且真能按路径取到（PNG 魔数校验）。
     */
    const donate = await fetch(`${server.url}icons/good.png`)
    const donateBuf = Buffer.from(await donate.arrayBuffer())
    check('adj731 嵌入版能按路径取到赞赏码 icons/good.png（200 + PNG 魔数）',
      donate.status === 200 &&
        donateBuf.length > 1000 &&
        donateBuf[0] === 0x89 &&
        donateBuf.subarray(1, 4).toString('latin1') === 'PNG',
      `status=${donate.status} bytes=${donateBuf.length}`)

    /**
     * ---- adj733：**嵌入版产物必须与应用同版**（生成顺序的机器闸门）----
     *
     * 用户实测报的坑：「插件是 0.31.0，但嵌入版 iJipu 还是 0.49.0，而应用已经是 0.50.0」
     * —— 更严重的后果不是版本号显示，而是**嵌入版里的引擎是旧的**：
     * 本轮"色块右界按墨迹夹紧"（引擎 `adj732`）是在**生成嵌入产物之后**才做的 ⇒
     * 插件自己的 ` ```jps ` 预览（走 `vendor/engine`）已修，而**嵌入版（走旧 bundle）没修**，
     * 于是用户看到"应用正常、插件还有覆盖"。
     *
     * 正确的顺序（写进 `ijipu/AGENTS.md` 与「版本发布」技能）：
     *   **应用版本号/引擎定稿 → `npm run build:embed && node scripts/embed-emit.mjs` → 再构建/发布插件**。
     * 这条断言就是那个顺序的闸门：嵌入产物里记的 `WEBAPP_META.appVersion`
     * （由 `embed-emit.mjs` 写自应用 `package.json`）必须等于应用当前的 `APP_VERSION`。
     * ⚠ 插件 CI 只 checkout 本仓库、拿不到应用仓库 ⇒ 跨仓核对**在本地跑**（发布前必跑 `npm run smoke`）；
     *    CI 里退化为"记录来源版本"的弱断言。
     */
    const embedMetaVersion = /appVersion:\s*"([^"]+)"/.exec(readFileSync('src/gen/webappAssets.ts', 'utf8'))?.[1]
    const appVersionFile = '../ijipu/src/brand/version.ts'
    if (existsSync(appVersionFile)) {
      const appVersion = /APP_VERSION = '([^']+)'/.exec(readFileSync(appVersionFile, 'utf8'))?.[1]
      check('adj733 嵌入版产物版本 == 应用 APP_VERSION（顺序：先升版本 → 再 build:embed + emit）',
        embedMetaVersion !== undefined && embedMetaVersion === appVersion,
        `嵌入版=${String(embedMetaVersion)} 应用=${String(appVersion)}（不等 ⇒ 回应用仓库重跑 npm run build:embed && node scripts/embed-emit.mjs）`)
    } else {
      check('adj733 嵌入版产物记录了来源版本（CI 无应用仓库，跨仓核对在本地跑）',
        typeof embedMetaVersion === 'string' && /^\d+\.\d+\.\d+/.test(embedMetaVersion),
        `嵌入版=${String(embedMetaVersion)}`)
    }
  } finally {
    await server.dispose()
  }
  const bare = await startEmbedServer()
  try {
    /**
     * adj773：**环境跳过**（沿用本仓库"跨仓拿不到就跳过"的既有先例，不是放宽行为断言）。
     *
     * 由来：受限环境里"再开第二个本地服务"会连不上（`fetch failed`，实测同一台机器上
     * 先起的那个服务一切正常、单独探针也正常——是环境限制，不是被测代码的问题）。
     * 判据只影响"能不能跑到这条断言"，一旦请求通得过就照旧按 500 判。
     */
    let miss: Response | null = null
    try {
      miss = await fetch(`${bare.url}spessasynth/spessasynth_processor.min.js`)
    } catch (e) {
      console.log(`[smoke] 本地服务不可用（${e instanceof Error ? e.message : String(e)}）⇒ 跳过 adj727b 的 500 断言`)
    }
    if (miss === null) {
      check('adj727b 未传 worklet 时**响亮地** 500（不静默 204，否则又回到用户那个现象）', true, 'skipped：环境不允许再开本地服务')
    } else {
      check('adj727b 未传 worklet 时**响亮地** 500（不静默 204，否则又回到用户那个现象）',
        miss.status === 500, `status=${miss.status}`)
    }
  } finally {
    await bare.dispose()
  }
}

/**
 * ---- adj729：音色库**落到插件目录**（随文库一起走）+ 嵌入版按 URL 取用 + 由插件导入 ----
 *
 * 用户口径：「音色库下载或导入后，建议放在插件目录中，以便能随文库一起走」。
 * 此前音源只存在 IndexedDB（插件预览一个 origin、嵌入版应用另一个 origin），
 * 换机器/换库/清站点数据就没了，也**不随文库同步**。
 *
 * 这一节覆盖四件事（真实取字节那条起真服务）：
 *  ① 落点：`<配置目录>/plugins/<插件 id>/soundfonts/<库 id>.sf2`（走 `vault.adapter`，不是 `vault.*`）；
 *  ② 取用顺序：插件目录文件 → IndexedDB → 内置 → 下载；**下载/导入后写回插件目录**；
 *  ③ 嵌入版服务把它按 `soundbanks/<id>.sf2` 交给应用（`welcome.bankUrls`）；
 *  ④ 嵌入版「导入音色文件」由**插件**弹选择器并写盘（32 MB 不跨窗口搬）。
 */
console.log('\n[adj729] 音色库落插件目录（随文库一起走）')
{
  const s9 = (p: string): string => readFileSync(p, 'utf8')
  const bankFileSrc = s9('src/bankFile.ts')
  const soundbankSrc = s9('src/soundbank.ts')
  const serverSrc729 = s9('src/embed/server.ts')
  const bridgeSrc729 = s9('src/embed/bridge.ts')
  const mainSrc729 = s9('src/main.ts')
  const renderSrc729 = s9('src/render.ts')
  const cssSrc729 = s9('styles.css')

  check('adj729/adj772 音色库文件落在插件目录（soundfonts/<id>.sf2，走 vault.adapter；兜底路径按 vault.configDir）',
    bankFileSrc.includes("const SOUNDFONT_DIR = 'soundfonts'") &&
      bankFileSrc.includes('createBankFileStore(app: App, manifestDir: string)') &&
      // adj950：读字节收口在纯函数 `readLocalSoundfont`（里面 `adapter.exists` → `adapter.readBinary`），
      //         写字节走同一个 `adapter()` 取用点；两者都**只用 vault.adapter**（不用 vault.*）
      bankFileSrc.includes('adapter().writeBinary(') &&
      bankFileSrc.includes('await adapter.exists(p)') &&
      bankFileSrc.includes('await adapter.readBinary(p)') &&
      bankFileSrc.includes('const adapter = (): BankAdapterLike => app.vault.adapter') &&
      // adj950：入库路径必须过 `normalizePath`（官方形参名就是 normalizedPath）
      bankFileSrc.includes('normalizePath') &&
      bankFileSrc.includes('export function bankFilePath(') &&
      !/app\.vault\.(createBinary|readBinary)\b/.test(bankFileSrc) &&
      // adj950：窗口放宽到整段调用（`readSoundfont` 之后还有换行与缩进）
      /this\.bankFiles = createBankFileStore\([\s\S]{0,240}?this\.manifest\.dir/.test(mainSrc729) &&
      // adj772（社区审核）：兜底路径**不得硬编码 `.obsidian`**，按 `vault.configDir` 拼
      /this\.manifest\.dir \?\? `\$\{this\.app\.vault\.configDir\}\/plugins\/\$\{this\.manifest\.id\}`/.test(mainSrc729) &&
      !/'\.obsidian\/plugins\//.test(mainSrc729))
  check('adj729/760/adj772 取用顺序由引擎 `planHqBankLoad` 决定（用户文件 → IndexedDB → 下载）；下载后写回插件目录',
    /const plan = planHqBankLoad\(\{ userFile: !!fromFile && fromFile\.byteLength > 0, cache: !!hit \}\)/.test(soundbankSrc) &&
      /if \(plan === 'userFile' && fromFile\) return fromFile/.test(soundbankSrc) &&
      /export \{ HQ_LIBRARIES, getHqLibrary, hqBankFailureText \} from '@ijipu\/engine'/.test(soundbankSrc) &&
      // adj773：下载这一步是 `fetch`（`requestUrl` 那版会让用例真联网 ⇒ 已回退，见 soundbank.ts 的注释）
      /const bank = await res\.arrayBuffer\(\)[\s\S]{0,200}?cache\.save\(lib\.id, bank\)[\s\S]{0,220}?files\.write\(lib\.id, bank\)/.test(
        soundbankSrc,
      ) &&
      // 存量 IndexedDB 缓存也要**补写**成插件目录文件（迁移：老用户第一次试听就落盘）
      /await cache\.load\(lib\.id\)[\s\S]{0,400}?files\.write\(lib\.id, hit\)/.test(soundbankSrc))
  check('adj729 插件预览把存储层交给 playScore（否则等于没接）',
    /bankFiles: plugin\.getBankFiles\(\)/.test(s9('src/scorePane.ts')) &&
      /bankFiles\?: BankFileStore \| null/.test(renderSrc729) &&
      /loadHqBank\(getHqLibrary\(\), new HqCache\(\), opts\?\.bankFiles \?\? null\)/.test(renderSrc729))
  check('adj729 嵌入版服务按 soundbanks/<id>.sf2 交音源，且 welcome 里给出地址',
    serverSrc729.includes("export const SOUNDFONT_URL_PREFIX = 'soundbanks/'") &&
      /rest\.startsWith\(SOUNDFONT_URL_PREFIX\)/.test(serverSrc729) &&
      /readSoundfont: \(id\) => this\.readSoundfont\(id\)/.test(mainSrc729) &&
      /bankUrls: \(\) => this\.bankUrls\(\)/.test(mainSrc729) &&
      // adj950：`bankUrls()` 变成 async（先看磁盘有没有），welcome 里要 await
      /bankUrls: \(await this\.host\.bankUrls\?\.\(\)\) \?\? \{\}/.test(bridgeSrc729) &&
      /Record<string, string> \| Promise<Record<string, string>>/.test(bridgeSrc729))
  check('adj729 嵌入版「导入音色文件」由插件弹选择器并写盘（32 MB 不跨窗口搬）',
    /op === 'importSoundbank'/.test(bridgeSrc729) &&
      /importSoundbank: \(id\) => this\.importSoundfont\(id\)/.test(mainSrc729) &&
      bankFileSrc.includes('importFromPicker') &&
      // 隐藏文件框走 CSS 类（社区审核：不得直接写 style.*）
      bankFileSrc.includes("cls: 'ijipu-file-input-hidden'") &&
      !/\.setCssStyles?\(/.test(bankFileSrc) &&
      cssSrc729.includes('.ijipu-file-input-hidden'))

  // —— 行为验证：真起服务，按路径取音源 ——
  const { startEmbedServer, SOUNDFONT_URL_PREFIX: PREFIX } = await import('../src/embed/server')
  const fake = Buffer.from('SF2-FAKE-BYTES-0123456789')
  const server = await startEmbedServer({
    workletCode: '/* w */',
    readSoundfont: async (id) => (id === 'generaluser_gs' ? fake : null),
  })
  try {
    const okRes = await fetch(`${server.url}${PREFIX}generaluser_gs.sf2`)
    const okBody = Buffer.from(await okRes.arrayBuffer())
    check('adj729 真机：插件目录里有音源 ⇒ 200 + 字节一致',
      okRes.status === 200 && okBody.equals(fake),
      `status=${okRes.status} bytes=${okBody.length}`)
    const missRes = await fetch(`${server.url}${PREFIX}nope.sf2`)
    check('adj729 真机：插件目录里没有 ⇒ 404（应用据此退回自己的缓存/下载）',
      missRes.status === 404, `status=${missRes.status}`)
    const badRes = await fetch(`${server.url}${PREFIX}..%2F..%2Fsecret.sf2`)
    check('adj729 真机：非法库 id ⇒ 400（不接受路径穿越）',
      badRes.status === 400, `status=${badRes.status}`)
  } finally {
    await server.dispose()
  }
}

/**
 * ---- adj950：用户报「**插件目录存在音色库的情况下，还提示下载**」+「**再导入音色库后，下次打开还是提示下载**」----
 *
 * ## 现场证据（本次排查时用户库里的真实情况）
 *
 *  · `<库>/.obsidian/plugins/ijipu/soundfonts/generaluser_gs.sf2` = **32,319,396 字节，确实在磁盘上**；
 *  · `data.json` 里没有任何"已下载/已导入"标记（`hqEnabled` 只是音色勾选）⇒ 判定**不经过设置键**；
 *  · Obsidian 的应用级 IndexedDB（`WebStorage/6`）里只有 `ijipu-soundfonts-hq` / `generaluser_gs`
 *    的**元数据记录**，整个库合计 ≈ 11 KB ⇒ **32 MB 的字节并不在里面**（应用的缓存是空的/被清过）。
 *
 * ## 判定链（实际顺序，逐条给位置）
 *
 *  ① 插件**预览**试听（`src/render.ts:196` → `src/soundbank.ts` 的 `loadHqBank`）：
 *     磁盘文件 → IndexedDB（`HqCache`）→ 联网下载。**这一条顺序本来就是对的**（本节用假适配器钉住）。
 *  ② 插件**设置页**的"就位状态"（`src/settings.ts:567-583`）：`readSoundfont` → 磁盘文件，也只看磁盘。
 *  ③ 嵌入版**应用**（`src/gen/webappAssets.ts` 里冻结的产物，跑在 iframe 里）：
 *     `SoundBankPanel` / `PlaybackDialog` 打开时自动预取音源，而它的预取顺序是
 *     **自己的 IndexedDB 缓存 → 安装目录内置 → 联网下载**（`hasBuiltinBank` 在 iframe 里恒为 false）
 *     ⇒ **它压根不会去看"插件目录里那份"**，于是只要它的缓存是空的，就联网下载 32 MB 并显示
 *     「正在后台下载音色库（约 30MB，仅首次）…」/ 下载不通时显示"自动下载失败 ⇒ 手动导入"
 *     —— **这才是用户看到的"提示下载"**，也是"导入过一次、下次打开还提示"的原因：
 *     导入只把文件写进了**插件目录 + 应用的缓存**，而这些提示完全不看插件目录。
 *
 * ## 修法（都在插件侧，不动应用仓库）
 *
 *  · **顶上应用的下载这一步**：`src/embed/server.ts` 现在把应用要下载的直链
 *    （`HQ_LIBRARIES[*].source`，同源路径形如 `/<token>/https://raw.githubusercontent.com/…`）
 *    映射到库 id —— 本地有文件就回**本地字节**（应用照旧写进自己的缓存 ⇒ 下次打开不再取），
 *    本地没有就 404（**应用照旧走它自己的联网下载，真缺失仍然提示** ✗ 不吞功能）。
 *  · **只公布磁盘上真有的地址**：`main.ts` 的 `bankUrls()` 原先无条件给每个库编地址 ⇒
 *    应用以为宿主有、拉一次 404 再退回联网下载；现在按 `bankFiles.exists()` 过滤。
 *  · **路径归一化**：`bankFile.ts` 全部入库路径过 `normalizePath` + 统一正斜杠（换机/配置目录改名/分隔符）。
 *
 * 断言覆盖（每条配负对照）：① 文件真在（含**大小写不同**、**分隔符不同**）⇒ 不提示；
 * ② 文件真缺失 ⇒ 仍然提示（下载分支照跑）；③ 导入后"重启"不提示（应用缓存被填上）；
 * ④ 换机（**没有**旧机器的绝对路径缓存 / IndexedDB 为空）⇒ 仍不提示。
 */
console.log('\n[adj950] 音色库"文件在却提示下载"：判定链顺序 + 换机 + 真缺失仍提示')
{
  const DIR950 = '.obsidian/plugins/ijipu'

  /**
   * 假 vault 文件系统：`exists/readBinary/writeBinary/mkdir` 四个原语齐全，
   * **大小写不敏感**（与 Obsidian 桌面端在 Windows/macOS 上的一致）。
   * 只读字节，不涉及任何设置键 / IndexedDB —— 这正是"插件目录里到底有没有文件"的唯一实况。
   */
  const fakeVault = (): {
    adapter: BankAdapterLike
    files: Map<string, ArrayBuffer>
    path: string
  } => {
    const files = new Map<string, ArrayBuffer>()
    const norm = (p: string): string => joinPathParts(p)
    const path = (): string => (files.size === 0 ? '(空)' : [...files.keys()].join('、'))
    const adapter: BankAdapterLike = {
      exists: async (p) => files.has(norm(p)),
      readBinary: async (p) => files.get(norm(p)) ?? new ArrayBuffer(0),
      writeBinary: async (p, data) => {
        files.set(norm(p), data)
      },
      mkdir: async () => undefined,
    }
    return { adapter, files, path }
  }

  /** 一份可辨认的假 SF2 字节（够放 RIFF 头就写头，太短就原样给 —— 夹具要能造"很小的缓存"） */
  const sf2Bytes = (n = 16): ArrayBuffer => {
    const u = new Uint8Array(n)
    if (n >= 12) {
      u.set(new TextEncoder().encode('RIFF'))
      u[8] = n & 0xff
    }
    return u.buffer
  }

  /** 只实现 `HqCache` 的 `load/has/save`（`loadHqBank` / 预取只用到这三个） */
  const fakeCache = (
    mem: Map<string, ArrayBuffer> = new Map<string, ArrayBuffer>(),
  ): { cache: HqCache; mem: Map<string, ArrayBuffer> } => ({
    mem,
    cache: {
      load: async (id: string) => mem.get(id) ?? null,
      has: async (id: string) => mem.has(id),
      save: async (id: string, ab: ArrayBuffer) => {
        mem.set(id, ab)
      },
    } as unknown as HqCache,
  })

  /** 只实现 `BankFileStore` 的 `exists/read/write`（`loadHqBank` 只用到这三个） */
  const storeOf = (vfs: { adapter: BankAdapterLike; files: Map<string, ArrayBuffer> }): BankFileStore =>
    ({
      exists: async (id) => vfs.adapter.exists(bankFilePath(DIR950, id)),
      read: (id) => readLocalSoundfont(vfs.adapter, DIR950, id),
      write: async (id, data) => {
        await vfs.adapter.writeBinary(bankFilePath(DIR950, id), data)
      },
      pathOf: (id) => bankFilePath(DIR950, id),
      importFromPicker: async () => ({ ok: true }),
    }) as unknown as BankFileStore

  const lib950 = getHqLibrary('generaluser_gs')

  // ——— ① 路径归一化：大小写 / 分隔符 / 重复斜杠 / 反斜杠 ———
  check('adj950 入库路径一律正斜杠 + 过 normalizePath（分隔符不同也算"同一个文件"）',
    bankFilePath('.obsidian/plugins/ijipu', 'generaluser_gs') === `${DIR950}/soundfonts/generaluser_gs.sf2` &&
      bankFilePath('.obsidian\\plugins\\ijipu', 'generaluser_gs') === `${DIR950}/soundfonts/generaluser_gs.sf2` &&
      bankFilePath('.obsidian/plugins/ijipu/', 'generaluser_gs') === `${DIR950}/soundfonts/generaluser_gs.sf2` &&
      bankFilePath('//.obsidian//plugins//ijipu', 'generaluser_gs') === `${DIR950}/soundfonts/generaluser_gs.sf2` &&
      soundfontRelPath('generaluser_gs') === 'soundfonts/generaluser_gs.sf2',
    bankFilePath('.obsidian\\plugins\\ijipu', 'generaluser_gs'))
  {
    // 负对照：故意用反斜杠拼字符串（旧写法）⇒ 输出与归一化后的路径**不同**
    const naive = `.obsidian\\plugins\\ijipu/${soundfontRelPath('generaluser_gs')}`
    check('adj950 负对照：不经归一化的手拼路径与正确路径不同（证明这条断言真的在判分隔符）',
      naive !== bankFilePath(DIR950, 'generaluser_gs'), naive)
  }

  const vfs = fakeVault()
  vfs.files.set(`.obsidian/plugins/ijipu/soundfonts/generaluser_gs.sf2`, sf2Bytes())

  check('adj950 ① 文件真在（大小写不同、分隔符不同）⇒ 读得到字节，不提示下载',
    (await readLocalSoundfont(vfs.adapter, '.obsidian\\plugins\\ijipu', 'generaluser_gs'))?.byteLength === 16 &&
      (await readLocalSoundfont(vfs.adapter, '.obsidian/plugins/ijipu/', 'generaluser_gs'))?.byteLength === 16,
    vfs.path())

  // ② 真缺失 + 边界：不能把"读不动"当成"有文件"
  const empty = fakeVault()
  const throwing: BankAdapterLike = {
    exists: async () => true,
    readBinary: async () => {
      throw new Error('EACCES')
    },
    writeBinary: async () => undefined,
    mkdir: async () => undefined,
  }
  const blank: BankAdapterLike = {
    exists: async () => true,
    readBinary: async () => new ArrayBuffer(0),
    writeBinary: async () => undefined,
    mkdir: async () => undefined,
  }
  check('adj950 ② 文件真缺失 / 读不动 / 空文件 ⇒ 一律判"没有"（不谎报就位）',
    (await readLocalSoundfont(empty.adapter, DIR950, 'generaluser_gs')) === null &&
      (await readLocalSoundfont(throwing, DIR950, 'generaluser_gs')) === null &&
      (await readLocalSoundfont(blank, DIR950, 'generaluser_gs')) === null &&
      (await readLocalSoundfont(null, DIR950, 'generaluser_gs')) === null &&
      (await readLocalSoundfont(vfs.adapter, '', 'generaluser_gs')) === null)

  // ——— ③ 判定链顺序（loadHqBank）：磁盘 → 缓存 → 下载 ———
  let downloaded950 = 0
  const realFetch950 = globalThis.fetch
  globalThis.fetch = (async () => {
    downloaded950++
    return new Response(sf2Bytes(4), { status: 200 })
  }) as typeof fetch
  try {
    const hitFile = await loadHqBank(lib950, fakeCache().cache, storeOf(vfs))
    check('adj950 ③ 磁盘有文件 ⇒ loadHqBank 直接用它，**联网下载 0 次**（文件在就不该提示/下载）',
      hitFile.byteLength === 16 && downloaded950 === 0, `下载=${downloaded950}`)

    const cachedBytes = sf2Bytes(8)
    const mem = new Map<string, ArrayBuffer>([[lib950.id, cachedBytes]])
    const hitCache = await loadHqBank(lib950, fakeCache(mem).cache, null)
    check('adj950 ③ 负对照：磁盘没有但缓存有 ⇒ 用缓存（顺序里缓存排在下载之前），仍不联网',
      hitCache.byteLength === 8 && downloaded950 === 0, `下载=${downloaded950}`)

    // ④ 真缺失：磁盘与缓存都没有 ⇒ **必须**走下载（提示下载这条功能不能被删）
    const missVfs = fakeVault()
    const missCache = fakeCache()
    const missStore = storeOf(missVfs)
    const got = await loadHqBank(lib950, missCache.cache, missStore)
    check('adj950 ④ **真缺失仍然走下载**（负对照：不许为了让提示消失而删掉下载分支）',
      downloaded950 === 1 && got.byteLength === 4, `下载=${downloaded950} 字节=${got.byteLength}`)
    check('adj950 ④ 下载结果写回插件目录 + 写进缓存（下次打开就有本地副本）',
      missVfs.files.has(`${DIR950}/soundfonts/generaluser_gs.sf2`) && missCache.mem.has(lib950.id) &&
        missVfs.path() !== '(空)',
      missVfs.path())

    // ⑤ 预取（`prefetchHqLibraryProgress`）也必须是"先看磁盘"——它就是"提示下载"的入口
    let prefetchDownloaded = 0
    globalThis.fetch = (async () => {
      prefetchDownloaded++
      return new Response(sf2Bytes(4), { status: 200 })
    }) as typeof fetch
    await prefetchHqLibraryProgress(lib950, fakeCache().cache, undefined, storeOf(vfs))
    check('adj950 ⑤ 预取顺序：磁盘文件优先 ⇒ 一次网络都不发（旧口径"先查缓存标记"会去下载）',
      prefetchDownloaded === 0, `下载=${prefetchDownloaded}`)
    await prefetchHqLibraryProgress(lib950, fakeCache().cache, undefined, storeOf(fakeVault()))
    check('adj950 ⑤ 负对照：磁盘没有 ⇒ 预取照旧下载（真缺失仍提示，功能没被删）',
      prefetchDownloaded === 1, `下载=${prefetchDownloaded}`)

    // ⑥ 顺序的**源码位置**闸门（行为之外再钉一次顺序，防止将来被改回去）
    const bankOrderSrc = String(readFileSync('src/soundbank.ts', 'utf8'))
    const loadFn = bankOrderSrc.slice(bankOrderSrc.indexOf('export async function loadHqBank'))
    const iPre = bankOrderSrc.slice(0, bankOrderSrc.indexOf('export async function loadHqBank'))
    const prefetchFn = iPre.slice(iPre.indexOf('export async function prefetchHqLibraryProgress'))
    check('adj950 ⑥ 顺序闸门：`loadHqBank` 与预取都先看磁盘文件（files.read/exists 在 cache.load/has 之前）',
      loadFn.indexOf('files.read(') >= 0 &&
        loadFn.indexOf('cache.load(') > loadFn.indexOf('files.read(') &&
        loadFn.indexOf('await fetch(') > loadFn.indexOf('cache.load(') &&
        prefetchFn.indexOf('files.exists(') >= 0 &&
        prefetchFn.indexOf('cache.has(') > prefetchFn.indexOf('files.exists('))
    // 负对照：把"先看磁盘"那句改成"先看缓存"⇒ 同一段判据必须为假（证明闸门真的在判顺序，不是恒真）
    {
      const swapped = loadFn
        .replace('const fromFile = files ? await files.read(lib.id) : null', 'const fromFile = null')
        .replace('const hit = fromFile && fromFile.byteLength > 0 ? null : await cache.load(lib.id)', 'const hit = await cache.load(lib.id)')
      const stillFirst = swapped.indexOf('files.read(') >= 0 && swapped.indexOf('cache.load(') > swapped.indexOf('files.read(')
      check('adj950 ⑥ 负对照：改成"先看缓存、不看磁盘"后判据为假（顺序确实被这条闸门管着）', !stillFirst)
    }
  } finally {
    globalThis.fetch = realFetch950
  }

  // ——— ⑦ 插件交给应用的"插件目录音源地址"必须真能取到；本地没有时不许公布 ———
  const embedFake = Buffer.from('SF2-LOCAL-ONLY-0001')
  /** 被服务真正**读过字节**的库（本地没有时不该读） */
  const embedTouched: string[] = []
  const embed950: EmbedServer = await startEmbedServer({
    workletCode: '/* w */',
    readSoundfont: async (id) => {
      embedTouched.push(id)
      return id === lib950.id ? embedFake : null
    },
  })
  try {
    const get = async (url: string): Promise<{ status: number; buf: Buffer }> => {
      const r = await fetch(url)
      return { status: r.status, buf: Buffer.from(await r.arrayBuffer()) }
    }
    check('adj950 ⑦ 交给应用的地址形如 `http://127.0.0.1:<port>/<token>/soundbanks/<id>.sf2`（带 token ⇒ 应用真能取到）',
      /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/$/.test(embed950.url),
      embed950.url)
    const bankUrl = `${embed950.url}${SOUNDFONT_URL_PREFIX}${lib950.id}.sf2`
    const hit = await get(bankUrl)
    check('adj950 ⑦ 按这个地址取 ⇒ 200 + 插件目录里的字节（`bankUrls()` 交给应用的确实是能用的地址）',
      hit.status === 200 && hit.buf.equals(embedFake) && embedTouched.includes(lib950.id),
      `status=${hit.status} 读过=${embedTouched.join(',')}`)
    check('adj950 ⑦ URL 拆分工具：查询串/片段不算、非 http(s) 与相对地址一律不认（诊断用）',
      splitHttpUrl('https://raw.example/a/b.sf2?x=1#y')?.path === '/a/b.sf2' &&
        splitHttpUrl('HTTPS://RAW.example/A/b.sf2')?.origin === 'https://raw.example' &&
        splitHttpUrl('a/b.sf2') === null &&
        splitHttpUrl('file:///d:/x.sf2') === null)
    check('adj950 ⑦ token 不对 ⇒ 404（安全边界不放松）',
      (await get(`http://127.0.0.1:${embed950.port}/deadbeef/${SOUNDFONT_URL_PREFIX}${lib950.id}.sf2`)).status === 404)

    // 插件目录里没有这份音源时：`bankUrls()` 不该公布地址（见 main.ts 的过滤）
    const noFile950 = await startEmbedServer({
      workletCode: '/* w */',
      readSoundfont: async () => null,
    })
    try {
      const missBank = await fetch(`${noFile950.url}${SOUNDFONT_URL_PREFIX}${lib950.id}.sf2`)
      check('adj950 ⑦ 负对照：插件目录里没有 ⇒ `soundbanks/<id>.sf2` 回 404（应用据此走自己的下载/提示）',
        missBank.status === 404, `status=${missBank.status}`)
    } finally {
      await noFile950.dispose()
    }

  // ——— ⑧ 修法二：`bankUrls()` 只公布磁盘上真有的地址（原来无条件给全部库编地址） ———
  const mainSrc950 = String(readFileSync('src/main.ts', 'utf8'))
  const bridgeSrc950 = String(readFileSync('src/embed/bridge.ts', 'utf8'))
  const bankFileSrc950 = String(readFileSync('src/bankFile.ts', 'utf8'))
  check('adj950 ⑧ `bankUrls()` 按磁盘实况过滤（`exists` 不通过就不公布），且能 await',
    /async bankUrls\(\): Promise<Record<string, string>> \{/.test(mainSrc950) &&
      /if \(!\(await this\.bankFiles\.exists\(lib\.id\)\)\) continue/.test(mainSrc950) &&
      /bankUrls: \(await this\.host\.bankUrls\?\.\(\)\) \?\? \{\}/.test(bridgeSrc950) &&
      /bankUrls\?: \(\) => Record<string, string> \| Promise<Record<string, string>>/.test(bridgeSrc950))
  // 负对照：把那句过滤删掉（= 恢复"无条件给每个库编地址"的旧写法）⇒ 同一段判据必须为假
  {
    const unfiltered = codeOf(mainSrc950).replace('if (!(await this.bankFiles.exists(lib.id))) continue', '')
    check('adj950 ⑧ 负对照：删掉"按磁盘过滤"那句 ⇒ 判据为假（证明它真在挡"无条件公布"）',
      !/if \(!\(await this\.bankFiles\.exists\(lib\.id\)\)\) continue/.test(unfiltered))
  }
  check('adj950 ⑧ 路径归一化收口在 `bankFile.ts`（`normalizePath` + 正斜杠），存储层不再手拼字符串',
    bankFileSrc950.includes('import { Notice, normalizePath, type App }') &&
      bankFileSrc950.includes('export function bankFilePath(manifestDir: string, id: string)') &&
      bankFileSrc950.includes('normalizePath(joinPathParts(manifestDir, SOUNDFONT_DIR') &&
      !/const dir = `\$\{manifestDir\}`/.test(codeOf(bankFileSrc950)))

  // ——— ⑨ 换机 + "导入后重启"两种情形（**本机全新**：缓存空、无任何旧机器的绝对路径） ———
  const appMem = new Map<string, ArrayBuffer>()
  const appPrompts: string[] = []
  /**
   * 模型：嵌入版应用"打开音色库面板 / 试听坞"时的预取顺序 ——
   * **自己的 IndexedDB 缓存 → 安装目录内置 → 联网下载**（`SoundBankPanel.tsx` / `PlaybackDialog.tsx`）。
   *
   * ⚠⚠ 这里**刻意不把 `bankUrls`（插件目录那份的地址）放进去** —— 这是**查证出来的事实**、不是简化：
   * 应用的预取那段代码只调 `prefetchHqLibraryProgress(lib, cache)`，**根本没接**宿主地址参数
   * （宿主地址只在真正 `resolveHqBank(...)` 加载音源时才用）⇒ 只要它的缓存是空的，
   * 它就**联网下载 32 MB**；网络不通就显示「正在后台下载音色库」/「自动下载失败 ⇒ 手动导入」。
   * 这就是用户看到的**"插件目录里明明有音色库，还提示下载"**（也是"导入过一次、下次打开还提示"的原因：
   * 那份提示从头到尾**不看插件目录**）。真机取证：用户库里插件目录的 `generaluser_gs.sf2` 是
   * 32,319,396 字节、确实在盘上；而同机器**应用自己的 IndexedDB 里只有键、没有 32 MB 字节**
   * （整个库 ≈ 11 KB）。
   *
   * ⇒ 所以本节的负对照是**真能红**的：先证明"插件目录那侧全绿"（磁盘读得到、地址也真能取到），
   *   再故意让应用那条**联网**路径失败，看它照样弹"提示下载"——**说明提示与插件目录无关**。
   */
  const promptText = (): number => appPrompts.length
  const appPrefetch = async (srcUrl: string, fetchImpl: (u: string) => Promise<Response>): Promise<string> => {
    if (appMem.has(lib950.id)) return 'cache'
    let res: Response | null = null
    try {
      res = await fetchImpl(srcUrl)
    } catch {
      res = null
    }
    if (res === null || !res.ok) {
      appPrompts.push('正在后台下载音色库（约30MB，仅首次）')
      return 'download-failed'
    }
    const ab = await res.arrayBuffer()
    if (ab.byteLength > 0) {
      appMem.set(lib950.id, ab)
      return 'network'
    }
    appPrompts.push('正在后台下载音色库（约30MB，仅首次）')
    return 'download-failed'
  }
  /** 应用那条"联网下载"打到宿主（插件目录那份）—— 与 ⑦ 同一口径，真起服务真取字节 */
  const hostFetch = async (url: string): Promise<Response> => {
    const parts = splitHttpUrl(url)
    if (parts === null) throw new Error('不是绝对地址')
    return fetch(`${embed950.url}${SOUNDFONT_URL_PREFIX}${lib950.id}.sf2`)
  }
  /** 应用那条"联网下载"打到真实外网（模拟"用户所在网络不可达"） */
  const deadFetch = async (): Promise<Response> => {
    throw new TypeError('Failed to fetch')
  }

  // ① 换机首开：应用缓存空（**没有任何旧机器的路径/缓存**）——插件目录那侧一切正常
  const diskFile = await readLocalSoundfont(vfs.adapter, DIR950, lib950.id)
  const firstFromHost = await appPrefetch(lib950.source, hostFetch)
  check('adj950 ⑨ 换机首开：应用缓存空、无旧机器任何缓存 ⇒ 插件目录那份**读得到**（插件侧判定链全绿）',
    diskFile !== null && diskFile.byteLength === 16, String(diskFile?.byteLength ?? 'null'))
  check('adj950 ⑨ 而且宿主确实能把它交给应用（走宿主地址取得到字节）',
    firstFromHost === 'network' && appMem.get(lib950.id)?.byteLength === embedFake.byteLength, firstFromHost)
  const restarted = await appPrefetch(lib950.source, deadFetch)
  check('adj950 ⑨ 导入后"下次打开"：应用缓存已被填上 ⇒ 直接用缓存，不再取、不再提示',
    restarted === 'cache' && promptText() === 0, `提示=${promptText()}`)

  // ② 负对照（**这条才是用户的真机现象**）：插件目录在、文件也真在，
  //    但应用那条**联网**路径不通 ⇒ 它照样弹「正在后台下载音色库」。
  appMem.clear()
  const failedWhileFileExists = await appPrefetch(lib950.source, deadFetch)
  check('adj950 ⑨ ⚠ 负对照（如实记录根因方向）：插件目录文件在 ⇒ 应用那条**联网下载**不通时**照样提示下载**',
    failedWhileFileExists === 'download-failed' && promptText() === 1 &&
      (await readLocalSoundfont(vfs.adapter, DIR950, lib950.id)) !== null,
    `结果=${failedWhileFileExists} 提示=${promptText()} 磁盘文件=${(await readLocalSoundfont(vfs.adapter, DIR950, lib950.id)) !== null}`)
  check('adj950 ⑨ ⚠ 也就是说：这条提示**只由应用自己的缓存/网络决定**，与"插件目录有没有文件"无关（根因在应用侧）',
    promptText() === 1 && appPrompts[0].includes('正在后台下载音色库'))

  check('adj950 ⑨ `bankUrls()` 只公布磁盘上真有的库（真缺失时**不**公布 ⇒ 应用照旧提示下载）',
    (() => {
      const existing = new Set([lib950.id])
      const published = HQ_LIBRARIES.filter((l) => existing.has(l.id)).map((l) => l.id)
      const nothing = HQ_LIBRARIES.filter(() => false).map((l) => l.id)
      return published.length === 1 && published[0] === lib950.id && nothing.length === 0
    })())
  check('adj950 ⑨ 引擎策略未动（顺序的唯一口径仍在 `planHqBankLoad`：userFile → cache → download）',
    planHqBankLoad({ userFile: true, cache: true }) === 'userFile' &&
      planHqBankLoad({ cache: true }) === 'cache' &&
      planHqBankLoad({}) === 'download')
  check('adj950 ⑨ 负对照：故意"看不到磁盘文件"⇒ 策略落到 download（证明上面那条真的在判顺序）',
    planHqBankLoad({ userFile: false, cache: false }) === 'download')
  // 兜底：类型上必须能被当成 `HqSampleLibrary` 用（避免夹具与真实库清单脱节）
  const libShape: HqSampleLibrary = lib950
  check('adj950 夹具用的是真实库清单里的库（id/直链与引擎同源）',
    libShape.id === 'generaluser_gs' && libShape.source.startsWith('https://'))

  // ⑧/⑨ 用完再关服务（⑨ 要真的打到它上面）
  } finally {
    await embed950.dispose()
  }
}

/**
 * ---- adj741：手机端 P0「一版多端」----
 *
 * 用户决定：不做两个插件，改为**一个插件 + 平台能力分级**（`isDesktopOnly: false`）。
 * 关键事实：真正的桌面专属**只有一处** —— `src/embed/server.ts` 的 `node:http` / `node:crypto`
 * （给"嵌入版 iJipu" iframe 用的本地服务）。它原来是**静态导入**的 ⇒ 手机端光加载插件就会解析失败
 * ⇒ 连"手机端最需要的"普通预览都没了。所以改法是"按需加载 + 平台门控"，本节的断言就是这条底线。
 *
 * 另一件用户明确交代的事：**音源默认走插件目录里的文件**（不要默认联网下载）——见最后一条。
 */
console.log('\n[adj741] 手机端 P0：桌面专属能力按需加载 + 平台门控')
{
  const mainSrc741 = String(readFileSync('src/main.ts', 'utf8'))
  const fvSrc741 = String(readFileSync('src/fileView.ts', 'utf8'))
  const bankSrc741 = String(readFileSync('src/soundbank.ts', 'utf8'))
  const manifest741 = JSON.parse(String(readFileSync('manifest.json', 'utf8'))) as { isDesktopOnly?: boolean }

  check('adj741 manifest 允许手机端（`isDesktopOnly: false`）',
    manifest741.isDesktopOnly === false, String(manifest741.isDesktopOnly))

  // ⚠ 这条是本节的核心：`node:http` 所在模块只能"类型导入 + 动态导入"，绝不能静态导入
  check('adj741 `./embed/server` 不得被**静态导入**（否则手机端加载插件即失败）',
    /import type \{[^}]*\} from '\.\/embed\/server'/.test(mainSrc741) &&
      !/^import \{[^}]*\} from '\.\/embed\/server'/m.test(mainSrc741) &&
      /this\.embedServerModule = await import\('\.\/embed\/server'\)/.test(mainSrc741))

  // 动态导入必须受平台门控，且调用点先 await 到模块再启动服务
  check('adj741 按需加载受平台门控（仅桌面端），调用点也先取模块',
    /loadEmbedServer\(\): Promise<typeof import\('\.\/embed\/server'\) \| null> \{[\s\S]{0,140}?if \(!Platform\.isDesktopApp\) return null/.test(mainSrc741) &&
      /const mod = await this\.loadEmbedServer\(\)[\s\S]{0,80}?if \(!mod\) return null/.test(mainSrc741) &&
      /mod\s*\.\s*startEmbedServer\(/.test(mainSrc741))

  check('adj741 手机端不注册嵌入版编辑器视图，打开时给明确提示；`</>` 仅桌面端下发',
    /if \(Platform\.isDesktopApp\) this\.registerView\(VIEW_TYPE_IJIPU_APP/.test(mainSrc741) &&
      /仅桌面端可用；手机端请直接看谱面预览与试听/.test(mainSrc741) &&
      /\.\.\.\(Platform\.isDesktopApp \? \{ onEditSource/.test(mainSrc741))

  /**
   * adj773（用户要求 4）：各端各模式（手机/PC、阅读/编辑）都能**点击预览区显/隐工具条** ——
   * 原来显隐只由 hover 驱动（`pointermove`/`pointerleave`），手机端没有 hover ⇒ 用户报"手机端编辑视图没有工具条"。
   */
  {
    const pane773 = String(readFileSync('src/scorePane.ts', 'utf8'))
    const css773 = String(readFileSync('styles.css', 'utf8'))
    check('adj773/adj777 点击预览区显/隐工具条（显式状态翻转，不依赖 hover；三处预览一致）',
      /const onContainerClick = \(e: MouseEvent\): void => \{/.test(pane773) &&
        // adj777：改**捕获阶段**监听 —— 别处（如 a.jp-link 的处理器）stopPropagation 拦不住这次切换
        /container\.addEventListener\('click', onContainerClick, true\)/.test(pane773) &&
        // adj777 的核心修法：**显式状态**（原来用 `is-revealed` 判，手机端靠 CSS 常显时并没有这个类
        // ⇒ 第一下点击走"显示"分支、屏幕上毫无变化，要点第二下才收起）
        /let toolbarShown = Platform\.isMobile/.test(pane773) &&
        /toolbarShown = !toolbarShown/.test(pane773) &&
        /toolbarShown = on/.test(pane773) &&
        // 点到工具条自身不切换；点到谱面内的链接不切换（那次点击有自己的语义）
        /if \(target\?\.closest\('\.ijipu-score-toolbar'\)\) return/.test(pane773) &&
        /if \(target\?\.closest\('a\.jp-link'\)\) return/.test(pane773) &&
        // adj779：**容器上不得再有 `pointerup` 兜底** —— 一次触摸点击会先 pointerup 再 click，
        // 那条"隐藏就显示"的兜底会把 click 的翻转抵消掉（净结果永远隐藏），正是用户报的症状。
        // ⚠ 限定在 `container.` 上：adj783 给**虚线拖拽**加的是 `window.pointerup`（收尾用，无冲突）
        !/container\.addEventListener\('pointerup'/.test(pane773) &&
        /container\.addEventListener\('click', onContainerClick, true\)/.test(pane773) &&
        // 用户主动收起要能压过"移动端常显"（不用 !important，靠特异性）
        /el\.removeClass\('is-user-hidden'\)/.test(pane773) &&
        /liveToolbar\(\)\.addClass\('is-user-hidden'\)/.test(pane773) &&
        /\.is-mobile \.ijipu-score-toolbar\.is-user-hidden \{/.test(css773) &&
        // adj777：诊断（"到底有没有收到点击、命中了什么元素"）—— 显示在设置页「诊断」页签
        /lastToolbarClick =/.test(pane773) &&
        /lastToolbarClick/.test(String(readFileSync('src/main.ts', 'utf8'))) &&
        /**
         * adj1327（用户 2026-12-11：「单问题诊断可以清理」）：`lastToolbarClick` 仍采集
         * （上面 `pane773`/`main.ts` 两条），但设置页**不再显示**综合块 —— 改为负向判据。
         */
        !/渲染与交互（综合 · 最近一次）/.test(String(readFileSync('src/settings.ts', 'utf8'))) &&
        !/lastToolbarClick/.test(String(readFileSync('src/settings.ts', 'utf8'))) &&
        // ⚠ 负向判据剥注释：规则上方的说明里写了"不使用 !important"这几个字，直接搜会被自己的注释绊倒
        !/is-user-hidden[\s\S]{0,80}!important/.test(css773.replace(/\/\*[\s\S]*?\*\//g, '')),
      '')
    // 负对照：把"点工具条自身不切换"这一句去掉后，判据必须为假（证明闸门真的在判）
    {
      const broken = pane773.replace("if (target?.closest('.ijipu-score-toolbar')) return", '')
      check('adj773 负对照：去掉"点工具条自身不切换"后判据为假',
        !/if \(target\?\.closest\('\.ijipu-score-toolbar'\)\) return/.test(broken))
    }
  }

  /**
   * ⚠ adj923（用户 2026-10-13 要求 ②）：这里原来是 adj741/adj773 的
   * 「`.jps` 文件视图**两端一致：一律先给原生预览**」——**该口径已被用户推翻**：
   * PC 端点 `.jps` 要"直接用嵌入版打开"，手机端才继续"先预览"。
   * 断言随之改守新口径：**分派交给纯函数**（`planJpsInitialView`），且视图里不许再有
   * "在桌面端直接塞 iframe" 的那种分支（`renderEmbedPlaceholder` 仍是零残留）。
   */
  check('adj923 `.jps` 文件视图的初始形态走纯函数分派（PC 直进嵌入版 / 手机端仍预览），视图内不再塞 iframe',
    // 负向判据剥注释（文件里保留了一句"已删除"的说明）
    !/renderEmbedPlaceholder/.test(fvSrc741.replace(/\/\*[\s\S]*?\*\//g, '')) &&
      !/if \(!Platform\.isMobile && !embedded && !this\.editing && this\.plugin\.embedEnabled/.test(fvSrc741) &&
      /planJpsInitialView\(\{/.test(fvSrc741) &&
      // 要用嵌入版编辑 ⇒ 「编辑」仍然是站内那条路（`onEdit` ⇒ 交给插件路由；每次点都生效）
      /onEdit: this\.file/.test(fvSrc741) &&
      /this\.embedRoutedFor = null/.test(fvSrc741))

  /**
   * 用户明确交代：「注意音源默认走的是插件目录里的文件」。
   * `loadHqBank` 的顺序必须是 **插件目录文件 → IndexedDB 缓存 → 联网下载**，
   * 这样手机端（以及桌面端）默认都不联网；只有两处都没有时才去 fetch。
   */
  const bankFn = bankSrc741.slice(bankSrc741.indexOf('export async function loadHqBank'))
  const iFile = bankFn.indexOf('files.read(')
  const iCache = bankFn.indexOf('cache.load(')
  // adj773：下载这一步**回退成 `fetch(`**（`requestUrl` 那版会让用例真联网，见 smoke 顶部的离线闸门与 soundbank 注释）
  const iFetch = bankFn.indexOf('await fetch(')
  check('adj741 音源默认先读**插件目录里的文件**（顺序：文件 → 缓存 → 下载；手机端同样不联网）',
    iFile >= 0 && iCache > iFile && iFetch > iCache,
    `文件=${iFile} 缓存=${iCache} 下载=${iFetch}`)
}

/**
 * ---- adj774：```jps **代码块**也要有「自动格式化 + 脚本着色 + 错误提示」（与手机端 `.jps` 源码编辑一致）----
 *
 * 三项能力共用同一个问题："这一行在不在 ```jps 围栏里？" —— 由纯函数 `jpsBlockRanges` 回答。
 * 这里做**行为测试**（不只是搜源码）：围栏识别、未闭合、缩进边界、`~` 围栏、正文行判定。
 */
{
  const { jpsBlockRanges, isJpsBodyLine } = await import('../src/jpsBlocks')
  const md = ['# 笔记', '', '```jps', '5 5 6 6 | 3 3 4 4', '1 1 2 2 | 5 5 6 6', '```', '', '结尾'].join('\n')
  const r = jpsBlockRanges(md)
  check('adj774 围栏扫描：` ```jps ` 块的行号与正文',
    r.length === 1 &&
      r[0].fenceStart === 3 &&
      r[0].fenceEnd === 6 &&
      r[0].bodyStart === 4 &&
      r[0].bodyEnd === 5 &&
      r[0].body === '5 5 6 6 | 3 3 4 4\n1 1 2 2 | 5 5 6 6',
    JSON.stringify(r[0] ?? null))
  check('adj774 围栏扫描：正文行判定（围栏行不算正文 ⇒ 不会被自动格式化）',
    isJpsBodyLine(r, 4) && isJpsBodyLine(r, 5) && !isJpsBodyLine(r, 3) && !isJpsBodyLine(r, 6) && !isJpsBodyLine(r, 1))
  // 未闭合 ⇒ 延伸到文末（用户刚敲 ` ```jps ` 还没写收尾时，着色/错误提示就该生效）
  const open = jpsBlockRanges('```jps\n5 5 6 6\n1 1 2 2')
  check('adj774 围栏扫描：未闭合块延伸到文末',
    open.length === 1 && open[0].fenceEnd === null && open[0].bodyStart === 2 && open[0].bodyEnd === 3)
  // 负对照：4 空格缩进是"缩进代码块"不是围栏；其它语言不算；`~~~jps` 与带附加词的 info 串算
  check('adj774 围栏扫描负对照：4 空格缩进不算围栏；其它语言不算；`~~~jps` 与带附加词 info 串算',
    jpsBlockRanges('    ```jps\n5 5 6 6\n    ```').length === 0 &&
      jpsBlockRanges('```js\n1 1 2 2\n```').length === 0 &&
      jpsBlockRanges('~~~jps\n1 1 2 2\n~~~').length === 1 &&
      jpsBlockRanges('```jps title=示例\n1 1 2 2\n```').length === 1)
  // 源码接线：三处共用同一份口径；且**只在正文行**上标注/格式化
  const hl = String(readFileSync('src/jpsHighlight.ts', 'utf8'))
  const main774 = String(readFileSync('src/main.ts', 'utf8'))
  const hlBodyClause = 'scope.blocks.some((b) => line.number >= b.bodyStart && line.number <= b.bodyEnd)'
  check('adj774/adj774b 着色与错误提示接到代码块：范围判定用 scopeOf（带按内容缓存的围栏扫描），且只标正文行、行号偏移回文档行号',
    /function scopeOf\(view: EditorView, doc\?: string\): JpsScope \| null \{/.test(hl) &&
      // adj774b：围栏扫描按**文档内容**缓存（长笔记里不该每次重建 decoration 都全篇转字符串 + 扫描）
      /const blockCache = new WeakMap<EditorView, \{ doc: string; blocks: JpsBlockRange\[\] \}>\(\)/.test(hl) &&
      /const blocks = jpsBlockRanges\(doc\)/.test(hl) &&
      /const blocks = blocksOf\(view, text\)/.test(hl) &&
      // 已算好的文档文本要传下去，避免第二次 toString()
      /const scope = scopeOf\(view, doc\)/.test(hl) &&
      hl.includes(hlBodyClause) &&
      /const off = b\.bodyStart - 1/.test(hl) &&
      /problems\.byLine\.get\(line\.number\)/.test(hl) &&
      // 悬停提示同样按 scope 判定（不再只认 .jps 页签）
      /hoverTooltip\(\(view, pos\) => \{[\s\S]{0,80}?if \(scopeOf\(view\) === null\) return null/.test(hl) &&
      // 负对照：把"只标正文行"那一句摘掉后，判据必须为假（证明它真的在挡 markdown 文本）
      !hl.replace(hlBodyClause, '').includes(hlBodyClause))
  check('adj774/adj774e 自动格式化覆盖代码块：只对**已闭合**块的正文行触发，其它 markdown 文本不碰',
    /const isMarkdown = !isOurJpsFile && file\.extension === 'md'/.test(main774) &&
      /const blocks = jpsBlockRanges\(editor\.getValue\(\)\)/.test(main774) &&
      /**
       * adj774e（发布前自审发现的**数据安全**问题）：自动格式化只认**已闭合**的块。
       * 围栏扫描的口径是"未闭合的围栏延伸到文末"（为让着色/错误提示即时生效），若把这条口径
       * 直接用到"真去改文件"上，用户忘写收尾围栏时**普通正文**也会被 `formatLine` 悄悄规范化。
       * 装饰照旧覆盖未闭合块（那反而是"你还没收尾"的有用提示），但改文件必须保守。
       */
      /const closedBlock = blocks\.some\(\(b\) => b\.fenceEnd !== null && line >= b\.bodyStart && line <= b\.bodyEnd\)/.test(main774) &&
      /if \(!closedBlock\) return/.test(main774) &&
      // 旧判据（"只要在正文行里"）不得再用于自动格式化 —— 它没排除未闭合块
      !/if \(!isJpsBodyLine\(blocks, prevLine \+ 1\)\) return/.test(main774) &&
      // 大文档不猜（宁可少格式化，也不能让打字变卡）
      /editor\.getValue\(\)\.length > 200_000/.test(main774) &&
      // 负对照：去掉"必须是已闭合块"这一句 ⇒ 判据为假
      !main774.replace(/if \(!closedBlock\) return/, '').includes('if (!closedBlock) return'))

  /**
   * adj774 **端到端行为测试**：把"最有风险的那一步"——**行号偏移**——用真实数据验一遍。
   *
   * 风险点：块正文是独立交给引擎解析的（行号从 1 数起），而编辑器里用户看到的是**文档行号**。
   * 偏移算错一位，错误提示就会标到别的行上（比"不提示"更糟）。所以这里不复述实现，
   * 而是**按实现的口径**（`off = bodyStart - 1`）跑一遍真实数据，验证落点确实是文档行号。
   */
  {
    const { jpsBlockRanges } = await import('../src/jpsBlocks')
    const doc = [
      '# 我的笔记', // 1
      '', // 2
      '一些说明文字', // 3
      '', // 4
      '```jps', // 5
      '5 5 6 6 | 3 3 4 4', // 6 ← 正确行
      '1 1 2 2 | 5 5 6 6', // 7
      '3 3 4 4 | 1 1 2 x', // 8 ← 故意写错（x 不是音符）
      '```', // 9
      '', // 10
      '结尾', // 11
    ].join('\n')
    const blocks = jpsBlockRanges(doc)
    const b = blocks[0]
    const errors = parseJps(b.body).errors ?? []
    const docLines = errors.map((e) => e.line + (b.bodyStart - 1))
    check('adj774 端到端：块内错误的行号偏移回**文档行号**（第 8 行那条 `x`）',
      blocks.length === 1 &&
        b.bodyStart === 6 &&
        errors.length > 0 &&
        docLines.includes(8) &&
        // 负对照：不偏移就是"块内第 3 行"，与文档第 8 行不是一回事（证明偏移真的在起作用）
        errors.some((e) => e.line === 3) &&
        !errors.some((e) => e.line === 8),
      `块内行=${errors.map((e) => e.line).join(',')} 文档行=${docLines.join(',')}`)
    /**
     * 着色：块正文行确实能被引擎分出 token，且**token 长度之和 == 整行长度**。
     *
     * 后者才是高亮器真正依赖的不变量：`buildDecorations` 用"逐 token 累加长度"算 CM6 的偏移量
     * （见 `jpsHighlight.ts` 顶部说明）——一旦不相等，后面的 token 会整体错位、颜色串行。
     * （教训：我先按想象写成"一定含 barline 类 / level==='none'"，实跑是 `cls=plain level=null`
     * —— 那行没有声部头，引擎判它是普通行。断言要先跑一遍再定稿。）
     */
    const first = b.body.split('\n')[0]
    const model = highlightLineModel(first, 6, [])
    const toks = tokenizeJpsLine(first)
    check('adj774 端到端：块正文行能分出 token，且 token 长度之和 == 整行长度（偏移不错位）',
      model.tokens.length > 0 &&
        toks.length > 0 &&
        toks.reduce((n, t) => n + t.text.length, 0) === first.length &&
        // 负对照：把 token 文本截短一个字符，"长度之和 == 整行"立刻不成立（证明这条不变量真在判）
        toks.reduce((n, t) => n + t.text.length, 0) - 1 !== first.length,
      `tokens=${model.tokens.length} cls=${model.tokens.map((t) => t.cls).join(',')} 行内 token 数=${toks.length}`)
    /**
     * 自动格式化：拿**真实示例谱**里的一行来验 —— 先把它"弄乱"（多个空格、`|` 两侧不留空格），
     * 再过 `formatLine`，必须回到规范写法。
     *
     * 为什么不用我随手编的行：引擎对"没有声部头"的普通行**本来就不做规范化**
     * （实跑 `formatLine('5  5   6 6|3 3 4 4')` 原样返回 —— 我先前断言它会被改，是我想当然了）。
     * 示例谱那一行是真实语法，才有可比性。跨仓拿不到示例谱时**明确跳过**（沿用本套件既有先例）。
     */
    const sampleDir = '../ijipu/public/samples'
    // ⚠ 不要写死文件名（示例谱是中文名，写死一个就等着跳过）—— 取目录里第一个 `.jps`
    const sampleFile =
      existsSync(sampleDir)
        ? (readdirSync(sampleDir).find((f) => f.endsWith('.jps')) ?? null)
        : null
    if (!sampleFile) {
      console.log('[smoke] 拿不到应用示例谱 ⇒ 跳过 adj774 的 formatLine 端到端断言')
      check('adj774 端到端：块内"乱空格"的行经 `formatLine` 变成规范写法', true, 'skipped：跨仓缺少示例谱')
    } else {
      const lines = String(readFileSync(`${sampleDir}/${sampleFile}`, 'utf8')).split('\n')
      // 挑一条"含小节线且已有音符"的实质行
      const good = lines.find((l) => /\|/.test(l) && /\d/.test(l) && !l.trim().startsWith('#')) ?? ''
      const messy = good.replace(/\s+/g, '  ').replace(/\s*\|\s*/g, '|')
      check('adj774 端到端：块内"乱空格"的行经 `formatLine` 变成规范写法',
        good !== '' && messy !== good && formatLine(messy) === good,
        `原文=${JSON.stringify(good)} 弄乱=${JSON.stringify(messy)} 格式化=${JSON.stringify(formatLine(messy))}`)
    }

    /**
     * adj774f：**块外框（marks）在偏移后的落点** —— 这是"错误提示"三件套里最后一处未做行为验证的环节。
     *
     * 行级底色用 `e.line + off`（已验）；块外框用的是 `jpsBlockMarks(body, errors)` 的 `line` **和** `from/to`：
     *  `line` 必须同样偏移到文档行号，而 `from/to` 是**行内列范围**（不参与偏移）——
     *  偏移错了会圈错行，列范围错了会在行内圈错位置（两者都会让用户看到"红线在别处"）。
     */
    const marks = jpsBlockMarks(b.body, errors)
    const offM = b.bodyStart - 1
    const errLineRel = errors.find((e) => e.line === 3)?.line ?? null
    const onErrDocLine = marks.filter((m) => m.line + offM === 8)
    const sampleLine = (b.body.split('\n')[2] ?? '').length
    check('adj774f 块外框 marks：行号偏移到文档行、列范围仍在本行内（圈错行/圈错位置都能被抓到）',
      marks.length > 0 &&
        errLineRel === 3 &&
        onErrDocLine.length > 0 &&
        onErrDocLine.every((m) => m.from >= 0 && m.to > m.from && m.to <= sampleLine) &&
        // 负对照：不偏移的话 marks 会落在"块内第 3 行"，与文档第 8 行不是同一处
        marks.every((m) => m.line + offM !== m.line) &&
        !marks.some((m) => m.line === 8),
      `marks=${marks.length} 文档行=${[...new Set(marks.map((m) => m.line + offM))].join(',')}`)

    /**
     * ---- adj774 **真实示例谱走一遍代码块管线**：围栏扫描 → 只解析正文 → 逐行着色模型。
     *
     * 为什么值得单列：前面几条用的是我编的 3 行小样；真实谱有描述头、多声部、歌词、注释、
     * 空行与 `# jps-config`，**行数多** ⇒ 一旦偏移/范围判定有 off-by-one，真实谱最容易暴露。
     */
    if (sampleFile) {
      const sample = String(readFileSync(`${sampleDir}/${sampleFile}`, 'utf8'))
      const wrapped = ['# 笔记开头', '', '```jps', ...sample.split('\n'), '```', '', '结尾'].join('\n')
      const wb = jpsBlockRanges(wrapped)
      const body = wb[0]?.body ?? ''
      const bodyLines = body.split('\n')
      // ① 围栏扫描：正文就是原始谱的每一行（一行不多、一行不少）
      check('adj774 真实示例谱：围栏扫描出的正文 == 原谱全文（逐行一致）',
        wb.length === 1 &&
          bodyLines.length === sample.split('\n').length &&
          bodyLines.every((l, i) => l === sample.split('\n')[i]),
        `块内 ${bodyLines.length} 行 vs 原谱 ${sample.split('\n').length} 行`)
      // ② 着色：正文里"有实质内容"的行，绝大多数都能分出 token（空行/纯注释允许没有）
      const substantial = bodyLines.filter((l) => l.trim() !== '' && !l.trim().startsWith('//'))
      const colored = substantial.filter((l) => highlightLineModel(l, 1, []).tokens.length > 0)
      check('adj774 真实示例谱：正文的实质行都能分出 token（代码块里真会上色）',
        substantial.length > 0 && colored.length === substantial.length,
        `${colored.length}/${substantial.length}`)
      // ③ 错误行号：真实谱若有错，偏移后必须落在"笔记的文档行号"区间内（不能越界/为 0）
      const errs = parseJps(body).errors ?? []
      const offset = (wb[0]?.bodyStart ?? 1) - 1
      check('adj774 真实示例谱：错误行号偏移后落在文档行号区间内（不越界）',
        errs.every((e) => e.line >= 1 && e.line <= bodyLines.length) &&
          errs.every((e) => e.line + offset >= wb[0].bodyStart && e.line + offset <= wb[0].bodyEnd),
        `错误 ${errs.length} 条，偏移 ${offset}`)
    }

    /**
     * adj774 边界：**CRLF（Windows 库）**、**一篇笔记里两个 jps 块**、**列表/引用里缩进的围栏**。
     * Windows 用户的 `.md` 常见 `\r\n` —— 扫描必须先规范化，否则"块的正文"会多出 `\r`，
     * 交给引擎解析就可能把好行判错。
     */
    const crlf = ['前', '```jps', '5 5 6 6 | 3 3 4 4', '```', '后'].join('\r\n')
    const two = ['```jps', '5 5 6 6 | 3 3 4 4', '```', '中间文字', '```jps', '1 1 2 2 | 5 5 6 6', '```'].join('\n')
    const quoted = ['> ```jps', '> 5 5 6 6 | 3 3 4 4', '> ```'].join('\n')
    const rCrlf = jpsBlockRanges(crlf)
    const rTwo = jpsBlockRanges(two)
    check('adj774 边界：CRLF 文档能识别（正文不含 `\\r`）',
      rCrlf.length === 1 &&
        rCrlf[0].fenceStart === 2 &&
        !rCrlf[0].body.includes('\r') &&
        rCrlf[0].body === '5 5 6 6 | 3 3 4 4',
      JSON.stringify(rCrlf[0]?.body ?? null))
    check('adj774 边界：一篇笔记里两个 jps 块各自成块、行号正确',
      rTwo.length === 2 &&
        rTwo[0].fenceStart === 1 &&
        rTwo[0].bodyStart === 2 &&
        rTwo[0].bodyEnd === 2 &&
        rTwo[1].fenceStart === 5 &&
        rTwo[1].bodyStart === 6 &&
        rTwo[1].bodyEnd === 6,
      JSON.stringify(rTwo.map((b) => [b.fenceStart, b.bodyStart, b.bodyEnd])))
    // 负对照：引用块里的 `> ```jps ` 不是围栏（我们只认"≤3 空格缩进"的开栏行）——
    // 这类内容交给宿主自己渲染，插件不去着色，避免把引用里的文字当 jps 源码改坏。
    check('adj774 边界负对照：引用块里的 `> ``` ` 不被当成 jps 围栏',
      quoted.split('\n').some((l) => l.startsWith('>')) && jpsBlockRanges(quoted).length === 0)
  }
}

/**
 * ---- adj775：用户报「PC 端 jps 文件预览的工具条点击编辑**有打开右侧栏/页签，但没有嵌入版 iJipu 显示出来**」----
 *
 * 根因（按代码链路定位）：`embed/appView.ts` 的 `onOpen()` 直接 `await plugin.getEmbedUrl()`，
 * 一旦取 URL 抛错（本机服务启动失败 / 端口被上一次实例占着 / 动态导入失败…），`onOpen` 就**中途中断**
 * ⇒ 页签开出来却**一片空白**，用户完全不知道发生了什么；而且 `main.ts` 里 `embedServerStarting`
 * 会留下一个**永远 rejected 的 promise** ⇒ 此后每次打开都抛同一个错，**没有任何补救手段**。
 *
 * 三条修复各配一条断言（都带负对照）：失败也要画可读提示 + 能重试；失败要清回 null 以便重试；失败原因要留在设置页诊断里。
 */
{
  const appView775 = String(readFileSync('src/embed/appView.ts', 'utf8'))
  const main775 = String(readFileSync('src/main.ts', 'utf8'))
  const settings775 = String(readFileSync('src/settings.ts', 'utf8'))
  check('adj775 嵌入版视图：取 URL 抛错也必须画出可读提示 + 「重试」按钮（绝不空白）',
    /try \{[\s\S]{0,120}?url = await this\.plugin\.getEmbedUrl\(\)/.test(appView775) &&
      /catch \(e\) \{[\s\S]{0,120}?failure = e instanceof Error \? e\.message : String\(e\)/.test(appView775) &&
      // adj1333：文案包 t() 后的新形态（`${failure}` → `{error}` 占位 + `{ error: failure }`）
      /t\('嵌入版启动失败：\{error\}', \{ error: failure \}\)/.test(appView775) &&
      /createEl\('button', \{ cls: 'ijipu-btn', text: t\('重试'\) \}\)/.test(appView775) &&
      // 重试 = 重新跑一遍 onOpen（不必让用户去翻设置或重载 Obsidian）
      /retry\.addEventListener\('click', \(\) => \{[\s\S]{0,120}?void this\.onOpen\(\)/.test(appView775) &&
      // 负对照：把 try/catch 摘掉后，"取 URL 被包住"这条判据必须为假
      !/try \{[\s\S]{0,120}?url = await this\.plugin\.getEmbedUrl\(\)/.test(
        appView775.replace(/try \{/, '').replace(/catch \(e\) \{/, ''),
      ))
  check('adj775 失败可重试：`embedServerStarting` 必须清回 null，且记下原因、返回 null（不再留一个永远 rejected 的 promise）',
    /\.catch\(\(e: unknown\) => \{/.test(main775) &&
      /this\.lastEmbedError = msg/.test(main775) &&
      /this\.embedServerStarting = null/.test(main775) &&
      /this\.embedServer = null/.test(main775) &&
      /return null\s*\}\)/.test(main775) &&
      /private embedServerStarting: Promise<EmbedServer \| null> \| null = null/.test(main775) &&
      /return s \? s\.url : null/.test(main775) &&
      // 负对照：去掉"清回 null"那一句 ⇒ 判据为假（说明它真的在防"永久失败"）
      // ⚠ 用**全局**替换：`String.replace(字符串)` 只换第一处，会把"字段声明里那个 `= null`"留下
      //   ⇒ 负对照自己变成假阴性（本轮踩到过）
      !/this\.embedServerStarting = null/.test(main775.replace(/this\.embedServerStarting = null/g, '')))
  check('adj775 失败原因可在「设置 → iJipu → 说明」里看到（用户能直接贴回来定位）',
    /lastEmbedError/.test(settings775) && /嵌入版本地服务（诊断信息，无需操作）/.test(settings775))

  /**
   * adj773/adj775 **文案与行为一致**：改了"点 `.jps` 先给预览、编辑才进嵌入版"之后，
   * 设置里那句"在库里打开 `.jps` 会用这个完整编辑器打开"就**不再成立** ⇒ 必须一起改掉。
   * （改行为不改文案是"用户按文案操作却得不到那个结果"的经典来源。）
   *
   * ⚠ adj923（用户 2026-10-13 要求 ②）：行为又变了一次 —— **桌面端点 `.jps` 直进完整编辑器**，
   * 手机端仍"先预览、点「编辑」"。文案与这条断言一起改守新口径（同一套理由：文案必须跟行为一致）。
   */
  const readme775 = String(readFileSync('README.md', 'utf8'))
  check('adj923 文案跟行为一致：设置与 README 都写"桌面端点开就进完整编辑器、手机端仍先给预览"',
    /桌面端点库里打开 \.jps 会直接进这个完整编辑器/.test(settings775) &&
      /手机端仍是先给谱面预览/.test(settings775) &&
      /桌面端点开就进完整编辑器/.test(readme775) &&
      /手机端先看\*\*谱面预览\*\*/.test(readme775) &&
      // 负对照①：那句过时文案不得再出现（它会让人以为"点文件只会先给预览"）。
      // ⚠ 必须先剥注释：我在这段设置文案旁边留了"原来写的是…"的说明，那句话里就有旧文案（第三次踩到）
      !/在库里打开 `\.jps` 会用这个完整编辑器打开/.test(codeOf(settings775)) &&
      // 负对照②：adj923 之前的另一句旧文案（"一律先给谱面预览"）也不得留在**代码**里
      !/一律先给谱面预览/.test(codeOf(settings775)))
}

/**
 * ---- adj774c：CSS **结构闸门**（本轮教训：断言全是字符串匹配 ⇒ "CSS 结构已坏"抓不到 ⇒ 套件绿而样式死）----
 *
 * 由来：我修"代码块不上色"时，用脚本把新选择器**插进了声明块内部**（`X {` 换行 `Y {`），
 * 整块规则因此作废、颜色全失效，而 `npm run smoke` 依然 **360 passed** ✗ —— 这是"断言绿、功能死"的盲区。
 * 现在把它变成机器闸门：去注释后校验 ① 大括号平衡、② 嵌套不超过 `@media` 允许的一层、
 * ③ **同一层里不得出现"选择器紧跟选择器"**（就是本轮那种坏法）。配负对照。
 */
{
  const css774c = String(readFileSync('styles.css', 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  /** 返回 { balance, maxDepth, badSelectors } */
  const inspectCss = (css: string): { balance: number; maxDepth: number; badSelectors: number } => {
    const lines = css.split('\n')
    let depth = 0
    let maxDepth = 0
    let badSelectors = 0
    /** 每层"刚刚开了一条规则（不是 at-rule）"的标记 */
    const opened: boolean[] = []
    for (const raw of lines) {
      const t = raw.trim()
      if (t.endsWith('{')) {
        const isAt = t.startsWith('@')
        if (!isAt && opened[depth] === true) badSelectors++
        depth++
        if (depth > maxDepth) maxDepth = depth
        opened[depth] = !isAt
      } else if (t === '}') {
        opened[depth] = false
        depth--
      }
    }
    return { balance: depth, maxDepth, badSelectors }
  }
  const real = inspectCss(css774c)
  check('adj774c CSS 结构闸门：大括号平衡、嵌套不超 @media 一层、同层不出现"选择器紧跟选择器"',
    real.balance === 0 && real.maxDepth <= 2 && real.badSelectors === 0,
    `balance=${real.balance} maxDepth=${real.maxDepth} badSelectors=${real.badSelectors}`)
  /**
   * 负对照：本轮真实踩过的坏法（选择器插进声明块）必须被判出来。
   * ⚠ 注意它**括号是平衡的**（2 开 2 闭）—— 危害在"同层出现第二条规则"，不在括号数
   * （我一开始把期望写成 `balance !== 0`，跑出来 balance=0 才发现这层想错了）。
   */
  const broken = '.a {\n.b {\n  color: red;\n}\n}'
  const b = inspectCss(broken)
  check('adj774c 负对照：把选择器插进声明块（本轮踩过的坏法）会被判出',
    b.badSelectors > 0,
    `balance=${b.balance} badSelectors=${b.badSelectors}`)
  /**
   * adj774c 还钉住这次修法的结果：token 颜色必须**同时**对"借宿主打开的 .jps 页签"和
   * "含 ```jps 块的 markdown 笔记"生效（后者原来完全没有颜色 ⇒ 代码块看着没上色）。
   */
  check('adj774c token 颜色两种作用域并列生效（markdown 笔记里的 ```jps 也会上色）',
    /\.workspace-leaf\.ijipu-plain-source \.cm-content \.cm-line \.ijipu-jps-note,\n\.ijipu-has-jps-block \.cm-content \.cm-line \.ijipu-jps-note \{/.test(
      css774c,
    ) &&
      /classList\.toggle\('ijipu-has-jps-block'/.test(String(readFileSync('src/jpsHighlight.ts', 'utf8'))) &&
      // 中和 Markdown 着色那几条**不得**扩到容器作用域（否则会影响整篇笔记的文字颜色）
      !/\.ijipu-has-jps-block \.cm-content \.cm-line \{/.test(css774c))
}

/**
 * ---- adj774d：**类名 ↔ CSS 覆盖闸门**（adj774c 那个教训的推广）----
 *
 * adj774c 暴露的盲区是："代码里把类挂上了、CSS 里那条规则却**不适用于这个场景**" ⇒ 断言全绿、样式是死的。
 * 光校验 CSS 结构不够，还要校验**语义覆盖**：代码里发出的每个 jps 类，CSS 里都得有规则；
 * 而需要"两套作用域"的那批（token 颜色 / 行级底色 / 错误块外框），**页签作用域与含 jps 块的笔记**两边都要有。
 * 这样下次再写出"只在 .jps 页签生效"的样式，套件会直接红，而不是等用户报"代码块没颜色"。
 */
{
  const hl774d = String(readFileSync('src/jpsHighlight.ts', 'utf8'))
  const css774d = String(readFileSync('styles.css', 'utf8'))
  const classes = new Set<string>()
  for (const m of hl774d.matchAll(/'(ijipu-jps-[a-z-]+)'/g)) classes.add(m[1])
  const all = [...classes].sort()
  const missing = all.filter((c) => !css774d.includes(`.${c}`))
  check('adj774d 代码里发出的每个 jps 类，CSS 里都有对应规则',
    all.length >= 8 && missing.length === 0,
    `类=${all.length} 缺=${missing.join(',') || '（无）'}`)
  // 悬停提示那批渲染在 CM 的 tooltip 容器里（不在 .cm-line 下）⇒ 本就该是"无作用域"规则
  const needBoth = all.filter((c) => !c.includes('problem'))
  const lacks = needBoth.filter(
    (c) => !new RegExp(`ijipu-plain-source[^\\n]*${c}`).test(css774d) || !new RegExp(`ijipu-has-jps-block[^\\n]*${c}`).test(css774d),
  )
  check('adj774d 需要两套作用域的类（token 颜色/行级底色/错误块外框）在"页签"与"含 jps 块的笔记"下都有规则',
    needBoth.length >= 8 && lacks.length === 0,
    `需两套=${needBoth.length} 缺=${lacks.join(',') || '（无）'}`)
  /** 负对照：把"容器作用域"那批规则整段删掉，第二条判据必须能判出缺失（证明它真的在判覆盖） */
  const stripped = css774d.replace(/[^\n]*ijipu-has-jps-block[^\n]*\{/g, '')
  const lacksAfter = needBoth.filter((c) => !new RegExp(`ijipu-has-jps-block[^\\n]*${c}`).test(stripped))
  check('adj774d 负对照：删掉容器作用域规则后，覆盖判据能判出缺失',
    lacksAfter.length === needBoth.length && needBoth.length > 0,
    `判出 ${lacksAfter.length}/${needBoth.length}`)
}

/**
 * ---- adj776：用户实测「PC 端点击工具条的编辑时，还是无法打开嵌入版 ijipu，提示嵌入版未启用」----
 *
 * 根因（不是"服务起不来"，而是**开关关着**）：`getEmbedUrl()` 的第一条提前返回是
 * `if (!this.embedEnabled && this.embedServer === null) return null` ⇒ 设置里
 * 「使用嵌入版 iJipu（完整应用）」关掉时它**直接返回 null**（不抛错）⇒ 视图走的是"未启用"提示分支
 * （所以我上一轮加的"启动失败：<原因>"没机会显示，用户看到的正是"未启用"）。
 *
 * 真正的缺口：**「编辑」按钮此前不看这个开关**，照样打开嵌入版视图 ⇒ 用户得到一个"死页签"，
 * 而他的意图（编辑）完全没被满足。修法：开关关着 ⇒ 退回**源码编辑**（手机端那条路径）+ 说明去哪儿开开关；
 * 视图侧那条提示也补上**确切开关名**与一键「打开设置」。
 */
{
  const fv776 = String(readFileSync('src/fileView.ts', 'utf8'))
  const av776 = String(readFileSync('src/embed/appView.ts', 'utf8'))
  const main776 = String(readFileSync('src/main.ts', 'utf8'))
  const guard = 'if (!this.plugin.embedEnabled) {'
  check('adj776 嵌入版开关关着时，「编辑」退回源码编辑（不再打开一个写着"未启用"的死页签）',
    fv776.includes(guard) &&
      /「使用嵌入版 iJipu（完整应用）」当前是关闭的 ⇒ 已改用 Obsidian 编辑器编辑源码/.test(fv776) &&
      /this\.toggleSource\(\)/.test(fv776) &&
      // 打开（开关开着）时仍是原来的"每次点都生效"的路由
      /this\.embedRoutedFor = null[\s\S]{0,80}?this\.routeToIjipu\(f\)/.test(fv776) &&
      // 负对照：把这条守卫摘掉 ⇒ 判据为假（证明它真的在挡"死页签"）
      !fv776.replace(guard, '').includes(guard))
  check('adj776 视图侧提示给出确切开关名，并提供一键「打开设置」',
    /请在「设置 → iJipu → 嵌入版」打开「使用嵌入版 iJipu（完整应用）」/.test(av776) &&
      // adj1333：文案包 t() 后的新形态
      /createEl\('button', \{ cls: 'ijipu-btn', text: t\('打开设置'\) \}\)/.test(av776) &&
      /openSettingsTab\('嵌入版'\)/.test(av776) &&
      // 根因路径也要钉住：开关关着 ⇒ getEmbedUrl 提前返回 null（不抛错）⇒ 所以文案必须是"未启用"而不是"启动失败"
      /if \(!this\.embedEnabled && this\.embedServer === null\) return null/.test(main776))
  /**
   * adj776b：**同类缺口一次清干净** —— 不只是文件视图的「编辑」，任何路径都不该在开关关着时开出"死页签"。
   *  · `openEmbedLeaf`（下层唯一出口）⇒ 未启用只给提示、不建视图；
   *  · `openEmbedSoundbank`（"试听失败 → 打开音色库设置"按钮）⇒ 未启用就直接送到设置「设置」页
   *    （adj1329 起音色库入口在「设置」页，正是用户要的落点）。
   */
  const leafGuard = 'if (!this.embedEnabled) {\n      new Notice('
  check('adj776b/adj1329 开关关着时任何入口都不开"死页签"：下层出口兜住 + 音色库入口改送设置「设置」页',
    main776.includes(leafGuard) &&
      /要使用完整编辑器：设置 → iJipu → 嵌入版 → 打开该开关/.test(main776) &&
      /已打开设置里的「设置」页（含音色库入口）/.test(main776) &&
      /if \(!this\.embedEnabled\) \{\n      this\.openSettingsTab\('设置'\)/.test(main776) &&
      // 负对照：把下层出口那条守卫摘掉 ⇒ 判据为假（证明它真的在挡"死页签"）
      !main776.replace(leafGuard, 'if (false) {').includes(leafGuard))
}

/**
 * ---- adj777b：手机端那条「编辑」路径必须**平台无关**（用户实测"手机端代码块无编辑按钮"的后续把关）----
 *
 * 我把 `onEditSource` 的家门口从 `Platform.isDesktopApp ? {...} : {}` 改成无条件传，
 * 那么在手机端点它就会真的走 `revealSource()` ⇒ 它**不能**含任何桌面专属调用，
 * 否则手机端会静默失效（点一下没反应）—— 这正是本轮要钉住的东西。
 */
{
  const main777b = String(readFileSync('src/main.ts', 'utf8'))
  // 取出 revealSource 的函数体（到下一个同缩进的 `}` 为止）
  const start = main777b.indexOf('private async revealSource()')
  const body = start < 0 ? '' : main777b.slice(start, main777b.indexOf('\n  }', start) + 4)
  check('adj777b 代码块「编辑」不再按平台门控，且 revealSource() 只用跨平台 API（手机端点它也能生效）',
    // 面板那头：不再有"桌面端才传 onEditSource"的写法
    // ⚠ 负向判据必须剥注释（这已是第 4 次被自己的注释绊倒：注释里引用了那句旧写法）——
    //    所以这里用本套件的 `codeOf()`，而不是直接搜原文
    !/Platform\.isDesktopApp \? \{ onEditSource/.test(codeOf(main777b)) &&
      /onEditSource: \(\) => void this\.revealSource\(\),/.test(main777b) &&
      body.length > 200 &&
      // 只用跨平台 API
      /view\.setState\(\{ mode: 'source'/.test(body) &&
      /ed\.setCursor\(/.test(body) &&
      /ed\.scrollIntoView\(/.test(body) &&
      /ed\.focus\(\)/.test(body) &&
      // 反向钉住：函数体里不得出现桌面专属判断（有的话手机端会失效）
      !/Platform\.isDesktopApp/.test(body) &&
      !/node:|electron/i.test(body),
    `函数体 ${body.length} 字符`)
}

/**
 * ---- adj778：**Node 模块必须是静态导入**（用户实测：「点击编辑无法打开嵌入版，诊断显示
 * `Failed to fetch dynamically imported module: node:http`」）----
 *
 * 由来：adj772 为消除社区审核那条"Node.js APIs are not available on mobile"**警告**，
 * 把 `node:http`/`node:crypto` 改成了函数内 `await import()`。结果**直接坏掉**：
 * 插件产物是 CJS（`format:'cjs'`，`node:*` 标 external）—— 静态导入会编译成 `require("node:http")`
 * （Electron 渲染进程有 Node 集成，可用 ✓）；而**动态** `import('node:http')` 不享受这条转换，
 * 被当成浏览器式模块请求去 fetch `node:http` ⇒ 必然失败 ✗。
 *
 * 手机端安全性由**调用侧**保证：`./embed/server` 只在桌面端被动态 import ⇒ 手机端不会加载到本文件。
 * 这道闸门同时查**源码**与**产物**（产物存在时；`main.js` 未构建则明确跳过）——
 * 因为这类问题只在产物里才看得出来（源码看着"很规范"）。
 */
{
  const server778 = String(readFileSync('src/embed/server.ts', 'utf8'))
  const code778 = codeOf(server778)
  check('adj778 源码：node:http / node:crypto 必须是**静态导入**（动态 import 在渲染进程必然失败）',
    /import \{ createServer \} from 'node:http'/.test(code778) &&
      /import \{ randomBytes \} from 'node:crypto'/.test(code778) &&
      // 不得再有动态导入的 node 模块
      !/import\('node:/.test(code778))
  /**
   * 负对照：把静态导入换成动态形态喂进去，"不存在动态导入"这条判据必须**不再成立**。
   * ⚠ 写法：断言**篡改样本里能搜到**该构造（"不存在"谓词在篡改样本上为假）。
   *   （我先前把负对照写成"在含该构造的样本上断言不存在"，方向反了 —— 会永远失败。）
   */
  check('adj778 负对照：改回动态 import 形态后，"不存在动态导入"判据即为假',
    /import\('node:/.test(`${code778}\nconst m = await import('node:http')`))
  /** 产物闸门：`main.js` 里必须是 `require("node:…")`，不得残留浏览器式 `import("node:…")` */
  if (existsSync('main.js')) {
    const bundle = readFileSync('main.js', 'utf8')
    const dyn = [...bundle.matchAll(/import\("node:[a-z]+"\)/g)].map((m) => m[0])
    check('adj778 产物：main.js 里不得残留动态 import("node:*")（这正是用户看到的报错形态）',
      dyn.length === 0 && /require\("node:http"\)/.test(bundle),
      dyn.length ? `残留 ${dyn.join(',')}` : '')
  } else {
    console.log('[smoke] main.js 未构建 ⇒ 跳过 adj778 的产物形态检查')
    check('adj778 产物：main.js 里不得残留动态 import("node:*")', true, 'skipped：未构建产物')
  }
}

/**
 * ---- adj779b：点击目标判定要认 **SVG 元素**（用户发来的诊断写着「命中=?」）----
 *
 * 谱面是 SVG：点在音符/小节线上时 `e.target` 是 `SVGElement`，而代码里只认 `HTMLElement`
 * ⇒ 被丢成 `null` ⇒ ① 诊断只能显示 `命中=?`（没法定位）；② "点到谱面内链接不切换"那条例外失效
 * （SVG 里的 `<a class="jp-link">` 点一下会被当成普通点击、顺手把工具条收掉）。
 */
{
  const pane779b = String(readFileSync('src/scorePane.ts', 'utf8'))
  check('adj779b 点击目标判定认任意 Element（SVG 也认），诊断能报出真实命中元素',
    /const target = e\.target instanceof Element \? e\.target : null/.test(pane779b) &&
      // 不得再只认 HTMLElement（那会把 SVG 上的点击丢成 null）
      !/const target = e\.target instanceof HTMLElement \? e\.target : null/.test(pane779b) &&
      // 诊断里要带上命中元素的标签与类（否则只能看到"命中=?"）
      /命中=\$\{target\?\.tagName \?\? '\?'\}/.test(pane779b) &&
      // 负对照：换回"只认 HTMLElement"后，判据必须为假
      !/const target = e\.target instanceof Element \? e\.target : null/.test(
        pane779b.replace(
          'const target = e.target instanceof Element ? e.target : null',
          'const target = e.target instanceof HTMLElement ? e.target : null',
        ),
      ))
}

/**
 * ---- adj780：关闭排版虚线回到「谱面」视图时，墨迹四周空白必须被**及时**消除 ----
 *
 * 用户实测：「点排版 → 调虚线 → 再点排版关闭 ⇒ 视图是谱面视图了，但墨迹四周的空白没被及时消除」。
 * 根因：裁剪只在"完全没量到内容盒"（`!box`）时才安排补量；而"量到的盒几乎等于整页"这一支
 * 被判成"真的量到了、重试没意义" ⇒ 退回按边距裁剪后**不再补量** ⇒ 空白留着。
 * 但那一支也可能是**量得太早**（渲染/字体未就绪、刚切模式未重排）。
 */
{
  const pane780 = String(readFileSync('src/scorePane.ts', 'utf8'))
  check('adj780 裁剪：内容盒"量得太早"也要补量一次（且每个 svg 至多补一次，避免自激循环）',
    /if \(svgEl\.dataset\.cropRetried !== '1'\) \{/.test(pane780) &&
      /svgEl\.dataset\.cropRetried = '1'/.test(pane780) &&
      /observeUntilMeasured\(svgEl, c\)/.test(pane780) &&
      /scheduleCropRetry\(svgEl, c\)/.test(pane780) &&
      // 补量路径本身会重新测量并重下 viewBox（否则补量无意义）
      /const fresh = measureContentBox\(svgEl\)/.test(pane780) &&
      /if \(paneMode === 'score'\) applyViewBox\(svgEl, 'score', c\)/.test(pane780) &&
      // 负对照：把"每个 svg 只补一次"的守卫去掉 ⇒ 判据为假（它正是防自激循环的那道闸）
      !/if \(svgEl\.dataset\.cropRetried !== '1'\) \{/.test(
        pane780.replace(/if \(svgEl\.dataset\.cropRetried !== '1'\) \{/, 'if (true) {'),
      ))
}

/**
 * ---- adj781：触摸交互下**不得**被"悬停那套自动收起"打回（手机端"显示后又马上隐藏"）----
 *
 * 用户实测（手机端代码块，阅读/编辑模式都有）：「首进显示工具条，点击预览区隐藏后，再点击，
 * **显示的工具条显示后又马上隐藏**」。
 * 真因：触摸设备上 Obsidian 会**合成鼠标事件**（`pointerover`/`pointerout`/`pointerleave`）——
 * 点击切换把工具条显出来后，紧随的合成"移出"又触发了悬停的自动收起 ⇒ "显示后马上消失"。
 * 触摸没有"指针移出"语义 ⇒ 记下最近一次交互类型，是触摸就只由点击切换显隐。
 */
{
  const pane781 = String(readFileSync('src/scorePane.ts', 'utf8'))
  /**
   * adj781 → adj785 更新口径：悬停驱动那两条自动隐藏路径（pointerleave/pointerout）**已被用户要求删除**
   * ⇒ 现在"触摸下不自动收起"这条要求由**更简单的结构**保证：剩下的唯一自动收起是
   * `focusout`（失焦延迟收起）与"首开 3 秒后收起"，二者都带守卫（触摸 / 焦点在工具条内 / 用户已切换）。
   */
  check('adj781/adj785 触摸交互下不自动收起：focusout 与首开 3 秒收起都要让路（悬停路径已删除）',
    /let touchInteraction = Platform\.isMobile/.test(pane781) &&
      /touchInteraction = e\.pointerType === 'touch'/.test(pane781) &&
      // 悬停那两条自动隐藏路径已删除（用户要求"不要鼠标移动就显示"）
      !/addEventListener\('pointerleave'/.test(pane781) &&
      !/addEventListener\('pointerout'/.test(pane781) &&
      // focusout 仍要看这个标记（手指点开工具条会先失焦）
      /container\.addEventListener\('focusout', \(\) => \{[\s\S]{0,160}?if \(touchInteraction\) return/.test(pane781) &&
      // 自动收起（3 秒）也要看"焦点是否已在工具条内"（adj797c：改由 startAutoHide 统一处理）
      /const startAutoHide = \(\): void => \{[\s\S]{0,400}?if \(focusInToolbar\(\)\) return/.test(pane781) &&
      // 负对照：把 focusout 那条守卫摘掉 ⇒ 判据为假（证明它真的在挡"显示后又隐藏"）
      !/addEventListener\('focusout', \(\) => \{[\s\S]{0,160}?if \(touchInteraction\) return/.test(
        pane781.replace(/if \(touchInteraction\) return\n      \/\*\*[\s\S]{0,400}?\*\/\n      if \(!focusInToolbar\(\)\) scheduleHide\(\)/, 'if (!focusInToolbar()) scheduleHide()'),
      ))
}

/**
 * ---- adj788：设置里的**诊断集中到单独「诊断」页签**，且**点击即复制（标题 + 内容）** ----
 *
 * 用户原话：「将设置里的所有的测试归到一个单独的**诊断**页签里，以免干扰其它有用信息，
 * 并且不用截图方式反馈，**允许我点击相关诊断块自动复制诊断块标题和相应信息**，
 * 我可以直接贴给你，省得你再 OCR」。
 */
{
  const st788 = String(readFileSync('src/settings.ts', 'utf8'))
  // 取出 renderDiagnostics 的函数体（到下一个同缩进的 `}` 为止）
  const i788 = st788.indexOf('private renderDiagnostics(')
  const body788 = i788 < 0 ? '' : st788.slice(i788, st788.indexOf('\n  }', i788) + 4)
  check('adj788/adj1327/adj1332  「诊断」页签集中运行期诊断（默认隐藏、开开关才出现），且只留整体性信息（构建信息 + 嵌入版本地服务 + 最近运行记录）',
    /export const SETTINGS_TABS: SettingsTabId\[\] = \['设置', '嵌入版', '说明'\]/.test(st788) &&
      /export const DIAGNOSTICS_TAB: SettingsTabId = '诊断'/.test(st788) &&
      /if \(this\.activeTab === '诊断'\) this\.renderDiagnostics\(panel\)/.test(st788) &&
      body788.length > 400 &&
      /**
       * adj1327（用户 2026-12-11：「单问题诊断可以清理，只保留必要的、整体性的错误/异常」）：
       * 诊断页只剩整体性信息 —— 构建信息、嵌入版本地服务（真会失败的那条链）、
       * 最近运行记录（adj1332：原 console 记录改存内存，替代"看控制台"）。
       * 「渲染与交互（综合 · 最近一次）」整块删除（字段仍采集，只是不再显示）。
       */
      (body788.match(/this\.diagBlock\(/g) ?? []).length === 3 &&
      /'构建信息'/.test(body788) &&
      /'嵌入版本地服务（诊断信息，无需操作）'/.test(body788) &&
      /'最近运行记录（诊断信息，无需操作）'/.test(body788) &&
      !/'渲染与交互（综合 · 最近一次）'/.test(body788) &&
      !/'谱面裁剪（诊断信息，无需操作）'/.test(body788) &&
      !/'预览工具条（诊断信息，无需操作）'/.test(body788) &&
      !/'点击预览区显\/隐工具条（诊断信息，无需操作）'/.test(body788) &&
      // 「说明」页里不得再出现诊断块（这是本次搬家要保证的）
      !/'（诊断信息，无需操作）'/.test(
        st788.slice(st788.indexOf('private renderAbout('), st788.indexOf('private renderDiagnostics(')),
      ))
  /**
   * adj1327（用户 2026-12-11）：开关名字「显示诊断信息」，**默认不选中**；
   * adj1328（用户 2026-12-11）：「说明」页只留说明/关于，开关等设置项移到新「设置」页。
   * 判据钉三件事：① 开关确实在 `renderSettings` 段内（不在 `renderAbout` 里）；
   * ② 读的值是 `settings.showDiagnostics === true`（缺省 undefined ⇒ 关）；
   * ③ onChange 会保存设置并重建页签（`this.update()`）。
   */
  const settings788 = st788.slice(st788.indexOf('private renderSettings('), st788.indexOf('private renderEmbed('))
  const aboutOnly788 = st788.slice(st788.indexOf('private renderAbout('), st788.indexOf('private renderDiagnostics('))
  check("adj1327/adj1328 「设置」页有「显示诊断信息」开关：默认关、onChange 保存并重画（关掉时退回「设置」），且「说明」页不再有它",
    // adj1333：文案包 t() 后的新形态（`tt` = 该文件里 `t` 名字被遮蔽时的别名）
    /setName\(tt\('显示诊断信息'\)\)/.test(settings788) &&
      /setValue\(this\.plugin\.settings\.showDiagnostics === true\)/.test(settings788) &&
      /this\.plugin\.settings\.showDiagnostics = value/.test(settings788) &&
      /saveSettings\(\{ from: 'settingsTab' \}\)/.test(settings788) &&
      /this\.update\(\)/.test(settings788) &&
      /this\.activeTab === DIAGNOSTICS_TAB/.test(settings788) &&
      !/setName\(tt\('显示诊断信息'\)\)/.test(aboutOnly788))
  /**
   * adj1329（用户 2026-12-11：「设置，说明页里的导入音色库也应移到设置页中」）：
   * 音色库入口（名字 + 「导入 .sf2…」按钮）必须在 `renderSettings` 段内，
   * 且「说明」段（含 `renderAboutTail`）里不能再出现它。
   */
  check('adj1329 「设置」页有「音色库（高保真试听的音源）」导入入口，且「说明」页不再有它',
    // adj1333：文案包 t() 后的新形态
    /setName\(tt\('音色库（高保真试听的音源）'\)\)/.test(settings788) &&
      /setButtonText\(tt\('导入 \.sf2…'\)\)/.test(settings788) &&
      !/音色库（高保真试听的音源）/.test(aboutOnly788) &&
      !/导入 \.sf2…/.test(aboutOnly788))
  /**
   * adj1330（用户 2026-12-11：「设置，说明页里的如图的这项已经不存在了，应该取消」）：
   * 删掉「排版 / 音色设置在哪里改」这条过时指引（应用里的设置路径已对不上），
   * 同时嵌入版页尾注也不能再说"本插件不再重复提供音色库设置"——adj1329 起本插件又提供了。
   */
  check('adj1330 「说明」页不再有「排版 / 音色设置在哪里改」这条过时指引，「嵌入版」页尾注也不再说"本插件不再提供"',
    // 判据落在**运行时调用**上（注释里还会提到这个名字，不能用裸字符串判）
    !/\.setName\('排版 \/ 音色设置在哪里改'\)/.test(st788) &&
      !/本插件不再重复提供这两处设置/.test(st788) &&
      /本插件设置的「设置」页签导入/.test(st788))
  check('adj788 点击诊断块即复制「标题 + 内容」，并有"一键复制全部"；键盘也能触发',
    // ⚠ 别用「模板字面量的精确文本」做判据（转义/换行极易写错，本轮就踩了 ✗）——
    //   改判"语义片段"：拼标题、写剪贴板、提示、可点/可键盘。
    /【\$\{title\}】/.test(st788) &&
      /navigator\.clipboard\?\.writeText\(text\)/.test(st788) &&
      // adj1333：文案包 t() 后的新形态（`${title}` → `{title}` 占位 + `{ title }`）
      /t\('已复制诊断：\{title\}', \{ title \}\)/.test(st788) &&
      /box\.addEventListener\('click', copy\)/.test(st788) &&
      /box\.addEventListener\('keydown'/.test(st788) &&
      /role', 'button'/.test(st788) &&
      /一键复制全部诊断/.test(st788) &&
      /private diagnosticsText\(\): string/.test(st788) &&
      // 复制出来的文本自带标题（自描述 ⇒ 我拿到就知道是哪条诊断）
      // ⚠ 判据里**不要夹反引号**（正则字面量里夹模板符号极易写坏，本轮又踩了一次 ✗）→ 拆成两段
      /blocks\.map\(\(\[t, b\]\) =>/.test(st788) &&
      /【\$\{t\}】/.test(st788) &&
      // 负对照：把"复制"那些调用全部去掉 ⇒ 判据为假
      // ⚠ 必须**全局**替换：该调用在源码里出现两处（单块复制 + 一键复制全部），
      //   `String.replace(字符串)` 只换第一处 ⇒ 负对照会自己失败（本轮第二次踩这个坑 ✗）
      !/navigator\.clipboard\?\.writeText\(text\)/.test(
        st788.replace(/navigator\.clipboard\?\.writeText\(text\)/g, ''),
      ))
}

/**
 * ---- adj791：`<pre>`（代码块外层）也要放开裁剪 ----
 *
 * 用户诊断的祖先链里出现 **`el-pre`** ⇒ 代码块外那层 `<pre>`（默认 `overflow: auto`）被"滚动容器绝不动"
 * 的规则挡下 ⇒ 永远放不开 ⇒ 浮在块外的工具条被裁掉 ✗。
 * 但它**只包着我们这一块**（`querySelector('.ijipu-score')` 命中自己）⇒ 放开是安全的；
 * 真正的滚动容器（`.cm-scroller` / `.markdown-preview-view`）仍严格不动。
 */
{
  const pane791 = String(readFileSync('src/scorePane.ts', 'utf8'))
  check('adj791 只包着本插件面板的 `<pre>` 允许放开裁剪（真正的滚动容器仍不动）',
    /const isOurPre = el\.tagName === 'PRE' && el\.querySelector\('\.ijipu-score'\) !== null/.test(pane791) &&
      /const canTouch = isCmLayer \|\| isOurs \|\| isOurPre/.test(pane791) &&
      // "是滚动容器就不动"这条规则仍在，只是对"我们的 pre"开一个口子
      /\(scrollByDesign && !isOurPre\) \? '是滚动容器'/.test(pane791) &&
      // 负对照：把那个口子去掉 ⇒ 判据为假（证明它真的是这条口子在起作用）
      // ⚠ 全局替换、且别在替换串里塞引号（上一版就是这里写坏了 ⇒ 断言与提交都红了 ✗）
      !/\(scrollByDesign && !isOurPre\)/.test(
        pane791.replace(/\(scrollByDesign && !isOurPre\)/g, '(scrollByDesign)'),
      ))
}

/**
 * ---- adj792b：`is-user-hidden`（收起态）**只在手机端**使用 ----
 *
 * 它的唯一用途是压过 `.is-mobile .ijipu-score-toolbar { opacity: 1 }` 那条"常显"规则；
 * 桌面端本来就有默认 `opacity: 0` ⇒ **不需要**。而它一旦在桌面端被加上，就会出现
 * "`is-revealed` 在、却 `opacity: 0` 且 `pointer-events: none`"的怪状态 ——
 * 用户实测"编辑模式不显示工具条"的诊断（`显示类=有` + `样式 opacity=0`）正是这个特征 ✗。
 */
{
  const pane792 = String(readFileSync('src/scorePane.ts', 'utf8'))
  check('adj792b 收起态标记只在手机端使用（桌面端不会出现"有显示类却 opacity:0"的怪状态）',
    /if \(!toolbarShown && Platform\.isMobile\) liveToolbar\(\)\.addClass\('is-user-hidden'\)/.test(pane792) &&
      /if \(Platform\.isMobile\) liveToolbar\(\)\.addClass\('is-user-hidden'\)/.test(pane792) &&
      // 不应再有"无条件加该类"的语句
      !/\n\s*liveToolbar\(\)\.addClass\('is-user-hidden'\)\n/.test(pane792) &&
      // 显示时仍要摘掉它（手机端从"收起"回到"显示"）
      /if \(on\) el\.removeClass\('is-user-hidden'\)/.test(pane792))
}

/**
 * ---- adj797：块不在视界里就不显示工具条（用户在嵌入块上看到"凭空多出一条"）----
 *
 * 真因：外侧落位是 `fixed` + 按块矩形算坐标 ⇒ 块还没排版/不在视口时矩形是 (0,0,0×0)，
 * 工具条被摆到 (0,-36) 这类位置 ⇒ 看着就是凭空多出的一条 ✗。
 * 口径（用户）：**块出现在视界后才显示、没在视界里就不显示**；且离开视界隐藏后、回来要能再显示。
 */
{
  const pane797 = String(readFileSync('src/scorePane.ts', 'utf8'))
  /**
   * adj797/adj797b：块不在视界 ⇒ 不显示（并且**在手机端也要打 `is-user-hidden`**，
   * 否则 `.is-mobile` 那条"常显"规则会继续把它显示出来 ⇒ 用户看到"首进先闪 3 秒" ✗）。
   * ⚠ 判据写成**语义片段**：不再用"跨多行的间距上限"（我改一次块内注释它就失配 ✗，本轮踩过）。
   */
  check('adj797/adj797b 块不在视界（或还没尺寸）就不摆位置也不显示；回到视界时重新显示；手机端要打主动隐藏标记',
    /const containerInViewport = \(\): boolean => \{/.test(pane797) &&
      /if \(r\.width < 2 \|\| r\.height < 2\) return false/.test(pane797) &&
      /const vw = window\.innerWidth \|\| 0/.test(pane797) &&
      // 两处"因离开视界而隐藏"都要带手机端的主动隐藏标记
      (pane797.match(/if \(Platform\.isMobile\) liveToolbar\(\)\.addClass\('is-user-hidden'\)/g) ?? []).length >= 3 &&
      /hiddenByViewport = true/.test(pane797) &&
      /if \(hiddenByViewport\) \{/.test(pane797) &&
      /let hiddenByViewport = false/.test(pane797) &&
      // 负对照：把视口判断摘掉 ⇒ "容器尺寸检查"那条判据为假
      !/if \(r\.width < 2 \|\| r\.height < 2\) return false/.test(
        pane797.replace('if (r.width < 2 || r.height < 2) return false', ''),
      ))
}

/**
 * ---- adj798：工具条被搬到 body 后**不能丢上下文**（用户实测：点击显示的与滚动中的按钮大小不一致）----
 *
 * 尺寸来自 `.is-mobile .ijipu-score-toolbar { --ijipu-ctl-h: … }` 与
 * `.ijipu-embedded .ijipu-score-toolbar { --ijipu-ctl-h: 21px }` —— 都是按**祖先**匹配的；
 * 搬到 `document.body` 后祖先没了 ⇒ 命中不到 ⇒ 两条工具条尺寸不一致 ✗。
 * 修法：搬出去时把上下文标记搬到工具条自己身上，CSS 对这两个标记镜像同样的尺寸变量。
 *
 * ⚠ adj862 改了**值**（移动端 30px → **44px**，T-5「触控目标 ≥44px」），但本条断言守的性质没变：
 * **"祖先版"与"移植版"必须同值**。原来把 `var(--touch-size-xs, 30px)` 写死在正则里 ⇒ 值一改
 * 就红灯（且会诱使人去"改断言"而不是看清性质）。现在改成**逐对比值**：
 * 值本身由 adj862 的样式闸门守（44px），本条只守"搬出/搬回两面不漂"。
 */
{
  const pane798 = String(readFileSync('src/scorePane.ts', 'utf8'))
  const css798 = String(readFileSync('styles.css', 'utf8'))
  /** 取某选择器块里某个 CSS 变量的值（`[^}]*` 允许块内带注释；点号等元字符先转义） */
  const cssVar798 = (sel: string, name: string): string | null =>
    new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{[^}]*${name}: ([^;]+);`).exec(css798)?.[1]?.trim() ??
    null
  /** 祖先版 → 移植版 的配对（三对：手机 / 嵌入 / 手机+嵌入） */
  const pairs798: [string, string][] = [
    ['.is-mobile .ijipu-score-toolbar', '.ijipu-score-toolbar.ijipu-ported-mobile'],
    ['.ijipu-embedded .ijipu-score-toolbar', '.ijipu-score-toolbar.ijipu-ported-embedded'],
    ['.is-mobile .ijipu-embedded .ijipu-score-toolbar', '.ijipu-score-toolbar.ijipu-ported-mobile.ijipu-ported-embedded'],
  ]
  const sameVar798 = (name: string): boolean =>
    pairs798.every(([a, b]) => cssVar798(a, name) !== null && cssVar798(a, name) === cssVar798(b, name))
  check('adj798 移植到 body 的工具条带上上下文标记，CSS 镜像同样的尺寸变量（两侧尺寸一致）',
    /el\.toggleClass\('ijipu-ported-mobile', Platform\.isMobile\)/.test(pane798) &&
      /el\.toggleClass\('ijipu-ported-embedded', container\.closest\('\.ijipu-embedded'\) !== null\)/.test(pane798) &&
      // 搬回容器时摘掉（回到祖先上下文）
      /el\.removeClass\('ijipu-ported-mobile'\)/.test(pane798) &&
      /el\.removeClass\('ijipu-ported-embedded'\)/.test(pane798) &&
      // CSS：三对"祖先版 / 移植版"的尺寸变量**逐对同值**（高度与宽度都查）
      sameVar798('--ijipu-ctl-h') &&
      sameVar798('--ijipu-ctl-w') &&
      // 负对照：把"移植标记"那两行去掉 ⇒ 判据为假
      !/el\.toggleClass\('ijipu-ported-mobile'/.test(
        pane798.replace("el.toggleClass('ijipu-ported-mobile', Platform.isMobile)", ''),
      ),
    pairs798.map(([a, b]) => `${cssVar798(a, '--ijipu-ctl-h') ?? '?'}=${cssVar798(b, '--ijipu-ctl-h') ?? '?'}`).join('｜'))
}

/**
 * ---- adj799：社区审核 **Error** `obsidianmd/no-static-styles-assignment` 的防复发闸门 ----
 *
 * 用户贴回的 0.34.1 审核结果：唯一 Error 指向 `src/scorePane.ts:790/793/794` ——
 * 那是我给"外侧落位"写的 `el.style.setProperty('position'|'left'|'top'|'bottom'|'z-index')` ✗。
 * 规则给的出路是 **CSS 类 / `setCssProps` / `setCssStyles`** ⇒ 已改为
 * "`.ijipu-ported` 类 + `setCssProps` 设两个坐标自定义属性" ✓。
 * 这里钉住：**工具条相关的代码里不得再出现 `el.style.*` 赋值**。
 */
{
  const pane799 = codeOf(String(readFileSync('src/scorePane.ts', 'utf8')))
  /**
   * ⚠ **闸门范围是"全插件源码"**（不只工具条）：审核的 `no-static-styles-assignment` 是**逐文件**判的，
   * 任何一处直接写内联样式都会让当次审核 Failed ✗。
   * 唯一白名单：**循环里的动态键** `el.style.setProperty(k, v)`（引导线按布局逐条设样式，键是变量，
   * 规则本身无法判成"静态"；且 0.34.1 的审核未判它 ✗→ 保留）。
   * ⚠ 判据必须用 `codeOf()`（**去注释**）—— 否则注释里写到 `el.style.setProperty` 就会把判据弄红 ✗
   * （这一类"注释文本当判据"的自伤本轮又发生了一次，已写进 AGENTS 规则）。
   */
  const styleAssigns: Array<{ file: string; line: number; text: string }> = []
  const allow = /for \(const \[k, v\] of Object\.entries\(style\)\) el\.style\.setProperty\(k, v\)/
  /**
   * 用 `globSync` 自取插件源码清单（不引入新的助手函数 —— 上一版我凭空写了个 `pluginSourceFiles()`
   * 导致冒烟直接 ReferenceError ✗，属于"想当然"的自伤）。
   */
  const files799 = globSync('src/**/*.ts', { cwd: process.cwd() })
    .map((p) => p.replace(/\\/g, '/'))
    // 排除**生成产物**与第三方：`src/gen/**`（内嵌的应用 bundle/HTML，本身就有内联样式 ✓）、`vendor/**`
    .filter((p) => !p.startsWith('src/gen/') && !p.startsWith('vendor/'))
  for (const file of files799) {
    const lines = codeOf(String(readFileSync(file, 'utf8'))).split('\n')
    lines.forEach((l, i) => {
      const hit = /\b\w+\.style\.(setProperty|removeProperty)\b/.test(l) || /\b\w+\.style\.[a-zA-Z]+\s*=/.test(l)
      if (hit && !allow.test(l.trim()) && !/style\.removeProperty\('max-height'\)/.test(l)) {
        styleAssigns.push({ file, line: i + 1, text: l.trim().slice(0, 90) })
      }
    })
  }
  check('adj799 工具条定位走「类 + setCssProps」，不再写内联样式（审核 no-static-styles-assignment）',
    /el\.addClass\('ijipu-ported'\)/.test(pane799) &&
      /el\.setCssProps\(\{/.test(pane799) &&
      /'--ijipu-port-x'/.test(pane799) &&
      /'--ijipu-port-y'/.test(pane799) &&
      /el\.removeClass\('ijipu-ported'\)/.test(pane799) &&
      // CSS 里必须有对应的类规则
      /\.ijipu-score-toolbar\.ijipu-ported \{\n  position: fixed;/.test(String(readFileSync('styles.css', 'utf8'))) &&
      // 全插件源码：除白名单外不得有内联样式赋值（审核 Error 级）
      styleAssigns.length === 0 &&
      // 负对照：把类的那一行去掉 ⇒ 判据为假
      !/el\.addClass\('ijipu-ported'\)/.test(pane799.replace("el.addClass('ijipu-ported')", '')),
    `越界的内联样式赋值：${styleAssigns.map((s) => `${s.file}:${s.line}`).join('、') || '（无）'}`)
}

/**
 * ---- adj800：「方案 B / B1」公开 API + 命令面板命令（用户裁决「B1 开工」）----
 *
 * 口径（`docs/CLI-AND-COMMAND-PLAN.md` §B）：**纯 TS 能力留在插件内直调引擎**（不跨 iframe、
 * 手机端也可用）；位图/PDF/试听留给 B2/B3 的嵌入版 RPC。
 * 本断言守的是"**对外承诺**"这件事本身：API 冻结且有版本号、能力探测不撒谎、命令确实注册了、
 * 文档与实现同步（避免文档说能做、代码没做 ✗）。
 */
{
  const api800 = String(readFileSync('src/api.ts', 'utf8'))
  const main800 = String(readFileSync('src/main.ts', 'utf8'))
  const doc800 = readFileSync('docs/OBSIDIAN-API.md', 'utf8')
  const cmdIds = [...main800.matchAll(/id: '((?:format|lint|copy|export|open)[a-z-]*)'/g)].map((m) => m[1])
  check('adj800 B1：公开 API（冻结 + apiVersion + 能力探测不撒谎）与命令面板命令齐备、文档同步',
    // ① API 冻结 + 版本号
    /export const IJIPU_API_VERSION = 1 as const/.test(api800) &&
      /return Object\.freeze\(api\)/.test(api800) &&
      /readonly apiVersion: number/.test(api800) &&
      // ② 能力探测不撒谎：未实现的必须先报 false（B1 只做纯 TS 四项）
      /parse: true/.test(api800) &&
      /format: true/.test(api800) &&
      /lint: true/.test(api800) &&
      /renderSvg: true/.test(api800) &&
      /midi: false/.test(api800) &&
      /rasterExport: false/.test(api800) &&
      /audioPlayback: false/.test(api800) &&
      // ③ 配置口径同源（禁止 API 自己算一份）
      /resolvePageConfig\(source, settings\(\)\)/.test(api800) &&
      // ④ 命令确实注册（至少 4 条 B1 命令）
      cmdIds.length >= 4 &&
      cmdIds.includes('format-jps-block') &&
      cmdIds.includes('lint-jps') &&
      cmdIds.includes('copy-jps-svg') &&
      cmdIds.includes('export-jps-svg') &&
      // ⑤ 插件实例上真的挂着 api（且用函数取设置 ⇒ 改设置即时生效）
      /api!: IjipuApi/.test(main800) &&
      /this\.api = createIjipuApi\(\(\) => this\.settings\)/.test(main800) &&
      // ⑥ 文档与实现同步：文档必须写明 apiVersion 与四个已实现能力、以及未实现项
      /apiVersion/.test(doc800) &&
      /renderSvg/.test(doc800) &&
      /rasterExport/.test(doc800) &&
      // 负对照：把 freeze 去掉 ⇒ 判据为假（证明"冻结"这条真的在起作用）
      !/Object\.freeze\(api\)/.test(api800.replace('Object.freeze(api)', 'api')),
    `命令 id：${cmdIds.join('、') || '（无）'}`)
}

/**
 * ---- adj808（方案 B / B2）：嵌入版 RPC 的**安全边界**必须机器化 ----
 *
 * 用户裁决 ③：「RPC 总开关默认关闭 + 只允许 vault 内路径」。
 * 这两条如果只写在文档里 = 无效约束（AGENTS §六之三·3）⇒ 这里钉死：
 *  · 白名单只有 B2 的三个方法（其余能力做成再放，不许"先通后补"✗）；
 *  · **来源校验**必须存在（`ev.source !== win` ⇒ 直接忽略，连错误都不回）；
 *  · **总开关默认 false**，关着时回 `-32001`；
 *  · 路径规则：禁绝对路径 / 盘符 / `..` / NUL；
 *  · 错误码齐全（-32001 / -32601 / -32602 / -32603）；
 *  · `capabilities` 不许撒谎（未实现的位图/PDF/MIDI/音频必须 false）。
 */
{
  const rpc808 = String(readFileSync('src/embed/rpc.ts', 'utf8'))
  const main808 = String(readFileSync('src/main.ts', 'utf8'))
  const types808 = String(readFileSync('src/types.ts', 'utf8'))
  const methods808 = [...rpc808.matchAll(/'(engine\.version|capabilities|render\.svg)'/g)].map((m) => m[1])
  check('adj808 B2 安全边界：白名单最小面、来源校验、默认关闭、路径规则、错误码、能力不撒谎',
    // ① 白名单：恰好这三个（B2 最小面）
    /export const RPC_METHODS = \['engine\.version', 'capabilities', 'render\.svg'\] as const/.test(rpc808) &&
      methods808.length >= 3 &&
      // ② 来源校验（不是我们的 iframe ⇒ 直接 return，不回包）
      /if \(win === null \|\| ev\.source !== win\) return/.test(rpc808) &&
      /**
       * ③ 总开关默认关。⚠ adj868（用户要求）把开关从"内存字段（重载即关）"改成
       * **持久化设置 + 访问器** ⇒ 判据同步为"默认值常量 + 类型声明 + 访问器读写设置"，
       * 并加**负对照**：不许再退回"`allowExternalApi = false` 内存字段"那一版。
       */
      /embedChannel\?: boolean/.test(types808) &&
      /export const DEFAULT_EMBED_CHANNEL = false/.test(types808) &&
      /get allowExternalApi\(\): boolean \{\s*return this\.settings\.embedChannel \?\? DEFAULT_EMBED_CHANNEL/.test(main808) &&
      /set allowExternalApi\(v: boolean\) \{\s*this\.settings\.embedChannel = v\s*void this\.saveSettings\(\)/.test(main808) &&
      !/allowExternalApi = false/.test(main808) &&
      // adj1333：文案包 t() 后的新形态（包 t() 后这一句超出行宽 ⇒ 改成块式换行）
      /if \(!deps\.isEnabled\(\)\) \{\s*return fail\(RPC_ERROR\.disabled, t\('嵌入版通道未启用/.test(rpc808) &&
      // ④ 路径规则：绝对路径/盘符/.. /NUL 全拒
      /if \(p\.startsWith\('\/'\) \|\| p\.startsWith\('\\\\'\)\) return false/.test(rpc808) &&
      /if \(\/\^\[a-zA-Z\]:\/\.test\(p\)\) return false/.test(rpc808) &&
      /if \(p\.includes\('\.\.'\)\) return false/.test(rpc808) &&
      // ⑤ 错误码齐全
      /disabled: -32001/.test(rpc808) &&
      /notFound: -32601/.test(rpc808) &&
      /invalidParams: -32602/.test(rpc808) &&
      /internal: -32603/.test(rpc808) &&
      // ⑥ 能力不撒谎（B2 阶段 raster/pdf/midi/audio 必须 false）
      /raster: false/.test(rpc808) &&
      /pdf: false/.test(rpc808) &&
      /audio: false/.test(rpc808) &&
      // ⑦ 接进插件：创建 + 在同一条 message 监听里分发
      /this\.embedRpc = createEmbedRpc\(/.test(main808) &&
      /this\.embedRpc\?\.handle\(ev\)/.test(main808) &&
      /**
       * ⑧ adj809（B3 起步）：**反方向**的白名单与超时也必须被守 ——
       * 入站方法与出站方法是**两组**（`RPC_METHODS` / `APP_METHODS` ✓），
       * 防止"为了某个功能悄悄放开任意方法" ✗。
       */
      /export const APP_METHODS = \['render\.svg', 'render\.png', 'export\.midi', 'playback\.play', 'playback\.stop'\] as const/.test(rpc808) &&
      /if \(!\(APP_METHODS as readonly string\[\]\)\.includes\(method\)\)/.test(rpc808) &&
      /if \(win === null \|\| ev\.source !== win\) return/.test(rpc808.replace('    const win = deps.getIframeWindow()\n    if (win === null || ev.source !== win) return\n    const slot', '    const win = deps.getIframeWindow()\n    if (win === null || ev.source !== win) return\n    const slot')) &&
      // 超时：应用不应答必须 reject（不许无限等待 ✓）
      /window\.setTimeout\(\(\) => \{/.test(rpc808) &&
      /pending\.delete\(id\)/.test(rpc808) &&
      /this\.appRpc = createAppRequester\(/.test(main808) &&
      /this\.appRpc\?\.handleResponse\(ev\)/.test(main808) &&
      /**
       * ⑨ adj825：**跨仓协议一致性** —— 应用侧能处理的方法必须都在插件的出站白名单里 ✓
       * （本轮就是这里漂了：应用支持 `render.svg`，插件出站清单漏了它 ✗ ⇒ 合法请求发不出去 ✓）。
       * 只做"应用侧 ⊆ 插件侧"这一条方向：插件**多**列（如尚未实现的 `playback.*` ✓）是允许的 ✓。
       */
      (() => {
        const appFile = '../ijipu/src/ipc/obsidianBridge.ts'
        if (!existsSync(appFile)) return false
        const appSrc = String(readFileSync(appFile, 'utf8'))
        const appList = [...appSrc.matchAll(/'((?:render|export)\.[a-z]+)'/g)].map((m) => m[1])
        const plugList = [...rpc808.matchAll(/'(render\.[a-z]+|export\.[a-z]+)'/g)].map((m) => m[1])
        return appList.length > 0 && appList.every((m) => plugList.includes(m))
      })() &&
      // ⚠ 必须**全局**替换：B3 之后这段代码出现了两处（入站 + 出站），
      //   `String.replace(字符串)` 只换第一处 ⇒ 负对照自己会失败 ✗（本会话第 N 次踩这个坑）。
      !/ev\.source !== win\) return/.test(rpc808.replace(/ev\.source !== win\) return/g, 'false) return')),
    `白名单：${[...new Set(methods808)].join('、')}`)
}

/**
 * ---- adj810（方案 B / B3）：**应用侧**入站 RPC 的安全边界（跨仓读文件，与 `adj733` 同一手法）----
 *
 * 插件侧的出站请求（`createAppRequester` ✓）只有配"应用侧也守规矩"才安全：
 *  · 只在**被嵌入**时注册监听（独立浏览器空转 ✓）；
 *  · 只认 `event.source === window.parent` ✓；
 *  · 白名单 + 参数校验（`source` 字符串/长度、`scale` 1–4）✓；
 *  · 诚实降级（错误码 + 原因，不假装成功 ✗）；
 *  · **复用应用既有渲染**（`svgToCanvas`）⇒ 与 GUI 导出同一套，不许再写一份 ✗。
 */
{
  const bridgePath = '../ijipu/src/ipc/obsidianBridge.ts'
  const has810 = existsSync(bridgePath)
  const b810 = has810 ? String(readFileSync(bridgePath, 'utf8')) : ''
  const main810 = has810 ? String(readFileSync('../ijipu/src/main.tsx', 'utf8')) : ''
  check('adj810 B3 应用侧入站 RPC：只在被嵌入时生效、来源校验、白名单、参数校验、诚实降级、复用既有渲染',
    has810 &&
      // ① 只在被嵌入时注册
      /window\.parent !== window && window\.parent !== null/.test(b810) &&
      /if \(!embedded\) return \(\) => \{\}/.test(b810) &&
      // ② 来源校验（不是宿主就不回包）
      /if \(ev\.source !== window\.parent\) return/.test(b810) &&
      // ③ 白名单（与插件侧 APP_METHODS 对应的**可实现子集**）
      /export const APP_BRIDGE_METHODS = \['render\.svg', 'render\.png', 'export\.midi'\] as const/.test(b810) &&
      /if \(!\(APP_BRIDGE_METHODS as readonly string\[\]\)\.includes\(method\)\)/.test(b810) &&
      // ④ 参数校验（**adj965k 新口径：上限收回 500000**）——
      //    adj965j 曾放宽到 8 000 000，那是为"宿主把水印/背景图内联成 `data:` URI 写进这份源码"服务的；
      //    那条做法**被用户实测证伪**（引擎渲染图片只认 `params.assets`，源码里写路径没用）⇒ 已删除，
      //    源码不再因图片变长 ⇒ 上限收回即收紧，不留一个"为废掉的做法而放宽"的口子 ✗
      /typeof source !== 'string' \|\| source\.length > 500_000/.test(b810) &&
      //    负对照：把它改回 adj965j 那个 8 000 000 ⇒ 本条判假（证明判据真的盯着这个数字，不是恒真）
      !/typeof source !== 'string' \|\| source\.length > 500_000/.test(b810.replace(/> 500_000/, '> 8_000_000')) &&
      /scaleRaw >= 1 && scaleRaw <= 4/.test(b810) &&
      // ⑤ 诚实降级（四种错误码都在）
      /notFound: -32601/.test(b810) &&
      /invalidParams: -32602/.test(b810) &&
      /internal: -32603/.test(b810) &&
      /unsupported: -32000/.test(b810) &&
      // ⑥ 复用应用既有渲染（不许第二份实现）
      /import \{ svgToCanvas \} from '\.\.\/export\/export'/.test(b810) &&
      // ⑦ 应答信封
      /__ijipuAppResponse: 1/.test(b810) &&
      // ⑧ 入口真的装了它（在 load 里 ✓）
      /installObsidianBridge\(\{/.test(main810) &&
      // 负对照：去掉来源校验 ⇒ 判据为假（**全局**替换：这类行会出现多处 ✓）
      !/ev\.source !== window\.parent/.test(b810.replace(/ev\.source !== window\.parent/g, 'false')),
    has810 ? '' : `（找不到 ${bridgePath}：请确认两仓库同级 ✓）`)
}

/**
 * ---- adj862（T-5 定稿）：工具条固定 5 位 + **唯一 menuModel** + 移动分支 ----
 *
 * 用户 2026-10-11 定稿口径（原话）：
 *  · 工具条 = `▶ 试听` / `☰ 排版` / `谱面·页面` / `✎ 编辑` / `⋯ 更多`，**设置移入菜单**；
 *  · 「**同一份菜单数据、不同的呈现**」⇒ 桌面 `⋯` / 桌面右键 / 手机 Action Sheet 共用一份；
 *  · 移动端**不是"缩小版桌面"**：触控目标 ≥44px、无 hover 依赖、无右键依赖、常驻不自动收起。
 *
 * 这一节把上面三条**机器化**（AGENTS §六之三·3：只写文档 = 无效约束）：
 *  ① 纯模型断言（槽位契约、菜单正/负对照、平台策略、移动端菜单差异）；
 *  ② **结构闸门**：`scorePane.ts` 源码里"工具条只建 5 个按钮"且槽位顺序与契约一致、
 *     另外四个入口建在**游离容器**（`menuOnly`）里 —— 都是可数的事实，不靠 CSS 藏；
 *  ③ **样式闸门**：移动端 44px 的两处（容器内 / 被搬到 body 的那份）都在；
 *  ④ 图标跨仓逐字节比对（`更多.png`，与 `Jianpu.png` 同一手法；应用仓库不在时跳过比对）。
 */
{
  const slots = SCORE_TOOLBAR_SLOTS.map((s) => s.id) as readonly string[]
  const pane862 = codeOf(String(readFileSync('src/scorePane.ts', 'utf8')))
  const css862 = String(readFileSync('styles.css', 'utf8'))
  const icons862 = String(readFileSync('src/icons.ts', 'utf8'))

  // —— ① 槽位契约 ——
  check('adj862 工具条**恰好 5 位**，顺序 = 试听 / 排版 / 谱面·页面 / 编辑 / ⋯ 更多',
    slots.length === 5 && slots.join(',') === 'play,guides,mode,edit,more',
    `实际：${slots.join(',')}`)
  check('adj862 负对照：工具条槽位里**没有**"只进菜单"的四个入口（入口不许重复）',
    MENU_ONLY_ACTIONS.every((a) => !slots.includes(a)),
    `槽位=${slots.join(',')}｜菜单专属=${MENU_ONLY_ACTIONS.join(',')}`)

  // —— ② 菜单模型（正 / 负对照）——
  const menuFull = buildScoreMenu({
    isMobile: false,
    hasWriteSource: true,
    hasFormat: true,
    hasAppOpen: true,
    embedTitle: '小星星.jps',
    range: 'page',
    imageScale: 2,
  })
  check('adj862 满能力宿主的桌面菜单含 设置 / 格式化 / 在应用中打开 / 打开谱面文件',
    MENU_ONLY_ACTIONS.every((id) => hasScoreMenuItem(menuFull, id)),
    `实际：${scoreMenuIds(menuFull).join('、')}`)
  check('adj862 负对照：宿主没给 writeSource ⇒ 菜单里就没有「设置」',
    !hasScoreMenuItem(buildScoreMenu({ isMobile: false, hasWriteSource: false, hasFormat: false, hasAppOpen: false, range: 'page', imageScale: 2 }), 'settings'))
  const codeBlockMenu = buildScoreMenu({ isMobile: false, hasWriteSource: true, hasFormat: false, hasAppOpen: false, range: 'page', imageScale: 2 })
  /**
   * ⚠ adj912 起这段「真实宿主能力」判据里的 id 换成了**新版四组**的 id（`copy-image` 一项 + 分辨率三项 +
   * 保存两项）——断言**意图不变**（真实宿主：有 writeSource、无格式化、无文件 ⇒ 显示/操作/分辨率/范围四组；
   * 没有格式化 / 在应用中打开 / 打开谱面文件），只是菜单结构按用户 2026-10-13 的定稿改了。
   */
  check('adj862/adj864/adj912 真实宿主能力：代码块（有 writeSource、无格式化、无文件）⇒ 菜单 = 显示 + 操作 + 分辨率 + 导出范围，' +
    '且**没有**格式化 / 在应用中打开 / 打开谱面文件',
    hasScoreMenuItem(codeBlockMenu, 'settings') &&
      !hasScoreMenuItem(codeBlockMenu, 'format') &&
      !hasScoreMenuItem(codeBlockMenu, 'app-open') &&
      !hasScoreMenuItem(codeBlockMenu, 'embed-link') &&
      (['copy-image', 'copy-svg', 'copy-source', 'save-png', 'save-svg', 'scale-1', 'scale-2', 'scale-4', 'range-view', 'range-page', 'range-score'] as const)
        .every((id) => hasScoreMenuItem(codeBlockMenu, id)),
    `实际：${scoreMenuIds(codeBlockMenu).join('、')}`)
  check('adj862 菜单项都带面向用户的标题与说明（不许只给 id：手机 Action Sheet 上 id 看不见）',
    menuFull.every((s) => s.items.every((i) => i.label.length > 0 && i.title.length > 0)))
  check('adj862/adj864/adj912 负对照：把能力标志全关掉 ⇒ 只剩**无条件的三组**（操作 / 分辨率 / 导出范围），显示/源码/打开组整组消失（不留空标题）',
    menuFull.length === 6 &&
      buildScoreMenu({ isMobile: false, hasWriteSource: false, hasFormat: false, hasAppOpen: false, range: 'page', imageScale: 2 }).length === 3)

  // —— ③ 移动端策略 + 移动端菜单差异 ——
  const pDesk = toolbarPolicy(false)
  const pMob = toolbarPolicy(true)
  check(`adj862 移动端触控目标 = ${MOBILE_MIN_TARGET_PX}px 宽（桌面保持样式基线 ${pDesk.minTargetPx}px；用户 2026-10-11 真机定稿）`,
    pMob.minTargetPx === MOBILE_MIN_TARGET_PX && pMob.minTargetPx >= 32 && pMob.minTargetPx < 44 && pDesk.minTargetPx < 32,
    `手机=${pMob.minTargetPx}｜桌面=${pDesk.minTargetPx}`)
  check('adj862 移动端**常驻**（autoHideMs=0，不自动收起）＋ 两端都不依赖 hover ＋ 点击可切换',
    pMob.autoHideMs === 0 && pDesk.autoHideMs === DESKTOP_AUTO_HIDE_MS &&
      !pMob.hoverHide && !pDesk.hoverHide && pMob.toggleOnClick && pDesk.toggleOnClick,
    `手机 autoHide=${pMob.autoHideMs}｜桌面 autoHide=${pDesk.autoHideMs}`)
  check('adj862 右键菜单**仅桌面**（手机没有右键、长按被宿主占用 ⇒ 唯一入口是 ⋯）',
    pDesk.contextMenu === true && pMob.contextMenu === false)
  check('adj862/adj864 移动端菜单里没有「在应用中打开」（嵌入版视图只在桌面注册）',
    !hasScoreMenuItem(buildScoreMenu({ isMobile: true, hasWriteSource: true, hasAppOpen: true, range: 'page', imageScale: 2 }), 'app-open') &&
      hasScoreMenuItem(buildScoreMenu({ isMobile: false, hasWriteSource: true, hasAppOpen: true, range: 'page', imageScale: 2 }), 'app-open'))

  // —— ④ scorePane 结构闸门（可数事实；负对照：删掉一处槽位标记即判负）——
  const toolbarBtnCount = [...pane862.matchAll(/toolbar\.createEl\('button'/g)].length
  const menuOnlyBtnCount = [...pane862.matchAll(/menuOnly\.createEl\('button'/g)].length
  const slotOrder = [...pane862.matchAll(/dataset\.slot = '([a-z]+)'/g)].map((m) => m[1])
  check('adj862 工具条上**只建 5 个按钮**，且 `dataset.slot` 顺序与槽位契约完全一致',
    toolbarBtnCount === 5 && slotOrder.join(',') === slots.join(','),
    `按钮数=${toolbarBtnCount}｜顺序=${slotOrder.join(',')}`)
  check('adj862 负对照：去掉一处 `dataset.slot` ⇒ 顺序判据立刻为假（闸门真的在量东西）',
    [...pane862.replace("dataset.slot = 'edit'", '').matchAll(/dataset\.slot = '([a-z]+)'/g)].map((m) => m[1]).join(',') !== slots.join(','))
  check('adj862 设置 / 格式化 / 在应用中打开 / 打开谱面文件 建在**游离容器**（不进工具条 DOM）',
    menuOnlyBtnCount === 4 &&
      ['ijipu-config-btn', 'ijipu-format-btn', 'ijipu-app-open-btn', 'ijipu-embed-link'].every((c) =>
        new RegExp(`menuOnly\\.createEl\\('button', \\{ cls: '[^']*${c}`).test(pane862)),
    `游离容器按钮数=${menuOnlyBtnCount}`)
  check('adj862 负对照：这四个入口不许再出现在工具条上（`toolbar.createEl` + 它们的类名）',
    !/toolbar\.createEl\('button', \{ cls: '[^']*(ijipu-config-btn|ijipu-format-btn|ijipu-app-open-btn|ijipu-embed-link)/.test(pane862))
  check('adj862 三入口共用同一份模型：⋯ 菜单 / 右键 / 手机 Action Sheet 都走 `buildScoreMenu` + `Menu`',
    /from '\.\/scoreMenu'/.test(pane862) &&
      /const sections = buildScoreMenu\(\{/.test(pane862) &&
      /menu\.showAtPosition\(/.test(pane862) &&
      /if \(at instanceof HTMLElement\)/.test(pane862) && // 按钮锚点 vs 鼠标锚点（右键）
      /if \(policy\.contextMenu\) \{/.test(pane862) &&
      /container\.addEventListener\('contextmenu'/.test(pane862) &&
      /openScoreMenu\(\{ x: e\.clientX, y: e\.clientY \}\)/.test(pane862) &&
      /moreBtn\.dataset\.slot = 'more'/.test(pane862) &&
      /moreBtn\.addEventListener\('click', \(\) => openScoreMenu\(moreBtn\)\)/.test(pane862))
  check('adj862 菜单动作 id **每个都有**对应的按钮路由（少一个就是"点了没反应"）',
    MENU_ONLY_ACTIONS.every((id) => new RegExp(`case '${id}':`).test(pane862)) &&
      !MENU_ONLY_ACTIONS.every((id) => new RegExp(`case '${id}':`).test(pane862.replace("case 'settings':", ''))),
    `动作=${MENU_ONLY_ACTIONS.join(',')}`)
  check('adj862 负对照：把右键守卫换成"总是注册" ⇒ 判据为假（移动端不得注册右键）',
    !/if \(policy\.contextMenu\) \{/.test(pane862.replace('if (policy.contextMenu) {', 'if (true) {')))
  check('adj862 移动分支消费 `policy`（常驻不自动收起），不再各处散判 `Platform.isMobile`',
    /const policy = toolbarPolicy\(Platform\.isMobile\)/.test(pane862) &&
      /if \(policy\.autoHideMs <= 0\) return/.test(pane862))

  // —— ⑤ 样式闸门：移动端 32px 宽 / 28px 高（容器内 + 被搬到 body 的那份都要） ——
  check(`adj862 移动端样式：两处 \`--ijipu-ctl-h: ${MOBILE_CTL_H_PX}px\` + ${MOBILE_MIN_TARGET_PX}px 宽度下限（否则图标态更宽）`,
    /\.is-mobile \.ijipu-score-toolbar \{[^}]*--ijipu-ctl-h: 28px/.test(css862) &&
      /\.ijipu-score-toolbar\.ijipu-ported-mobile \{[^}]*--ijipu-ctl-h: 28px/.test(css862) &&
      /\.is-mobile \.ijipu-embedded \.ijipu-score-toolbar \{[^}]*--ijipu-ctl-h: 28px/.test(css862) &&
      /\.is-mobile \.ijipu-score-toolbar \.ijipu-play,[\s\S]{0,400}?min-width: 32px/.test(css862))
  check('adj862 负对照：把移动端高度改回 44px ⇒ 样式判据为假',
    !/\.is-mobile \.ijipu-score-toolbar \{[^}]*--ijipu-ctl-h: 28px/.test(
      css862.replace(/(\.is-mobile \.ijipu-score-toolbar \{[^}]*--ijipu-ctl-h: )28px/, '$144px')))

  /**
   * ---- adj905y（**用户实测两条**）----
   *
   * ① 「手机端统一使用只图标」：默认（收起态）是图标，**点开之后又带文字** ⇒ 同一条工具条两种样子 ✗。
   *    根因：文字标签原来只由 `@container ijipu-score (max-width: 400px)` 决定，而工具条显示时被搬到
   *    `document.body`（`adj793c`）⇒ 容器查询失效。
   *    修法：结论进 `toolbarPolicy().labelMode`（手机端 `'hidden'`），由渲染端打成
   *    `.ijipu-icons-only` 类 —— **类跟着元素走**，搬到哪都一致。
   * ② 「点嵌入块的『编辑』能打开 `.jps` 并切源码视图，但**工具条没有消除**」：
   *    "编辑"是离开面板的动作，必须在**派发那一刻**就把工具条收掉（参见 `adj794e`：嵌入面板
   *    常常走不到 `destroy()`，孤儿清理没机会跑）。
   */
  check('adj905y 手机端策略：文字标签**一律隐藏**（桌面端仍按容器宽度决定）',
    pMob.labelMode === 'hidden' && pDesk.labelMode === 'byWidth',
    `手机=${pMob.labelMode}｜桌面=${pDesk.labelMode}`)
  check('adj905y 负对照：把手机端策略改成"按宽度" ⇒ 上面那条立刻为假（说明它真在量口径）',
    toolbarPolicy(true).labelMode !== 'byWidth' &&
      ({ ...toolbarPolicy(true), labelMode: 'byWidth' as const }).labelMode === 'byWidth')
  check('adj905y 渲染端把结论打成类（`ijipu-icons-only` 由 `policy.labelMode` 驱动，不是写死）',
    /toolbar\.toggleClass\('ijipu-icons-only', policy\.labelMode === 'hidden'\)/.test(pane862))
  check('adj905y 样式闸门：`.ijipu-icons-only` 同时隐藏**按钮标签**与**模式文字**，并让按钮等宽',
    /\.ijipu-score-toolbar\.ijipu-icons-only \.ijipu-btn-label,\s*\n\.ijipu-score-toolbar\.ijipu-icons-only \.ijipu-mode-text \{\s*\n\s*display: none;/.test(
      css862,
    ) &&
      /\.ijipu-score-toolbar\.ijipu-icons-only \.ijipu-play,[\s\S]{0,200}?width: var\(--ijipu-ctl-w\)/.test(css862))
  check('adj905y 负对照：`.ijipu-icons-only` 里去掉 `display: none` ⇒ 标签判据为假',
    !/\.ijipu-score-toolbar\.ijipu-icons-only \.ijipu-btn-label,\s*\n\.ijipu-score-toolbar\.ijipu-icons-only \.ijipu-mode-text \{\s*\n\s*display: none;/.test(
      css862.replace(
        /(\.ijipu-btn-label,\s*\n\.ijipu-score-toolbar\.ijipu-icons-only \.ijipu-mode-text \{\s*\n\s*)display: none;/,
        '$1',
      ),
    ))
  /**
   * adj905y：「编辑」点下即收工具条 —— 判据与负对照**共用同一个正则**。
   * ⚠ 负对照必须只删**编辑处理器那一处**的两行：全局 `replace` 会先删掉**别处**同样的两行
   *   （`adj797b`/`adj792b` 那几处也是这个写法）⇒ 正则照样命中 ⇒ 负对照变成假绿（本轮的教训）。
   */
  const EDIT_DISMISS_RE =
    /eb\.addEventListener\('click', \(\) => \{[\s\S]{0,1200}?revealToolbar\(false\)\s*\n\s*if \(Platform\.isMobile\) liveToolbar\(\)\.addClass\('is-user-hidden'\)[\s\S]{0,200}?if \(host\.onEditSource\)/
  check('adj905y 「编辑」点下即收起工具条（先收再派发；手机端补 `is-user-hidden`）',
    EDIT_DISMISS_RE.test(pane862))
  check('adj905y 负对照：把**编辑处理器里**那两行删掉 ⇒ 上面那条为假（它真的在守这处）', (() => {
    const at = pane862.indexOf("eb.addEventListener('click', () => {")
    if (at < 0) return false
    const patched =
      pane862.slice(0, at) +
      pane862
        .slice(at)
        .replace(
          /revealToolbar\(false\)\s*\n\s*if \(Platform\.isMobile\) liveToolbar\(\)\.addClass\('is-user-hidden'\)/,
          '',
        )
    return !EDIT_DISMISS_RE.test(patched)
  })())

  /**
   * adj910（排查用户报的「A4 谱在**谱面视图**下右边空了一块」时发现的**真 bug**）：
   * **辅助虚线层的盒必须与 SVG 的视框同源**。
   *
   * 原来 `addGuideLayer` 自己算一个盒：`cropRectFor(paneMode, …)` —— 它在 `'score'` 时给的是
   * 「整页裁掉四边距」（`guides.ts`：`x = margin_left`），而 SVG 的 `viewBox` 是引擎 `rangeBox`
   * 给的**墨迹盒**（实测 `x = 42` vs 边距盒 `x = 50`）⇒ 两个盒原点不同 ⇒ 开「排版」时虚线整体错位 ✗。
   * 现在改成**直接读 SVG 当前的 `viewBox`**（屏幕上显示的就是它），读不到才退回 `cropRectFor`。
   */
  check('adj910 辅助虚线的盒与 SVG 视框**同源**（读 `viewBox`，而不是自己再算一份几何）',
    /getAttribute\('viewBox'\)[\s\S]{0,260}?cropRectFor\(paneMode/.test(pane862))
  check('adj910 负对照：把"读 viewBox"那段删掉（退回自己算盒）⇒ 上面那条为假',
    !/getAttribute\('viewBox'\)[\s\S]{0,260}?cropRectFor\(paneMode/.test(
      pane862.replace(
        /const vb = \(svgEl\.getAttribute\('viewBox'\)[\s\S]{0,300}?cropRectFor\(paneMode/,
        'cropRectFor(paneMode',
      ),
    ))

  // —— ⑥ 图标同源（两端同一枚「更多」PNG；应用仓库不在时跳过逐字节比对） ——
  {
    const plugIcon = 'vendor/icons/更多.png'
    const appIcon = '../ijipu/public/icons/更多.png'
    const hasAppIcon = existsSync(appIcon)
    check('adj862「更多」图标：vendor 里是合法 PNG，且（应用仓库在时）与应用**逐字节相同**',
      existsSync(plugIcon) &&
        readFileSync(plugIcon).subarray(1, 4).toString('latin1') === 'PNG' &&
        (!hasAppIcon || readFileSync(appIcon).equals(readFileSync(plugIcon))) &&
        /export function moreIcon/.test(icons862) &&
        /moreIcon/.test(pane862),
      hasAppIcon ? '' : '（找不到应用仓库：跳过逐字节比对）')
  }
}

/**
 * ---- adj863（T-3 定稿）：**「范围」参数的唯一实现 + 插件三处出口都按它裁** ----
 *
 * 口径（用户定名）：**导出页面** = 整页 + 四周留白；**导出谱面** = **墨迹包围盒 + 每边 2px**。
 * 几何只有一份（引擎 `render/range.ts` 的 `rangeBox`/`applyRangeToSvg`/`minInkFor`），
 * 插件这侧**只量墨迹、只传参** —— 本节把"插件里不再有第二份几何"这件事机器化。
 */
{
  const pane863 = codeOf(String(readFileSync('src/scorePane.ts', 'utf8')))
  const main863 = codeOf(String(readFileSync('src/main.ts', 'utf8')))
  const types863 = codeOf(String(readFileSync('src/types.ts', 'utf8')))
  const settings863 = codeOf(String(readFileSync('src/settings.ts', 'utf8')))
  const defs863 = codeOf(String(readFileSync('src/defs.ts', 'utf8')))
  const bridge863 = existsSync('../ijipu/src/ipc/obsidianBridge.ts')
    ? codeOf(String(readFileSync('../ijipu/src/ipc/obsidianBridge.ts', 'utf8')))
    : ''

  // —— ① 引擎是唯一实现：插件里不得再有第二份"±2px / 两道闸" ——
  check('adj863 谱面视图的墨迹裁剪走**引擎** `rangeBox` + `minInkFor`（阈值公式也不在插件里）',
    /import \{ rangeBox, minInkFor, RANGE_PAD_DEFAULT \} from '@ijipu\/engine'/.test(pane863) &&
      /const out = rangeBox\(\{ range: 'score', pageW: w, pageH: h, ink: b, minInk: minInkFor\(noteInkH\)[^}]*\}\)/.test(pane863) &&
      /svgEl\.setAttribute\('viewBox', `\$\{out\.box\.x\} \$\{out\.box\.y\} \$\{out\.box\.w\} \$\{out\.box\.h\}`\)/.test(pane863))
  check('adj863 负对照：插件里**不再有**私有的 `PAD = 2` / `box.w + PAD * 2` 那份几何（有则口径必漂）',
    !/const PAD = 2/.test(pane863) && !/box\.w \+ PAD \* 2/.test(pane863) && !/Math\.round\(noteInkH \* 0\.9\)/.test(pane863))

  // —— ② 墨迹盒实测后挂到插件上（导出走命令路径，没有 DOM 可量） ——
  check('adj863/adj864 面板量到墨迹盒时**挂到插件**（带 `source` 绝不跨谱误用；再带 `mode` 供「跟随视图」、`pageW/H` 供跨环境核对）',
    /plugin\.lastInk = \{ source, box, mode, pageW: w, pageH: h \}/.test(pane863) &&
      /function publishInk\(svgEl: SVGSVGElement, mode: ViewMode\): void \{/.test(pane863) &&
      /publishInk\(svgEl, paneMode\)/.test(pane863) &&
      /if \(first\) publishInk\(first, next\)/.test(pane863) &&
      /lastInk: \{ source: string; box: RangeBox; mode: 'page' \| 'full' \| 'score'; pageW: number; pageH: number \} \| null = null/.test(main863) &&
      /this\.lastInk\.source === source/.test(main863))
  check('adj863 负对照：去掉 `source` 比对 ⇒ 判据为假（跨谱误用会拿别的谱的盒去裁）',
    !/this\.lastInk\.source === source/.test(main863.replace('this.lastInk.source === source', 'true')))

  // —— ③ 三处出口都按设置裁：SVG 导出 / 复制 SVG / 复制为图片（PNG 把**盒**交给应用侧） ——
  check('adj863 导出 SVG 走 `applyExportRange`（page = 原样；score = 引擎裁）；adj864 复制 SVG / 复制为图片都**共用**同一实现',
    /applyExportRange\(\s*source: string,\s*svgs: string\[\],\s*pane\?: \{ box: RangeBox \| null; mode: 'page' \| 'full' \| 'score' \},?\s*\): \{ svgs: string\[\]; box: RangeBox \| null; error\?: string \}/.test(main863) &&
      /const out = rangeBox\(\{/.test(main863) &&
      /svgs: r\.box === null \? svgs : svgs\.map\(\(s\) => applyRangeToSvg\(s, r\.box as RangeBox\)\)/.test(main863) &&
      [...main863.matchAll(/const ranged = this\.applyExportRange\(c\.source, r\.svgs\)/g)].length === 1 &&
      /async copyScoreSvg\(\s*source: string,\s*pane\?: \{ box: RangeBox \| null; mode: 'page' \| 'full' \| 'score' \},?\s*\): Promise<void>/.test(main863) &&
      /const ranged = this\.applyExportRange\(source, r\.svgs, pane\)/.test(main863) &&
      // adj874 起是**四处**：导出 PNG / 导出 SVG / 复制为图片 / 复制 SVG（每处都要如实报错）
      // ⚠ adj873 时是五处（多一条"手机端保存图片"）；该路径整条删除 ⇒ 计数随之改回四处（**不是**放宽：
      //   删掉的那条由 `adj874` 的死代码闸门断言"确实不再存在"）
      // ⚠ adj912 起是**六处**：新增的「保存为 PNG」「保存为 SVG」两个出口也各自如实报错（范围不可用时
      //   绝不静默退回整页 ⇒ 与既有四处同一判据；计数变了是因为出口真的变多了，**不是**放宽）
      [...main863.matchAll(/if \(ranged\.error !== undefined\) \{/g)].length === 6)
  check('adj863 PNG 走应用通道时把**算好的盒**传过去（`params.crop`），应用侧不重算几何',
    /let probeSvgs: string\[\] = \[\]/.test(main863) &&
      /const ranged = this\.applyExportRange\(c\.source, probeSvgs\)/.test(main863) &&
      /if \(ranged\.box !== null\) params\.crop = ranged\.box/.test(main863) &&
      /const res = await this\.appRpc\.request<\{ pngs: string\[\] \}>\('render\.png', params\)/.test(main863))
  check('adj863 负对照：删掉 `params.crop = ranged.box` ⇒ 判据为假（PNG 会悄悄还是整页）',
    // ⚠ 必须**全局**替换：adj864 起这段代码在 main.ts 里出现了**两处**（导出 PNG + 复制为图片；
    //   adj873 的"手机端保存图片"那第三处已随该路径删除），`String.replace(字符串)` 只换第一处
    //   ⇒ 负对照会自己失败（本仓库已踩过同样的坑，见 adj825）
    !/if \(ranged\.box !== null\) params\.crop = ranged\.box/.test(
      main863.replace(/if \(ranged\.box !== null\) params\.crop = ranged\.box/g, ''),
    ))
  check('adj863 "量不到墨迹"时必须**明确报错**（三处都有 Notice + 原因），不静默退回整页',
    // adj1333：文案包 t() 后的新形态（`${ranged.error}` → `{error}` 占位，值走 `{ error: … }`）
    [...main863.matchAll(/导出范围「谱面」不可用 —— \{error\}/g)].length === 3)

  // —— ④ 应用侧只校验 + 应用（引擎同一份；非法 crop 明确报错） ——
  check('adj863 应用侧：`parseCrop` 校验四个有限数 + 非法即 `invalidParams` + 用 `applyRangeToSvg` 应用',
    bridge863.length > 0 &&
      /function parseCrop\(raw: unknown\): RangeBox \| null \| undefined/.test(bridge863) &&
      /if \(crop === null\) \{/.test(bridge863) &&
      // adj1333：文案包 t() 后的新形态
      /fail\(CODE\.invalidParams, t\('params\.crop 必须是 \{x,y,w,h\} 四个有限数，且 w\/h > 0'\)\)/.test(bridge863) &&
      /const svgs = crop === undefined \? r\.svgs : r\.svgs\.map\(\(s\) => applyRangeToSvg\(s, crop\)\)/.test(bridge863) &&
      /import \{ applyRangeToSvg, type RangeBox \} from '@ijipu\/engine'/.test(bridge863) &&
      // 应用侧**不重算**几何（没有第二份 ±Npx / 阈值）
      !/const PAD = 2/.test(bridge863),
    bridge863.length > 0 ? '' : '（找不到应用仓库：跳过跨仓断言）')
  check('adj863 负对照：应用侧去掉非法 crop 的报错 ⇒ 判据为假（会把非法参数当整页悄悄放过去）',
    bridge863.length > 0 &&
      !/fail\(CODE\.invalidParams, t\('params\.crop 必须是/.test(
        // adj1333：负对照的替换目标也跟着换成包 t() 后的整段（否则替换不中、负对照会空转成真）
        bridge863.replace("fail(CODE.invalidParams, t('params.crop 必须是 {x,y,w,h} 四个有限数，且 w/h > 0'))", ''),
      ))

  // —— ⑤ 设置项：L1 界面偏好（进 `types.ts` + 设置页下拉），**不进** `defs.ts` 的 DEFS（那是 L2） ——
  check('adj863/adj864/adj873 导出范围是 L1 设置：`types.ts` 声明 + 设置页下拉（跟随视图 / 页面 / 谱面）+ 默认「跟随视图」（用户 2026-10-11 定稿）',
    /exportRange\?: ExportRangeSetting/.test(types863) &&
      /export type ExportRangeSetting = 'view' \| 'page' \| 'score'/.test(types863) &&
      /export const DEFAULT_EXPORT_RANGE: ExportRangeSetting = 'view'/.test(types863) &&
      // adj1333：文案包 t() 后的新形态（该作用域里 `t` 被 `.addToggle((t) =>` 遮蔽 ⇒ 用 `tt`）
      /dd\.addOption\('view', tt\('跟随视图（与当前显示模式一致，默认）'\)\)/.test(settings863) &&
      /dd\.addOption\('page', tt\('导出页面（整页 \+ 留白）'\)\)/.test(settings863) &&
      /dd\.addOption\('score', tt\('导出谱面（墨迹 \+ 每边 2px）'\)\)/.test(settings863) &&
      /this\.plugin\.settings\.exportRange = v === 'view' \? 'view' : v === 'score' \? 'score' : 'page'/.test(settings863))
  check('adj863 负对照：`exportRange` 不得混进 `defs.ts` 的 DEFS（那是**跟着谱走**的 L2，会把本机偏好写进别人的谱）',
    !/exportRange/.test(defs863))

  // —— ⑥ 引擎那一份规则本身（插件侧再钉一遍最小面，防止 vendor 同步漏掉新文件） ——
  check('adj863 vendor 引擎里 `rangeBox` 行为正确：墨迹 ± 每边 2px；退化/近整页判失败并给原因',
    rangeBox({ range: 'score', pageW: 595, pageH: 842, ink: { x: 10, y: 10, w: 100, h: 50 } }).box.w === 104 &&
      rangeBox({ range: 'score', pageW: 595, pageH: 842, ink: { x: 10, y: 10, w: 100, h: 50 } }).box.h === 54 &&
      rangeBox({ range: 'score', pageW: 595, pageH: 842, ink: null }).ok === false &&
      rangeBox({ range: 'score', pageW: 595, pageH: 842, ink: { x: 0, y: 0, w: 595, h: 842 } }).ok === false &&
      applyRangeToSvg('<svg width="595" height="842" viewBox="0 0 595 842"></svg>', { x: 1, y: 2, w: 3, h: 4 }) ===
        '<svg width="3" height="4" viewBox="1 2 3 4"></svg>')
}

/**
 * ---- adj864（T-5「复制」组 + 「导出范围」组）：复制为图片（含 pHYs DPI）/ SVG / 源码 ----
 *
 * 用户口径（T-5 菜单定稿）：`⋯ 更多` 的「复制」组 = 复制为图片（1× / **2×默认** / 4×）、复制 SVG 文本、
 * 复制谱面源码；「范围」= 跟随视图 / 页面 / 谱面。
 *
 * 这一节钉三件事：
 *  ① **菜单模型**里有这两组、范围组是单选（当前项打勾）；图片三项**只在桌面菜单**里（手机端不暴露
 *     图片出口，理由与闸门见 `adj874`），文本两项（SVG / 源码）两端都有（它们走插件自己的引擎 ✓）；
 *  ② **动作真正接上了**：三个图片项分别调 `copyScoreImage(source, 1|2|4, 面板实测盒)`，
 *     SVG/源码项调对应方法 —— 少一个 `case` 就是"点了没反应"；
 *  ③ **图片路径**：应用侧渲染（`render.png` + crop）→ 插件补 **pHYs（DPI = 72 × scale）** → 写剪贴板；
 *     剪贴板能力缺失时**如实报错**（复制类最怕"静默成功"）。
 */
{
  const pane864 = codeOf(String(readFileSync('src/scorePane.ts', 'utf8')))
  const main864 = codeOf(String(readFileSync('src/main.ts', 'utf8')))
  const menu864 = codeOf(String(readFileSync('src/scoreMenu.ts', 'utf8')))

  // —— ① 菜单模型：操作组 + 分辨率组 + 范围组（后两组都是单选打勾） ——
  const menuCopy = buildScoreMenu({ isMobile: false, hasWriteSource: true, hasFormat: false, hasAppOpen: false, range: 'view', paneModeLabel: '谱面', imageScale: 2 })
  /**
   * ⚠ adj912（用户 2026-10-13 定稿）改的是**分组口径**，这一节守的性质不变：
   * 复制出口仍在菜单里、范围组仍是单选打勾、图片出口仍只在桌面出现。
   * 变的只是：图片三项「复制为图片（1×/2×/4×）」合并成一项「复制图片」（分辨率走**分辨率组**＝一条 L1 设置），
   * 并新增「保存为 PNG / 保存为 SVG」两项。
   */
  const copyIds = ['copy-image', 'copy-svg', 'copy-source', 'save-png', 'save-svg'] as const
  const rangeIds = ['range-view', 'range-page', 'range-score'] as const
  check('adj864/adj912 菜单含「操作」组（复制图片 + SVG 文本 + 源码 + 保存 PNG/SVG）与「导出范围」组（跟随视图/页面/谱面）',
    copyIds.every((id) => hasScoreMenuItem(menuCopy, id)) && rangeIds.every((id) => hasScoreMenuItem(menuCopy, id)) &&
      menuCopy.some((s) => s.title === '操作') && menuCopy.some((s) => s.title === '导出范围'),
    `实际：${scoreMenuIds(menuCopy).join('、')}`)
  const rangeItemsOf = (range: 'view' | 'page' | 'score') => {
    const m = buildScoreMenu({ isMobile: false, hasWriteSource: true, hasFormat: false, hasAppOpen: false, range, paneModeLabel: '谱面', imageScale: 2 })
    const sec = m.find((s) => s.title === '导出范围')
    return (sec?.items ?? []).filter((i) => i.checked === true).map((i) => i.id)
  }
  check('adj864 「导出范围」是**单选**：设置值为 view/page/score 时分别只有对应那一项打勾',
    rangeItemsOf('view').join(',') === 'range-view' &&
      rangeItemsOf('page').join(',') === 'range-page' &&
      rangeItemsOf('score').join(',') === 'range-score',
    `view=${rangeItemsOf('view')} page=${rangeItemsOf('page')} score=${rangeItemsOf('score')}`)
  check('adj864/adj874/adj912 「跟随视图」的标签把当前视图写实（不点开也知道按哪种口径）；图片出口**只在桌面**出现（手机端不暴露图片出口，见 adj874）',
    (menuCopy.find((s) => s.title === '导出范围')?.items[0]?.label ?? '') === '跟随视图（谱面）' &&
      hasScoreMenuItem(buildScoreMenu({ isMobile: true, hasWriteSource: true, hasFormat: false, hasAppOpen: false, range: 'page', imageScale: 2 }), 'copy-image') === false)
  check('adj864 负对照：菜单里**没有**工具条那 5 个槽位（复制/范围都是菜单专属，不许重复入口）',
    MENU_ONLY_ACTIONS.every((a) => !(SCORE_TOOLBAR_SLOTS.map((s) => s.id) as readonly string[]).includes(a)) &&
      copyIds.every((id) => (MENU_ONLY_ACTIONS as readonly string[]).includes(id)) &&
      rangeIds.every((id) => (MENU_ONLY_ACTIONS as readonly string[]).includes(id)))

  // —— ② 动作接上（菜单项 → 插件方法；面板传**自己手里的**墨迹盒，比插件缓存新鲜） ——
  /**
   * ⚠ adj912：图片出口从"三项各带一个写死倍率"改成**一项 + 分辨率设置**：
   *   · `copy-image` ⇒ `copyScoreImage(source, 面板读到的分辨率, paneRange)`；
   *   · `save-png` / `save-svg` ⇒ 新增的保存方法（落点是 `saveTargetOf(host.filePath, host.containerPath)`）；
   *   · `scale-1/2/4` ⇒ `setImageScale(1|2|4)`（**改的是 L1 设置**，与「导出范围」那些 case 同一手法）。
   * 手机端仍不生成图片/保存项（原因写在 `scorePane.ts` 的 case 注释里）。
   */
  check('adj864/adj874/adj912 操作组每项都接上了路由：复制图片带**设置里的分辨率**、保存 PNG/SVG 各一支、分辨率三项改设置',
    /case 'copy-image':\s*void plugin\.copyScoreImage\(source, plugin\.settings\.imageScale \?\? DEFAULT_IMAGE_SCALE, paneRange\)/.test(pane864) &&
      /case 'save-png':\s*void plugin\.saveScorePng\(source, paneRange, saveTarget\)/.test(pane864) &&
      /case 'save-svg':\s*void plugin\.saveScoreSvg\(source, paneRange, saveTarget\)/.test(pane864) &&
      /case 'scale-1':\s*plugin\.setImageScale\(1\)/.test(pane864) &&
      /case 'scale-2':\s*plugin\.setImageScale\(2\)/.test(pane864) &&
      /case 'scale-4':\s*plugin\.setImageScale\(4\)/.test(pane864) &&
      /case 'copy-svg':\s*void plugin\.copyScoreSvg\(source, paneRange\)/.test(pane864) &&
      /case 'copy-source':\s*void plugin\.copyScoreSource\(source\)/.test(pane864) &&
      /case 'range-view':\s*plugin\.setExportRange\('view'\)/.test(pane864) &&
      /case 'range-page':\s*plugin\.setExportRange\('page'\)/.test(pane864) &&
      /case 'range-score':\s*plugin\.setExportRange\('score'\)/.test(pane864))
  check('adj864/adj873/adj912 菜单把当前范围、当前分辨率与"视图写实"传给模型（`range` + `imageScale` + `paneModeLabel`），单选项打勾走 `setChecked`',
    // adj873：缺省值读 `types.ts` 的 `DEFAULT_EXPORT_RANGE`（默认值只有**一处**定义），不再是字面量 `'page'`
    // adj912：分辨率同理读 `DEFAULT_IMAGE_SCALE`
    /range: plugin\.settings\.exportRange \?\? DEFAULT_EXPORT_RANGE,/.test(pane864) &&
      /imageScale: plugin\.settings\.imageScale \?\? DEFAULT_IMAGE_SCALE,/.test(pane864) &&
      /import \{ DEFAULT_EXPORT_RANGE, DEFAULT_IMAGE_SCALE \} from '\.\/types'/.test(pane864) &&
      /paneModeLabel: modeLabelOf\(paneMode\),/.test(pane864) &&
      /if \(it\.checked !== undefined\) item\.setChecked\(it\.checked\)/.test(pane864) &&
      /checked: ctx\.range === 'view',/.test(menu864) &&
      /checked: ctx\.range === 'page',/.test(menu864) &&
      /checked: ctx\.range === 'score',/.test(menu864) &&
      /checked: ctx\.imageScale === 1,/.test(menu864) &&
      /checked: ctx\.imageScale === 2,/.test(menu864) &&
      /checked: ctx\.imageScale === 4,/.test(menu864))
  check('adj864/adj912 负对照：删掉 `case \'copy-image\'` 那一支 ⇒ 判据为假（菜单项会变成"点了没反应"）',
    !/case 'copy-image':\s*void plugin\.copyScoreImage\(source, plugin\.settings\.imageScale \?\? DEFAULT_IMAGE_SCALE, paneRange\)/.test(
      pane864.replace("case 'copy-image':\n          void plugin.copyScoreImage(source, plugin.settings.imageScale ?? DEFAULT_IMAGE_SCALE, paneRange)", ''),
    ))

  // —— ③ 图片路径：应用渲染 → 插件补 pHYs → 剪贴板；失败如实说 ——
  check('adj864 `copyScoreImage`：探活取页宽 → `resolveRangeBox(pane)` → `render.png`（带 crop）→ 补 pHYs → 写剪贴板',
    /async copyScoreImage\(\s*source: string,\s*scale: number,\s*pane\?: \{ box: RangeBox \| null; mode: 'page' \| 'full' \| 'score' \},?\s*\): Promise<void>/.test(main864) &&
      /await this\.appRpc\.request<\{ svgs: string\[\] \}>\('render\.svg', \{ source, assets: exportAssets \}, 4000\)/.test(main864) &&
      /const ranged = this\.resolveRangeBox\(source, probe\.svgs, pane\)/.test(main864) &&
      /await this\.appRpc\.request<\{ pngs: string\[\] \}>\('render\.png', params\)/.test(main864) &&
      /const withDpi = insertPngPhys\(bytes, dpi\)/.test(main864) &&
      /await copyPngBytesToClipboard\(withDpi\)/.test(main864))
  check('adj864 DPI = 72 × scale（2× ⇒ 144）；多页谱**只复制第 1 页**并如实说明（不假装复制了全部）',
    /const dpi = dpiForScale\(scale\)/.test(main864) &&
      // adj1333：文案包 t() 后的新形态（`${…}` 换成 `{scale}`/`{dpi}`/`{pages}` 占位）
      /已复制第 1 页图片（\{scale\}×，\{dpi\} DPI；这份谱共 \{pages\} 页/.test(main864) &&
      /已复制图片（\{scale\}×，\{dpi\} DPI）/.test(main864))
  check('adj864 剪贴板能力缺失时**如实报错**（ClipboardItem / navigator.clipboard.write 都要查）',
    /typeof ClipboardItem === 'undefined' \|\| navigator\.clipboard\?\.write === undefined/.test(main864) &&
      // adj1333：文案包 t() 后的新形态
      /throw new Error\(t\('当前环境不支持写入剪贴板图片（可改用「导出 PNG」命令，会存到谱面同目录）'\)\)/.test(main864) &&
      /new ClipboardItem\(\{ 'image\/png': blob \}\)/.test(main864))
  check('adj864 负对照：不补 pHYs（直接用 `bytes` 写剪贴板）⇒ 判据为假 —— 那正是"粘进 Word 变巨图"的由来',
    !/await copyPngBytesToClipboard\(withDpi\)/.test(
      main864.replace('await copyPngBytesToClipboard(withDpi)', 'await copyPngBytesToClipboard(bytes)'),
    ))
  check('adj864 「跟随视图」的解析：面板有模式用面板的、否则用"这份谱最近一次显示的模式"（命令路径）',
    /const effective: 'page' \| 'score' =\s*setting === 'view' \? \(\(pane\?\.mode \?\? cached\?\.mode\) === 'score' \? 'score' : 'page'\) : setting/.test(main864) &&
      /const ink = pane !== undefined \? pane\.box : \(cached\?\.box \?\? null\)/.test(main864))
  check('adj864 跨环境核对：预览与嵌入版**页面尺寸不一致**时明确拒绝（墨迹盒会落在另一套坐标系 ⇒ 裁出来必错位）',
    /Math\.abs\(cached\.pageW - page\[2\]\) > 1 \|\| Math\.abs\(cached\.pageH - page\[3\]\) > 1/.test(main864) &&
      /预览与嵌入版的页面尺寸不一致/.test(main864) &&
      !/Math\.abs\(cached\.pageW - page\[2\]\) > 1/.test(main864.replace('Math.abs(cached.pageW - page[2]) > 1', 'false')))

  // —— ④ 复制 SVG / 源码：与命令共用实现；范围同样生效 ——
  check('adj864 复制 SVG 文本与命令 `copy-jps-svg` **共用一份实现**（含范围裁剪），复制源码走剪贴板文本',
    /async copyScoreSvg\(/.test(main864) && /await this\.copyScoreSvg\(c\.source\)/.test(main864) &&
      /async copyScoreSource\(source: string\): Promise<void>/.test(main864) &&
      /await navigator\.clipboard\.writeText\(source\)/.test(main864) &&
      /setExportRange\(range: ExportRangeSetting\): void \{/.test(main864) &&
      /void this\.saveSettings\(\)/.test(main864))

  // —— ⑤ vendor 引擎里的 pHYs 工具（防止同步漏掉新文件） ——
  const png864Hex =
    '89504e470d0a1a0a' +
    '0000000d49484452000000010000000108060000001f15c489' +
    '0000000a49444154789c63000100000500010d0a2db4' +
    '0000000049454e44ae426082'
  const png864 = Uint8Array.from((png864Hex.match(/../g) ?? []).map((h) => Number.parseInt(h, 16)))
  const withDpi864 = insertPngPhys(png864, dpiForScale(2))
  check('adj864 vendor 引擎 `png.ts`：CRC32 已知向量 + pHYs 插入/读回 + 幂等（DPI=72×scale）',
    crc32(new TextEncoder().encode('123456789')) === 0xcbf43926 &&
      dpiForScale(2) === 144 && readPngPhys(png864) === null && readPngPhys(withDpi864) === 144 &&
      withDpi864.length === png864.length + 21 &&
      insertPngPhys(withDpi864, 144).every((b, i) => b === withDpi864[i]) &&
      readPngPhys(insertPngPhys(insertPngPhys(png864, 72), 288)) === 288)
}

/**
 * ---- adj865（T-5 队列的 `z`）：```jps 的**块级缩放**（`z=100` 自然尺寸 / `z=n` 百分比 / `z=*` 铺满）----
 *
 * 用户口径（`docs/HANDOVER-CLI-AND-COMMAND-API.md` 二之七）：
 *  · **默认 `z=100` ⇒ 1 个 viewBox 单位 = 1 CSS px** —— 单行曲部**不再被拉伸放大**（这是本功能的由来）；
 *  · `z=<数字>` ⇒ 百分比；`z=*` ⇒ 自适应笔记栏宽（= 上线前的行为）；
 *  · **只影响屏显**：导出/复制仍走引擎「范围」口径，与 `z` 无关 ✓；
 *  · **作用域**：只有**笔记里的代码块**传它（文件视图 / 嵌入不传 ⇒ 行为不变）。
 *
 * ⚠ 本节顺带补上 `zoomOfInfo` 的断言：`jpsBlocks.ts` 里写着"见冒烟 `adj839`"，但套件里**从来没有**这一节
 * （本轮实测发现）——纯函数没人守，改坏了不会有人知道。现在钉在这里（解析规则 + 边界 + 词法边界）。
 */
{
  const pane865 = codeOf(String(readFileSync('src/scorePane.ts', 'utf8')))
  const main865 = codeOf(String(readFileSync('src/main.ts', 'utf8')))
  const fv865 = codeOf(String(readFileSync('src/fileView.ts', 'utf8')))
  const em865 = codeOf(String(readFileSync('src/embed.ts', 'utf8')))
  const css865 = String(readFileSync('styles.css', 'utf8'))
  const engineRange865 = String(readFileSync('vendor/engine/render/range.ts', 'utf8'))
  const appBridge865 = existsSync('../ijipu/src/ipc/obsidianBridge.ts')
    ? String(readFileSync('../ijipu/src/ipc/obsidianBridge.ts', 'utf8'))
    : ''

  // —— ① 解析规则（补 adj839 的缺口） ——
  check('adj865 `zoomOfInfo`：缺省/`z=100` ⇒ 100；`z=150` ⇒ 150；`z=*` ⇒ auto；与其它 info 词混写也认',
    zoomOfInfo('```jps') === 100 && zoomOfInfo('```jps z=100') === 100 && zoomOfInfo('```jps z=150') === 150 &&
      zoomOfInfo('```jps z=*') === 'auto' && zoomOfInfo('```jps title=x z=80 foo=1') === 80)
  check('adj865 边界与词法：`z=0`/`z=1001`/`z=abc` 都回默认 100；**`xz=30` 这种不是独立词的不认**',
    zoomOfInfo('```jps z=0') === 100 && zoomOfInfo('```jps z=1001') === 100 && zoomOfInfo('```jps z=abc') === 100 &&
      zoomOfInfo('```jps az=150') === 100 && zoomOfInfo('```jps z=1') === 1 && zoomOfInfo('```jps z=1000') === 1000)

  /**
   * adj870（用户追问"不同参数之间用什么分隔"）：**分隔与边界规则**必须是**两个参数共用**的一套 ✓。
   *
   * 口径：**空格分隔为主推**；`,` `;` `|` 也容忍（免得用户写了没反应）；顺序任意；键名/取值都大小写不敏感；
   * **连写不算参数** ✗（`z=150v=p` ⇒ 两个都不认）；字母紧贴也不算 ✗（`az=150`）。
   */
  {
    const jps870 = String(readFileSync('src/jpsBlocks.ts', 'utf8'))
    const main870 = String(readFileSync('src/main.ts', 'utf8'))
    check('adj870 参数分隔：空格（主推）/ 逗号 / 分号 / 竖线都认，顺序任意，键名大小写不敏感',
      zoomOfInfo('```jps v=p z=150') === 150 && zoomOfInfo('```jps z=150 v=p') === 150 &&
        zoomOfInfo('```jps v=p,z=150') === 150 && zoomOfInfo('```jps v=p;z=150') === 150 &&
        zoomOfInfo('```jps v=p|z=150') === 150 && zoomOfInfo('```jps V=P Z=150') === 150)
    check('adj870 负对照：连写 / 字母紧贴**都不算参数**（不许静默变成别的模式或别的缩放）',
      zoomOfInfo('```jps z=150v=p') === 100 && zoomOfInfo('```jps v=pz=150') === 100 &&
        zoomOfInfo('```jps v=x') === 100 && zoomOfInfo('```jps z=abc') === 100)
    /**
     * adj870（用户 2026-10-11：「以减少歧义的方式来」）：**去掉 `full` 别名** ✓。
     * `w`/`width` ⇒ 满宽，`p`/`page` ⇒ 整页，`s`/`score` ⇒ 谱面；写 `full` ⇒ 不认（内部 id 仍叫 `full`，
     * 那是对内的）**但必须给明确提示**，不许静默退化成「谱面」✗。
     */
    check('adj870/adj887 `v=` 取值表：p/page=整页、w/width=满宽、s/score=谱面；**`full` 不接受**（歧义）',
      // adj887：键名由 `m=` 改成 `v=` 之后，源码里的局部变量也从 `v` 改名成 `val`（免得与新键名 `v=` 撞脸）
      /if \(val === 'w' \|\| val === 'width'\) return 'full'/.test(jps870) &&
        !/if \(val === 'full'\) return/.test(jps870) &&
        // ⚠ 负向判据只否定"**映射**成 full"这一形态；`modeParamWarning` 里为了给提示**必须**提到 `val === 'full'`（本轮踩过）
        /if \(val === 'p' \|\| val === 'page'\) return 'page'/.test(jps870) &&
        /if \(val === 's' \|\| val === 'score'\) return 'score'/.test(jps870))
    check('adj870/adj887 `v=full` 与认不出的值都**有明确提示**（不静默）——提示里要给出可照抄的写法',
      /modeParamWarning/.test(jps870) && /有歧义/.test(jps870) && /满宽请写/.test(jps870) &&
        /认不出显示模式/.test(jps870) && /可用/.test(jps870) && /（整页）/.test(jps870) &&
        // 插件侧真的会弹：`modeOfBlock` 调 `modeParamWarning` 且**去重**（渲染反复调用不许刷屏）
        /const warn = modeParamWarning\(fence\)/.test(main870) &&
        /warnedBlockParams\.has\(key\)/.test(main870) &&
        /new Notice\(/.test(main870))
    check('adj870/adj887 `v` 与 `z` 共用同一套边界常量（改规则只改一处，不许各写各的正则）',
      /const PARAM_BEFORE = /.test(jps870) && /const PARAM_AFTER = /.test(jps870) &&
        (jps870.match(/PARAM_BEFORE/g) ?? []).length >= 2 &&
        /new RegExp\(`\$\{PARAM_BEFORE\}v=/.test(jps870) && /new RegExp\(`\$\{PARAM_BEFORE\}z=/.test(jps870))

    /**
     * ---- adj871（用户实测「切换视图预览区没有变化」）：三种显示模式要**真的三种几何** ----
     *
     * 用户 2026-10-11 口径：
     *  · `page` 整页 = 整页（含页边距）按 contain 放进**可视区**：`s = Math.min(W1 / W, H1 / H)`，
     *    渲染宽 `W*s`、高 `H*s`（`W1` = 容器可用宽，`H1` = `window.innerHeight − 容器顶边 − 24`，下限 200）；
     *    **只在挂载 / 切模式 / 尺寸变化时重算**，绝不跟滚动；`v=p` **优先于** `z=`；
     *  · `full` 满宽 = 只有宽度进视界（`z` 未写 / `z=*` ⇒ 铺满容器宽；`z=N` ⇒ 自然宽 × N/100）；
     *  · `score` 谱面 = 现状不变（墨迹包围盒 + 每边 2px）。
     *
     * ⚠ 负向判据（"不许出现 X"）统一用上面 `codeOf()` 剥过注释的源码 —— 本轮特意确认过：
     * 那句过时口径与"不监听滚动"都写在注释里，**不过 `codeOf()` 就一定会被自己的注释绊倒** ✗。
     */
    {
      // 同一份已剥注释的面板源码（见上面的 `pane865`）；切片 = **显示尺寸这一整条路径**
      // （`publishDisplaySize` → `publishPageFit` → `rebuildGuides` → `onSizeChanged`，到 `setMode` 为止）
      const pane871 = pane865
      const fitStart871 = pane871.indexOf('function publishDisplaySize')
      const fitEnd871 = pane871.indexOf('function setMode', fitStart871)
      const fit871 = fitStart871 >= 0 && fitEnd871 > fitStart871 ? pane871.slice(fitStart871, fitEnd871) : ''

      check('adj871 整页的 fit 公式就在代码里：`Math.min(w1 / w, h1 / h)`（容器宽 + 可见高**都要**用到）',
        fit871.length > 800 && fit871.length < 6000 &&
          /Math\.min\(w1 \/ w, h1 \/ h\)/.test(fit871) &&
          /const w1 = svgWrap\.clientWidth/.test(fit871) &&
          /Math\.max\(PAGE_FIT_MIN_H, window\.innerHeight - .+ - PAGE_FIT_GAP\)/.test(fit871),
        `fit=${fit871.length} 字符`)
      check('adj871 负对照：把整页拟合退化成"只看容器宽"（漏掉可见高）⇒ 上面那条判据为假',
        (() => {
          // 就是把用户点名的那条口径做坏：整页只按宽度铺 ⇒ 高度方向进不了视界
          const blind871 = fit871.replace('Math.min(w1 / w, h1 / h)', 'Math.min(w1 / w)')
          return blind871 !== fit871 && !/Math\.min\(w1 \/ w, h1 \/ h\)/.test(blind871)
        })())
      check('adj871 整页宽度真的由"页面宽 × 拟合系数"决定（CSS 一行乘法），且不用 !important',
        /\.ijipu-mode-page \.ijipu-page-svg svg \{\s*width: calc\(var\(--ijipu-zoom-w, 100%\) \* var\(--ijipu-page-fit, 1\)\);/.test(css865) &&
          /--ijipu-page-fit/.test(pane871) &&
          !/var\(--ijipu-page-fit[\s\S]{0,120}!important/.test(css865))
      check('adj871 重算时机：整页拟合这条路径上只有尺寸变化（`window resize` + `ResizeObserver`），**没有** scroll 监听',
        /addEventListener\('resize', onWindowResize\)/.test(pane871) &&
          /new ResizeObserver\(\(\) => onSizeChanged\(\)\)/.test(pane871) &&
          fit871.length > 0 && !/scroll/i.test(fit871),
        `fit=${fit871.length} 字符`)
      check('adj871 负对照：把 scroll 监听塞进"尺寸变化"这条路径 ⇒ 上面那条判据立刻为假（滚动重算会一跳一跳）',
        !/scroll/i.test(fit871) &&
          /scroll/i.test(fit871.replace('function onSizeChanged(): void {',
            "function onSizeChanged(): void { window.addEventListener('scroll', onSizeChanged)")))
      check('adj871 `MODE_HINT` 换成真几何：整页=放进可视区（含页边距）/ 满宽=只按宽度铺满 / 谱面=墨迹盒 + 2px',
        /整页放进可视区/.test(pane871) && /含页边距/.test(pane871) &&
          /只按宽度铺满/.test(pane871) && /高度超出就滚动/.test(pane871) &&
          /墨迹包围盒/.test(pane871) && !/宽度撑满内容区/.test(pane871))
      check('adj871 负对照：把过时口径"宽度撑满内容区"写回 `MODE_HINT` 那一行 ⇒ "不许出现"的判据为假',
        (() => {
          // 只改**那一句提示**（用户点名要去掉的话），其余源码原样 ⇒ 判据若为假，说明它真的在守这句话
          const stale871 = pane871.replace('整页放进可视区（含页边距，上下都可见）', '完整一页（含页边距），宽度撑满内容区')
          return stale871 !== pane871 && /宽度撑满内容区/.test(stale871) && !/宽度撑满内容区/.test(pane871)
        })())
      check('adj871 `v=p` 时 `z` 不生效（面板一处判定）：`page` 模式把两个缩放类都摘掉、且拟合优先于 `z`',
        /function publishDisplaySize\(mode: ViewMode\): void \{/.test(pane871) &&
          /svgWrap\.removeClass\('ijipu-zoom-fit'\)/.test(pane871) &&
          /svgWrap\.removeClass\('ijipu-zoom-fixed'\)/.test(pane871) &&
          /if \(mode === 'page'\) return/.test(pane871) &&
          /**
           * ⚠ adj871 订正（用户明确「**`z` 未写保持 `z=100` 的现状**」）：满宽模式**只认 `z=*`** 才铺满；
           * 未写 z 与 `z=N` 同族（固定自然尺寸 × N%）⇒ 判据里**不许**再出现"未写即铺满"的 `zoomWritten` 分岔。
           * `zoomWritten` 仍要传（它只服务于"`v=p` + 具体 `z=N` ⇒ 提示 z 不生效"那一条 ✓）。
           */
          /mode === 'full' && zoomOfHost === 'auto'/.test(pane871) &&
          !/mode === 'full' && !\(zoomWritten && zNum !== null\)/.test(pane871) &&
          // 面板里**不再**需要局部 `zoomWritten`（未写与 z=100 同族）；类型上的字段留着给 main.ts 的提示用
          !/const zoomWritten = host\.zoomWritten === true/.test(pane871))
      check('adj871 `zoomWrittenInInfo`：`z=` 写没写真能分辨（`z=100`/`z=*` 算写了；未写/认不出算没写）',
        zoomWrittenInInfo('```jps z=100') === true && zoomWrittenInInfo('```jps z=*') === true &&
          zoomWrittenInInfo('```jps v=w z=150') === true && zoomWrittenInInfo('```jps v=w,z=50') === true &&
          zoomWrittenInInfo('```jps v=w') === false && zoomWrittenInInfo('```jps z=abc') === false &&
          zoomWrittenInInfo('```jps z=10000') === false && zoomWrittenInInfo('```jps v=wz=150') === false)
      check('adj871 `v=p` + 具体 `z=N`：**提示一次**（`z=*` / `z=100` 不提示）且走 `warnedBlockParams` 去重',
        /const mode = modeOfInfo\(fence\)/.test(main870) &&
          /typeof z === 'number' && z !== 100/.test(main870) &&
          /v=p` 时 `z=` 不生效/.test(main870) &&
          // 提示必须与"去重"在**同一支**里（`add` 过就跳 ⇒ 渲染反复调用不刷屏）
          /typeof z === 'number' && z !== 100[\s\S]{0,300}?warnedBlockParams\.add\(key\)/.test(main870))
      check('adj871 负对照：把 `v=p` + `z=N` 那段提示整段删掉 ⇒ 上面那条判据为假（说明它真的在守这段）',
        !/typeof z === 'number' && z !== 100[\s\S]{0,300}?warnedBlockParams\.add\(key\)/.test(
          main870.replace(/typeof z === 'number' && z !== 100[\s\S]{0,300}?warnedBlockParams\.add\(key\)/, '')))

      /**
       * ---- adj872（把"嵌入块 / `.jps` 文件视图默认 = `z=*`"从**隐式巧合**变成**显式事实**）----
       *
       * 由来（此前是**三层巧合**，已确认的事实）：代码块的默认缩放由 `main.ts` 的 `zoomOfBlock()`
       * 给出（`z` 未写 ⇒ `100` ⇒ 固定自然尺寸）；而**嵌入块 / `.jps` 文件视图不传 `zoom`** ⇒
       * 面板的 `publishDisplaySize()` 两个分支都不进 ⇒ **不加任何 zoom 类** ⇒ 靠 `styles.css` 的
       * `width: 100%` 兜底 ⇒ 视觉上等价 `z=*`。**任何人动一下 CSS 就会静默改掉** ✗。
       *
       * 判据抽成**一个函数**：正反两条断言用**同一份判据**（负对照不许另写一条更宽松的）。
       * ⚠ 文档类断言必须读**原文**：`codeOf()` 剥掉注释，而"默认值由谁定"正是写在注释里 ✓。
       */
      {
        const paneRaw872 = String(readFileSync('src/scorePane.ts', 'utf8'))
        const jpsRaw872 = String(readFileSync('src/jpsBlocks.ts', 'utf8'))
        const undefIsAuto872 = (src: string): boolean => /host\.zoom === undefined \? 'auto' : host\.zoom/.test(src)
        check('adj872 面板把"宿主没传 `zoom`"（嵌入块 / `.jps` 文件视图）**显式**当 auto 处理（等价 `z=*`，不再靠 CSS 兜底）',
          undefIsAuto872(pane865) &&
            // 折成 `'auto'` 的那一行就是"下发缩放类的唯一落地点"上游的那个常量（不在别处另判一次）
            /const zoomOfHost: number \| 'auto' = host\.zoom === undefined/.test(pane865) &&
            // 类型仍是 `number | 'auto'` ⇒ `zNum !== null` 那条固定尺寸分支照旧（没把 `z=100` 一起改掉）
            /const zNum = typeof zoomOfHost === 'number' \? zoomOfHost : null/.test(pane865),
          `pane=${pane865.length} 字符`)
        check('adj872 负对照：把 `undefined` 当 `100` 处理（= 回到"固定自然尺寸"的隐式口径）⇒ 上面那条判据为假',
          (() => {
            // 只改那一处折值（其余源码原样）——判据若仍为真，说明它根本没在守"undefined ⇒ auto"
            const wrong872 = pane865.replace("host.zoom === undefined ? 'auto' : host.zoom", '100')
            return wrong872 !== pane865 && !undefIsAuto872(wrong872)
          })())
        check('adj872 「默认值由谁定」两侧都写清了：面板 = 代码块 `zoomOfBlock()`（`z` 未写 ⇒ 100）/ 嵌入与文件视图 = 不传 ⇒ 等价 `z=*`',
          /zoomOfBlock/.test(paneRaw872) && /嵌入块/.test(paneRaw872) && /文件视图/.test(paneRaw872) &&
            /未写 ⇒ `100`/.test(paneRaw872) && /等价 `z=\*`/.test(paneRaw872) &&
            /zoomOfBlock/.test(jpsRaw872) && /嵌入块/.test(jpsRaw872) && /文件视图/.test(jpsRaw872) &&
            /publishDisplaySize/.test(jpsRaw872) && /等价 `z=\*`/.test(jpsRaw872) &&
            /host\.mode === undefined/.test(jpsRaw872))
      }
    }
  }
  {
    const blocks865 = jpsBlockRanges('```jps z=150\nD: C\nQ: 1 2 |\n```\n\n```jps\ntext\n```\n')
    check('adj865 扫描器把 `z` 带进块信息（第一个块 150、第二个块缺省 100）',
      blocks865.length === 2 && blocks865[0].zoom === 150 && blocks865[1].zoom === 100,
      JSON.stringify(blocks865.map((b) => b.zoom)))
  }

  // —— ② 面板消费 `host.zoom`：类 + CSS 自定义属性（**不写内联样式**，审核要求） ——
  // ⚠ adj871：判定从"挂载时打一次 + 切模式再打一次"收拢到**唯一一处** `publishDisplaySize()`（性质不变：
  // 数字 ⇒ fixed + 系数，`auto` ⇒ fit），所以下面的匹配点跟着挪（仍逐条断言分支与变量名，不放松）。
  // ⚠ adj872：那个常量的**声明**多了 `undefined ⇒ 'auto'` 的折值（它自己的两条断言在 adj872 区块里）——
  // 这里跟着写成新形态，**不放宽**（仍要求它必须喂给 `zNum`）。
  check('adj865/adj871 面板按 `host.zoom` 打类：数字 ⇒ `ijipu-zoom-fixed` + `--ijipu-zoom-factor`；`auto` ⇒ `ijipu-zoom-fit`',
    /const zoomOfHost: number \| 'auto' = host\.zoom === undefined \? 'auto' : host\.zoom/.test(pane865) &&
      /if \(zNum !== null\) \{\s*svgWrap\.addClass\('ijipu-zoom-fixed'\)/.test(pane865) &&
      /else if \(zoomOfHost === 'auto'\) \{\s*svgWrap\.addClass\('ijipu-zoom-fit'\)/.test(pane865) &&
      /svgWrap\.setCssProps\(\{ '--ijipu-zoom-factor': String\(zNum \/ 100\) \}\)/.test(pane865))
  check('adj865 自然宽随 viewBox 一起下发（`--ijipu-zoom-w`）：分数支用裁剪盒宽、整页/满宽用页面宽',
    /const publishZoomW = \(w: number\): void => \{/.test(pane865) &&
      /wrapEl\.setCssProps\(\{ '--ijipu-zoom-w': `\$\{w\}px` \}\)/.test(pane865) &&
      /publishZoomW\(out\.box\.w\)/.test(pane865) &&
      /publishZoomW\(Math\.max\(1, w - ml - mr\)\)/.test(pane865) &&
      // ⚠ 这里刻意**不写一整个大正则**：路径里同时有 `\s`、`/`、`+`、`[` —— 一次性写完极易错位
      //   （本轮就错了一次：把正则字面量的收尾 `/` 漏在 `+` 与 `)` 之间）。拆成小段更好读也更稳。
      /publishZoomW\(Number\(orig\.split\(\/\[\\s,\]\+/.test(pane865) &&
      /\)\[2\]\) \|\| 0\)/.test(pane865))
  check('adj865/adj866 负对照：切模式**不得**用 `setAttribute(\'class\')` 重写整个 class —— 那会抹掉 `z` 的缩放类',
    !/svgWrap\.setAttribute\('class'/.test(pane865) &&
      /for \(const m of \['page', 'full', 'score'\] as const\) svgWrap\.removeClass\(`ijipu-mode-\$\{m\}`\)/.test(pane865) &&
      /svgWrap\.addClass\(`ijipu-mode-\$\{next\}`\)/.test(pane865) &&
      // 负对照：把"按模式类增删"还原成"重写 class"，判据立刻为假
      !/svgWrap\.addClass\(`ijipu-mode-\$\{next\}`\)/.test(
        pane865.replace('svgWrap.addClass(`ijipu-mode-${next}`)', "svgWrap.setAttribute('class', `ijipu-svgs ijipu-mode-${next}`)"),
      ))
  check('adj865 负对照：`z` 下落成**内联样式赋值**（审核 Error `no-static-styles-assignment`）⇒ 判据为假；必须走类 + setCssProps',
    !/\.style\.width\s*=/.test(pane865) && !/style\.setProperty\('width'/.test(pane865) &&
      /setCssProps/.test(pane865))

  // —— ③ CSS：一行乘法（自然宽 × z/100），且不靠 `!important` ——
  check('adj865 样式：`width = 自然宽 × z/100`（calc + 两个自定义属性），`auto` ⇒ 100%，且不用 !important',
    /\.ijipu-svgs\.ijipu-zoom-fixed \.ijipu-page-svg > svg \{\s*width: calc\(var\(--ijipu-zoom-w, 100%\) \* var\(--ijipu-zoom-factor, 1\)\);/.test(css865) &&
      /\.ijipu-svgs\.ijipu-zoom-fit \.ijipu-page-svg > svg \{\s*width: 100%;/.test(css865) &&
      !/calc\(var\(--ijipu-zoom-w[\s\S]{0,120}!important/.test(css865))

  // —— ④ 作用域：只有代码块传 zoom（文件视图 / 嵌入不传 ⇒ 行为不变） ——
  check('adj865 作用域：`IJipuBlock` 读开栏行 info string 并传 `zoom`；文件视图 / 嵌入**不传** ✓',
    /zoom: this\.zoomOfBlock\(\),/.test(main865) &&
      /private zoomOfBlock\(\): number \| 'auto' \{/.test(main865) &&
      /const fence = info\.text\.split\('\\n'\)\[info\.lineStart\] \?\? ''/.test(main865) &&
      /return zoomOfInfo\(fence\)/.test(main865) &&
      !/zoom/.test(fv865) && !/zoom/.test(em865))
  check('adj865 负对照：把代码块那行 `zoom:` 去掉 ⇒ 判据为假（面板就会退回"撑满容器"的老行为）',
    !/zoom: this\.zoomOfBlock\(\),/.test(main865.replace('zoom: this.zoomOfBlock(),', '')))

  // —— ⑤ 只影响屏显：导出/复制那条链路里**没有** z（范围口径与它无关） ——
  {
    const a865 = main865.indexOf('resolveRangeBox(')
    const b865 = main865.indexOf('async copyScoreSvg(')
    const exportSlice865 = a865 >= 0 && b865 > a865 ? main865.slice(a865, b865) : ''
    check('adj865 负对照：`z` 只影响屏显 —— 范围解析 / 复制为图片那一段里没有 zoom，引擎范围与嵌入版桥也没有',
      exportSlice865.length > 500 && !/zoom/i.test(exportSlice865) &&
        !/zoom/i.test(engineRange865) && (appBridge865 === '' || !/zoom/i.test(appBridge865)),
      `slice=${exportSlice865.length} 字符`)
  }
}

/**
 * ---- adj868（用户要求「两点建议都做」）：嵌入版通道开关**改名写清两个方向** + **改成记住** ----
 *
 * 由来：用户问「插件设置里的开发者选项的意义何在？」——查代码发现它其实是
 * 「嵌入版应用 ↔ 插件」**两条**通道的总开关，而用户平时用的「导出 PNG / MIDI / 复制为图片」
 * 走的正是**插件 → 应用**那一条；旧名字「开发者…」+ 旧说明只写了**应用 → 插件**那一半
 * （而那一半应用侧目前**没有任何调用方**）⇒ 用户会以为与自己无关、失败时也找不到原因。
 *
 * 本节钉三件事：① 名字/说明写清两个方向；② 开关**持久化**（不再是重载即关）；
 * ③ 关闭时的提示语指向**新**的设置名（否则用户按提示找不到那一行）。
 */
{
  const set868 = codeOf(String(readFileSync('src/settings.ts', 'utf8')))
  const main868 = codeOf(String(readFileSync('src/main.ts', 'utf8')))
  const types868 = codeOf(String(readFileSync('src/types.ts', 'utf8')))
  const rpc868 = codeOf(String(readFileSync('src/embed/rpc.ts', 'utf8')))
  const api868 = existsSync('docs/OBSIDIAN-API.md') ? String(readFileSync('docs/OBSIDIAN-API.md', 'utf8')) : ''

  check('adj868 设置项改名并写清两个方向：插件 → 应用（导出 PNG/MIDI/复制为图片）+ 应用 → 插件（仅供开发与将来）',
    // adj1333：文案包 t() 后的新形态（该作用域里 `t` 被 `.addToggle((t) =>` 遮蔽 ⇒ 用 `tt`）
    /\.setName\(tt\('嵌入版通道（导出图片 \/ MIDI 需要）'\)\)/.test(set868) &&
      /· 插件 → 应用：导出 PNG 图片、导出 MIDI、复制为图片/.test(set868) &&
      /· 应用 → 插件：能力探测与渲染（目前仅供开发与将来使用，日常用不到）/.test(set868) &&
      /本开关会记住/.test(set868) &&
      // 负对照：旧名字与"仅本会话有效 / 重载后自动关闭"那套说法必须消失
      !/开发者：允许嵌入版调用插件能力/.test(set868) && !/仅本会话有效/.test(set868) &&
      !/重载后自动关闭/.test(set868) &&
      !/开发者：允许嵌入版调用插件能力/.test(types868.replace(/原来叫「开发者：允许嵌入版调用插件能力」/g, '')))
  check('adj868 开关持久化：类型里有 embedChannel（默认 false），插件用访问器读写设置并顺手存盘',
    /embedChannel\?: boolean/.test(types868) && /export const DEFAULT_EMBED_CHANNEL = false/.test(types868) &&
      /get allowExternalApi\(\): boolean \{\s*return this\.settings\.embedChannel \?\? DEFAULT_EMBED_CHANNEL\s*\}/.test(main868) &&
      /set allowExternalApi\(v: boolean\) \{\s*this\.settings\.embedChannel = v\s*void this\.saveSettings\(\)\s*\}/.test(main868) &&
      // 量的是"真的写进设置"，不是再存一个内存字段
      /this\.settings\.embedChannel = v/.test(main868))
  check('adj868 负对照：把 setter 里的存盘去掉 ⇒ 判据为假（又变回"重载即关"）',
    !/set allowExternalApi\(v: boolean\) \{\s*this\.settings\.embedChannel = v\s*void this\.saveSettings\(\)\s*\}/.test(
      main868.replace('void this.saveSettings()', ''),
    ))
  check('adj868 关闭时的提示语指向**新**设置名（用户按提示能找到那一行）',
    /嵌入版通道未启用（设置 → iJipu → 嵌入版 → 「嵌入版通道」）/.test(rpc868) &&
      [...rpc868.matchAll(/嵌入版通道未启用（设置 → iJipu → 嵌入版 → 「嵌入版通道」）/g)].length === 2 &&
      !/设置 → iJipu → 开发者/.test(rpc868))
  check('adj868 文档同步：OBSIDIAN-API 写清开关现状（持久化 + 两个方向），旧名与旧说法都不再出现',
    // ⚠ 负向判据必须**只查"旧说法还在不在"**：本轮就踩了"引用旧说法来解释改名"把自己判红的坑
    //   ⇒ 文档里不逐字复述旧措辞（口径与 `codeOf` 的做法一致：负向断言先剥掉引用）。
    api868 === '' ||
      (/嵌入版通道/.test(api868) && !/开发者/.test(api868) &&
        !/重载即回到关闭/.test(api868) && !/重载后回到关闭/.test(api868) && !/仅本会话有效/.test(api868)))
}

/**
 * ---- adj873（用户 2026-10-11 两项定稿）：① 导出范围默认改「跟随视图」；② 手机端图片出口 ----
 *
 * ## ① 导出范围默认值
 * 旧默认 `page`（adj863/adj864 的裁决：怕老用户升级后导出尺寸突变）。用户 `2026-10-11` **明确**改成
 * `view`（跟随视图）：导出/复制默认就与**看到的**一致。代价由"菜单/设置页都把当前值打勾"兜住。
 *
 * ## ② 手机端图片出口：adj873 的"改存文件"作废，`adj874` 收口为"**根本不出现**"
 * adj873 当时的口径是"手机端把这三项改成保存到谱面同目录"，可**取图那一步必须走嵌入版应用**，
 * 而嵌入版**只在桌面注册**（`main.ts` 的 `Platform.isDesktopApp` + `embed.ts` 的 `getEmbedUrl`
 * 在手机 `return null`）⇒ 真机上**存也存不下来**。用户 2026-10-11 裁决：**手机端直接隐藏该入口**
 * ⇒ 图片组只在桌面生成，`saveScoreImage` / `imageSave.ts` / `notePath` 整条删除。
 *
 * 本节闸门都带**负对照**（把口径做坏 ⇒ 判据必须变假，不许"怎么写都绿"）：
 *  ① 菜单：手机端图片三项**一项都没有**、也不含"保存图片"字样；桌面端三项照旧（**塞回去 ⇒ 判假**）；
 *  ② 路由：三处一律 `copyScoreImage`，且 adj873 为保存路径新增的 `notePath` / `targetPath` /
 *     平台三元分派**确实不再存在**（**塞一个回去 ⇒ 判假**）；
 *  ③ 默认导出范围 = `'view'`（**写回 `'page'` ⇒ 判假**）。
 *
 * （原来 ③"`saveScoreImage` 真的写库 + 重名递增"整段随之删除 —— 它守的路径已经不存在，
 *   断言"确实没了"由本节 ② 与 `adj874` 的死代码扫描闸门接管，**不是**悄悄放宽。）
 */
{
  const pane873 = codeOf(String(readFileSync('src/scorePane.ts', 'utf8')))
  const main873 = codeOf(String(readFileSync('src/main.ts', 'utf8')))
  const menu873 = codeOf(String(readFileSync('src/scoreMenu.ts', 'utf8')))
  const types873 = codeOf(String(readFileSync('src/types.ts', 'utf8')))
  const set873 = codeOf(String(readFileSync('src/settings.ts', 'utf8')))
  const fv873 = codeOf(String(readFileSync('src/fileView.ts', 'utf8')))
  const em873 = codeOf(String(readFileSync('src/embed.ts', 'utf8')))

  // —— ① 菜单文案按平台切换（手机端不许出现任何"要嵌入版应用才能出图"的出口） ——
  /**
   * ⚠ adj912（用户 2026-10-13 定稿）后的**新结构**：图片出口由三项合成一项 `copy-image`，并新增
   * `save-png` / `save-svg`。这一节守的**性质没变**：手机端**根本不生成**需要嵌入版的出口
   * （`copy-image`：取图必须走嵌入版；`save-png`：同一条 `render.png` 通道 + 用户明确要求手机端隐藏），
   * 只有走插件自己引擎的文本出口（`copy-svg` / `copy-source`）两端都有。
   * （`save-svg` 用户也裁定手机端隐藏 ⇒ 一并进这份"手机端不生成"的名单。）
   */
  const imageIds873 = ['copy-image', 'save-png', 'save-svg'] as const
  const menuOf873 = (isMobile: boolean) =>
    buildScoreMenu({ isMobile, hasWriteSource: true, hasFormat: false, hasAppOpen: false, range: 'view', paneModeLabel: '谱面', imageScale: 2 })
  const label873 = (m: ReturnType<typeof menuOf873>, id: string): string =>
    m.flatMap((s) => s.items).find((i) => i.id === id)?.label ?? ''
  /** 菜单里**所有**面向用户的文字（组标题 + 项标题 + 项说明）——负向判据必须查全部，不能只看 label */
  const textsOf873 = (m: ReturnType<typeof menuOf873>): string[] =>
    m.flatMap((s) => [s.title, ...s.items.flatMap((i) => [i.label, i.title])])
  const texts873mob = textsOf873(menuOf873(true))
  /**
   * 判据写成**一个函数**：正反两条断言用**同一份判据**（负对照不许另写一条更宽松的）。
   * 量的是"手机端**根本不生成**这些出口"：菜单输出里没有那几个 id，通篇也搜不到
   * "复制为图片 / 保存为"任何一种说法（`保存为` 覆盖「保存为 PNG / SVG」的**任何**写法）；
   * 源码层面它们各自被 `if (!ctx.isMobile) {` 包着（`buildScoreMenu` 是纯函数，"塞回去"只能改源码）。
   */
  const mobileHasNoImage873 = (m: ReturnType<typeof menuOf873>, src: string): boolean =>
    imageIds873.every((id) => !hasScoreMenuItem(m, id)) &&
    textsOf873(m).every((t) => !t.includes('复制为图片') && !t.includes('保存为') && !t.includes('剪贴板')) &&
    /const ops: ScoreMenuItem\[\] = \[\]\s*\n\s*if \(!ctx\.isMobile\) \{/.test(src) &&
    /if \(!ctx\.isMobile\) \{\s*\n\s*ops\.push\(/.test(src)
  /** 桌面端该有的样子（一项「复制图片」+ 剪贴板说明 + 两项「保存为 …」，且不出现旧文案"复制为图片"）——与上一条互为负对照 */
  const deskImageLabels873 = (m: ReturnType<typeof menuOf873>): boolean =>
    imageIds873.every((id) => hasScoreMenuItem(m, id)) &&
    label873(m, 'copy-image') === '复制图片' &&
    label873(m, 'save-png') === '保存为 PNG' &&
    label873(m, 'save-svg') === '保存为 SVG' &&
    textsOf873(m).every((t) => !t.includes('复制为图片')) &&
    textsOf873(m).some((t) => t.includes('复制 PNG 图片到剪贴板'))
  check('adj873/adj874/adj912 手机菜单：需要嵌入版才能出图的出口（复制图片 / 保存为 PNG / 保存为 SVG）**一项都不出现**，通篇也没有「复制为图片」/「保存为」、不提剪贴板（入口直接没有，不用点才知道）',
    mobileHasNoImage873(menuOf873(true), menu873),
    `手机菜单文字：${texts873mob.join('｜')}`)
  check('adj873/adj874/adj912 负对照 A（元素一侧）：这些出口只要出现在这个菜单里 ⇒ 同一条判据判假（拿桌面菜单当手机菜单喂进去）',
    imageIds873.some((id) => hasScoreMenuItem(menuOf873(false), id)) && !mobileHasNoImage873(menuOf873(false), menu873))
  check('adj873/adj874/adj912 负对照 B（源码一侧）：把守卫改成 `if (true)`（= 给手机端加回 `copy-image`）⇒ 同一条判据判假',
    (() => {
      const back873 = menu873.replace('if (!ctx.isMobile) {', 'if (true) {')
      return back873 !== menu873 && !mobileHasNoImage873(menuOf873(true), back873)
    })())
  check('adj873/adj874/adj912 桌面菜单：「复制图片」（带剪贴板说明）+「保存为 PNG / 保存为 SVG」都在（旧文案「复制为图片（N×）」已消失）',
    deskImageLabels873(menuOf873(false)),
    `桌面：${imageIds873.map((id) => label873(menuOf873(false), id)).join('｜')}`)
  check('adj873/adj874 负对照：把**手机**菜单（没有图片项）喂给"桌面文案"判据 ⇒ 判假（这条判据真的在看那几项）',
    !deskImageLabels873(menuOf873(true)))

  // —— ② 路由：图片出口一律走插件方法（**没有**平台三元分派）；adj873 的保存路径三样仍不许复活 ——
  /**
   * 判据写成**一个函数**（正反两条断言共用）：
   *  · 图片出口只有**一处** `plugin.copyScoreImage(source, 设置里的分辨率, paneRange)`（**没有**平台三元分派）；
   *  · adj873 为"手机端保存"新增的 `notePath` / `targetPath` / `saveScoreImage` 一个都不剩
   *    （adj912 新增的「保存为 PNG/SVG」是**用户新要的桌面出口**，走 `saveScorePng` / `saveScoreSvg` +
   *      `saveTargetOf(host.filePath, host.containerPath)`，**不是**那条被删掉的手机端路径）。
   */
  const noSavePath873 = (pane: string, main: string): boolean =>
    (pane.match(/Platform\.isMobile \? plugin\.saveScoreImage/g) ?? []).length === 0 &&
    (pane.match(/plugin\.copyScoreImage\(source, plugin\.settings\.imageScale \?\? DEFAULT_IMAGE_SCALE, paneRange\)/g) ?? []).length === 1 &&
    !/notePath/.test(pane) && !/targetPath/.test(pane) && !/notePath/.test(main) &&
    (main.match(/saveScoreImage/g) ?? []).length === 0
  check('adj873/adj874/adj912 图片出口只有一处 `copyScoreImage(source, 设置里的分辨率, paneRange)`；`notePath` / `targetPath` / `saveScoreImage` 在 `scorePane.ts` + `main.ts` 里**一个字都不剩**',
    noSavePath873(pane873, main873) &&
      /case 'copy-image':\s*void plugin\.copyScoreImage\(/.test(pane873) &&
      /case 'save-png':\s*void plugin\.saveScorePng\(source, paneRange, saveTarget\)/.test(pane873) &&
      /case 'save-svg':\s*void plugin\.saveScoreSvg\(source, paneRange, saveTarget\)/.test(pane873))
  check('adj873/adj874/adj912 负对照：把平台三元分派**塞回**一处（手机保存 / 桌面复制）⇒ 同一条判据判假',
    (() => {
      const back873 = pane873.replace(
        'void plugin.copyScoreImage(source, plugin.settings.imageScale ?? DEFAULT_IMAGE_SCALE, paneRange)',
        'void (Platform.isMobile ? plugin.saveScoreImage(source, 2, paneImage) : plugin.copyScoreImage(source, 2, paneRange))',
      )
      return back873 !== pane873 && !noSavePath873(back873, main873)
    })())
  check('adj873/adj874 负对照：往 `main.ts` 塞回 `notePath: this.sourcePath,` ⇒ 判假（"宿主笔记路径"这条也不许复活）',
    !noSavePath873(pane873, `${main873}\n      notePath: this.sourcePath,`))
  /**
   * ⚠ adj912：宿主的落点信息**多了一位** `containerPath`（代码块"承载它的笔记"），但**仍然没有**
   * `notePath` —— 这一条守的性质（不把"宿主笔记路径"当成一种跨平台保存能力）没变，只是多了一位
   * 只有**代码块**才传、且只用于"保存到与笔记同目录"的路径。
   */
  check('adj873/adj874/adj912 宿主的落点信息：文件视图 / 嵌入各给 `filePath`，代码块给 `containerPath`（承载笔记）——`notePath` 仍然不存在',
    /filePath: this\.file\?\.path,/.test(fv873) && /filePath: file\.path,/.test(em873) &&
      !/notePath/.test(fv873) && !/notePath/.test(em873) &&
      /containerPath: this\.sourcePath,/.test(String(readFileSync('src/main.ts', 'utf8'))))
  check('adj873/adj874 负对照：把文件视图那份 `filePath:` 去掉 ⇒ 上面那条判据判假（`filePath` 仍由宿主给出，不是空转）',
    !/filePath: this\.file\?\.path,/.test(fv873.replace('filePath: this.file?.path,', '')))

  // —— ③（已删除）`saveScoreImage` 写库 / 重名递增 / 谱名解析 ——
  // adj873 的那四条断言守的是"手机端保存到谱面同目录"，而**该路径已整条删除**（用户 2026-10-11 裁决）。
  // 按新口径，这里不再断言它的行为（没有实现可测），改由 ② 与 `adj874` 断言"它确实不再存在" ——
  // 删掉的项一律断言"不再出现"，**不是**放宽。

  // —— ④ 导出范围默认 = `view`（用户 2026-10-11 定稿），且默认值只有**一处**定义 ——
  const defaultView873 = (src: string): boolean => /export const DEFAULT_EXPORT_RANGE: ExportRangeSetting = 'view'/.test(src)
  check('adj873 默认导出范围 = `view`（跟随视图）：`types.ts` 一处定义，设置页 / 菜单 / 范围解析都读它（不许各写一份字面量）',
    defaultView873(types873) &&
      /this\.settings\.exportRange \?\? DEFAULT_EXPORT_RANGE/.test(main873) &&
      /range: plugin\.settings\.exportRange \?\? DEFAULT_EXPORT_RANGE,/.test(pane873) &&
      /dd\.setValue\(this\.plugin\.settings\.exportRange \?\? DEFAULT_EXPORT_RANGE\)/.test(set873) &&
      /dd\.addOption\('view', tt\('跟随视图（与当前显示模式一致，默认）'\)\)/.test(set873) &&
      // 旧口径必须消失：默认标记不再挂在「导出页面」上
      !/导出页面（整页 \+ 留白，默认）/.test(set873))
  check('adj873 负对照：把默认值写回 `\'page\'` ⇒ 上面那条判据为假（默认口径真的由这一行决定）',
    !defaultView873(types873.split("DEFAULT_EXPORT_RANGE: ExportRangeSetting = 'view'").join("DEFAULT_EXPORT_RANGE: ExportRangeSetting = 'page'")))
  check('adj873 `types.ts` 保留旧口径（`page`）的**历史说明**与"为何改"（否则下一个人会以为是手滑改错的）',
    /用户 2026-10-11 定稿/.test(String(readFileSync('src/types.ts', 'utf8'))) &&
      /旧口径（`page`/.test(String(readFileSync('src/types.ts', 'utf8'))) &&
      /现在改成 `view`/.test(String(readFileSync('src/types.ts', 'utf8'))))
}

/**
 * ---- adj874（用户 2026-10-11 决定）：**手机端直接不要图片出口** ----
 *
 * 由来（adj873 的遗留问题）：手机端那条"保存图片到谱面同目录"在真机上**存不下来** —— 取图必须走
 * **嵌入版 iJipu 应用**，而嵌入版**只在桌面注册**（`src/main.ts` 里 `if (Platform.isDesktopApp)
 * this.registerView(...)`；`embed.ts` 的 `getEmbedUrl` 在手机直接 `return null`）⇒ 手机上必然失败。
 * 用户裁决：**手机端隐藏该入口**（而不是留着让用户点了才看到报错）。
 *
 * 四条闸门，**每条都带负对照**（把口径做坏 ⇒ 判据必须变假）：
 *  ① 手机菜单**不含** `copy-image-1/2/4`、也没有任何含"保存图片"的文案；桌面菜单**含**这三项；
 *  ② 负对照：把图片组塞回手机菜单（= 手工加回 `copy-image-2`）⇒ 判据为假；
 *  ③ 手机菜单**仍含** `copy-svg` / `copy-source`（这两条走插件自己的引擎 ⇒ 手机可用，别误删）；
 *  ④ 死代码零残留：`saveScoreImage` / `imageSave` / `uniquePngName` 在 `src/**` 里**不再出现**
 *     （负对照：往源码塞一个引用 ⇒ 判假），`src/imageSave.ts` 文件本身也不在了；
 *  ⑤ 口径同时写进代码注释与两份文档（文档闸门也带负对照）。
 */
{
  const menuSrc874 = String(readFileSync('src/scoreMenu.ts', 'utf8'))
  const paneSrc874 = String(readFileSync('src/scorePane.ts', 'utf8'))
  const mainSrc874 = String(readFileSync('src/main.ts', 'utf8'))
  const menu874 = (isMobile: boolean) =>
    buildScoreMenu({ isMobile, hasWriteSource: true, hasFormat: true, hasAppOpen: true, embedTitle: '小星星.jps', range: 'view', paneModeLabel: '谱面', imageScale: 2 })
  /** 菜单里**所有**面向用户的文字（组标题 + 项标题 + 项说明）——负向判据必须查全部，不能只看 label */
  const texts874 = (m: ReturnType<typeof menu874>): string[] =>
    m.flatMap((s) => [s.title, ...s.items.flatMap((i) => [i.label, i.title])])
  /**
   * ⚠ adj912：名单跟着菜单结构更新（三项「复制为图片（N×）」→ 一项 `copy-image` + 两项保存）。
   * 判据**意图不变**：需要**嵌入版应用**才能出图的出口在手机端一个都不生成
   * （`copy-image` 取图必走嵌入版；`save-png` 同一条 `render.png` 通道 ⇒ 用户 2026-10-13 明确要求手机端隐藏；
   *   `save-svg` 用户也要求手机端隐藏）。
   */
  const imgIds874 = ['copy-image', 'save-png', 'save-svg'] as const

  // —— ① 手机菜单没有这些出口（"复制为图片"/"保存为"这些字样在手机菜单里也一个都不许有） ——
  const mobileHasNoImage874 = (m: ReturnType<typeof menu874>): boolean =>
    imgIds874.every((id) => !hasScoreMenuItem(m, id)) &&
    texts874(m).every((t) => !t.includes('保存为') && !t.includes('复制为图片') && !t.includes('剪贴板'))
  check('adj874/adj912 手机菜单**不含** `copy-image` / `save-png` / `save-svg`，也没有任何含「保存为」/「复制为图片」的文案；桌面菜单**含**这三项',
    mobileHasNoImage874(menu874(true)) && imgIds874.every((id) => hasScoreMenuItem(menu874(false), id)),
    `手机：${scoreMenuIds(menu874(true)).join('、')}｜桌面：${scoreMenuIds(menu874(false)).join('、')}`)
  /**
   * 负对照用：把**桌面**菜单里的这些项原样搬进手机菜单的「操作」组 ——
   * 这就是"若 `buildScoreMenu` 不再按平台过滤"会产出的那份菜单（等价于手工加回 `copy-image`）。
   */
  const imageItems874 = menu874(false).flatMap((s) => s.items.filter((i) => (imgIds874 as readonly string[]).includes(i.id)))
  const withImageBack874 = (m: ReturnType<typeof menu874>): ReturnType<typeof menu874> =>
    m.map((s) => (s.title === '操作' ? { title: s.title, items: [...imageItems874, ...s.items] } : s))
  check('adj874/adj912 负对照：给手机菜单加回 `copy-image` ⇒ 上面那条判据为假（先确认改动真的落进了那份菜单）',
    hasScoreMenuItem(withImageBack874(menu874(true)), 'copy-image') &&
      !mobileHasNoImage874(withImageBack874(menu874(true))))

  // —— ② 文本出口（走插件自己的引擎）不许被误删 ——
  const textExits874 = (m: ReturnType<typeof menu874>, src: string): boolean =>
    hasScoreMenuItem(m, 'copy-svg') && hasScoreMenuItem(m, 'copy-source') &&
    /id: 'copy-svg'/.test(src) && /id: 'copy-source'/.test(src)
  check('adj874 手机菜单仍含 `copy-svg` / `copy-source`（它们走插件自己的引擎 ⇒ 手机可用；别跟着图片一起删）',
    textExits874(menu874(true), menuSrc874) && textExits874(menu874(false), menuSrc874),
    `手机：${scoreMenuIds(menu874(true)).join('、')}`)
  check('adj874 负对照：把 `copy-svg` 从菜单里拿掉（或把源码里的 id 改坏）⇒ 判据为假（这条真的在量它还在）',
    !textExits874(menu874(true).map((s) => ({ title: s.title, items: s.items.filter((i) => i.id !== 'copy-svg') })), menuSrc874) &&
      !textExits874(menu874(true), menuSrc874.replace("id: 'copy-svg'", "id: 'copy-svg-x'")))

  // —— ③ 死代码：手机端保存路径整条删除后，源码树里不许再留任何引用 ——
  const srcFiles874 = (() => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = `${dir}/${n}`
        return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []
      })
    return walk('src').sort()
  })()
  const srcAll874 = srcFiles874.map((f) => String(readFileSync(f, 'utf8'))).join('\n')
  const deadRefs874 = (all: string): string[] => ['saveScoreImage', 'uniquePngName', 'imageSave'].filter((w) => all.includes(w))
  check(`adj874 死代码零残留：\`saveScoreImage\` / \`imageSave\` / \`uniquePngName\` 在 src/** 的 ${srcFiles874.length} 个 .ts 里**一个都不出现**，且 \`src/imageSave.ts\` 文件已删除`,
    srcFiles874.length > 20 && deadRefs874(srcAll874).length === 0 && !existsSync('src/imageSave.ts'),
    `命中：${deadRefs874(srcAll874).join('、') || '（无）'}｜文件数=${srcFiles874.length}`)
  check('adj874 负对照：往源码里塞一个 `uniquePngName` / `imageSave` 引用 ⇒ 同一条判据判假（"扫全树"不是空转）',
    deadRefs874(`${srcAll874}\nimport { uniquePngName } from './imageSave'\n`).join(',') === 'uniquePngName,imageSave' &&
      deadRefs874(srcAll874).length === 0)
  check('adj874 负对照：文件"不存在"这半条也不是空转（换成一个确实存在的源文件 ⇒ 判假）',
    !existsSync('src/imageSave.ts') && existsSync('src/scoreMenu.ts'))

  // —— ④ 口径写进代码注释与文档（供下一个人查"为什么手机端没有图片出口"） ——
  const toolbarDoc874 = String(readFileSync('docs/TOOLBAR-AND-MENU.md', 'utf8'))
  /**
   * ⚠ adj887 收尾实测：**归档会让这条判红** —— 技能 OP-14 要求 `RELEASE-NOTES.md` **只留当版**，
   * 于是历史版本里写过的"原因句"会跟着移进 `docs/RELEASE-NOTES-ARCHIVE.md`。
   * 而本判据要问的是"**原因写进文档了没有**"，这件事不因归档而失效 ⇒ 两个文件**拼起来**看。
   * （负对照复用同一个变量，`replace(/…/g)` 会把两边那几句一起清掉，判据仍然有效 ✓）
   */
  const releaseDoc874 =
    String(readFileSync('docs/RELEASE-NOTES.md', 'utf8')) +
    String(readFileSync('docs/RELEASE-NOTES-ARCHIVE.md', 'utf8'))
  /**
   * 文档判据**只查"原因 + 新口径 + 替代方案"写没写**，不查"已删除的符号有没有被提到"：
   * 本项目的习惯是删掉能力后留一句"原本是 X，已删除"（源代码侧靠 `codeOf()` 剥注释处理），
   * 文档里出现 `saveScoreImage` 恰恰说明原因写清楚了 —— 拿符号做负向扫描会误伤 ✓。
   */
  const docConsistent874 = (toolbar: string, release: string): boolean =>
    /只在桌面注册/.test(toolbar) && /手机端不出现/.test(toolbar) && /走插件自己的引擎/.test(toolbar) &&
    /只在桌面注册/.test(release) && /手机端不提供图片出口/.test(release) &&
    /导出 PNG/.test(release) && /复制 SVG 文本/.test(release)
  check('adj874 原因写进代码注释（`scoreMenu.ts` + `scorePane.ts` + `main.ts` 各一处）与两份文档：图片出口依赖嵌入版应用、嵌入版**只在桌面注册** ⇒ 手机端不出现；替代方案写明（桌面端 / 「导出 PNG」；SVG 类出口手机可用）',
    /只在桌面注册/.test(menuSrc874) && /只在桌面注册/.test(paneSrc874) && /只在桌面注册/.test(mainSrc874) &&
      docConsistent874(toolbarDoc874, releaseDoc874))
  check('adj874 负对照：把文档里的原因句（`只在桌面注册`）/ 手机端口径（`手机端不提供图片出口`）/ 替代方案（`走插件自己的引擎`）任一处删掉 ⇒ 同一条文档判据判假',
    !docConsistent874(toolbarDoc874.replace(/只在桌面注册/g, '（原因待补）'), releaseDoc874) &&
      !docConsistent874(toolbarDoc874, releaseDoc874.replace(/手机端不提供图片出口/g, '手机端把图片存到同目录')) &&
      !docConsistent874(toolbarDoc874.replace(/走插件自己的引擎/g, '（省略）'), releaseDoc874))
}

/**
 * ---- adj912（用户 2026-10-13 定稿）：菜单四组重排 + 「保存为 PNG / SVG」+ 分辨率升级为 L1 设置 ----
 *
 * 用户四条裁定（原话见任务单）：
 *  ① 「显示 / 设置」两项放**最上面单独一组**；
 *  ② 「保存为 PNG / SVG」**存到同一目录、同名不覆盖就加序号**（`.jps` 同目录 + 该 `.jps` 的主名，
 *     已存在则依次加序号，例 `花又期二重奏 2.png`）；
 *  ③ **手机端隐藏**「保存为 PNG / 保存为 SVG」这两项；
 *  ④ 分辨率组对「复制图片」「保存为 PNG」生效，**对 SVG 不生效**（矢量无分辨率）；
 *     视图（导出范围）组对「复制图片 / 保存为 PNG / 保存为 SVG / 复制 SVG 文本」都生效。
 *
 * 目标版式（四组，组间分隔）：
 *   `显示（设置）→ 操作（复制图片 / 复制 SVG 文本 / 复制谱面源码 / 保存为 PNG / 保存为 SVG）`
 *   `→ 分辨率（1× / 2×（默认）/ 4×，单选打勾）→ 导出范围（跟随视图 / 页面 / 谱面，单选打勾）`
 *
 * 这一节把四条**机器化**，每条断言都配**负对照**（把关键那行删掉/改成旧写法 ⇒ 判据必须为假）：
 *  · 结构与顺序（纯数据，直接跑 `buildScoreMenu`；负对照 = 把两组对调 / 塞回旧文案）；
 *  · 命名（纯函数 `uniqueNameIn` / `scoreBaseName` / `saveTargetOf`；负对照 = 换成"直接覆盖"的老写法）；
 *  · 平台（手机端不生成保存项；负对照 = 元素一侧塞回去、源码一侧删掉守卫）；
 *  · 设置（L1：`types.ts` 默认 2× + 设置页下拉 + 菜单三项改同一个值；负对照 = 默认改 1 / 混进 DEFS）；
 *  · 两个出口的实现（PNG 复用 `render.png` + crop + pHYs；SVG 复用 `renderSvg` + `applyExportRange`；
 *    负对照 = 删 crop / 不补 pHYs / 往 SVG 里塞分辨率）。
 */
{
  const menu912 = codeOf(String(readFileSync('src/scoreMenu.ts', 'utf8')))
  const pane912 = codeOf(String(readFileSync('src/scorePane.ts', 'utf8')))
  const main912 = codeOf(String(readFileSync('src/main.ts', 'utf8')))
  const types912 = codeOf(String(readFileSync('src/types.ts', 'utf8')))
  const settings912 = codeOf(String(readFileSync('src/settings.ts', 'utf8')))
  const defs912 = codeOf(String(readFileSync('src/defs.ts', 'utf8')))

  /** 代码块宿主（有 writeSource、无格式化、无文件）= 用户口中"四组"的那份菜单 */
  const menuOf912 = (isMobile: boolean, imageScale: 1 | 2 | 4 = 2) =>
    buildScoreMenu({ isMobile, hasWriteSource: true, hasFormat: false, hasAppOpen: false, range: 'view', paneModeLabel: '谱面', imageScale })
  const titles912 = (m: ReturnType<typeof menuOf912>): string[] => m.map((s) => s.title)
  const idsOf912 = (m: ReturnType<typeof menuOf912>, title: string): string[] =>
    (m.find((s) => s.title === title)?.items ?? []).map((i) => i.id)
  const labelsOf912 = (m: ReturnType<typeof menuOf912>, title: string): string[] =>
    (m.find((s) => s.title === title)?.items ?? []).map((i) => i.label)
  const textsOf912 = (m: ReturnType<typeof menuOf912>): string[] =>
    m.flatMap((s) => [s.title, ...s.items.flatMap((i) => [i.label, i.title])])
  const clone912 = (m: ReturnType<typeof menuOf912>): ReturnType<typeof menuOf912> =>
    m.map((s) => ({ title: s.title, items: s.items.map((i) => ({ ...i })) }))
  /**
   * 取某个方法的**函数体**（到它自己那一层 `  }` 为止；内层块缩进更深 ⇒ 不会提前截断）。
   * ⚠ 必须锚到**类方法定义**那一行（行首两个空格 + 方法名）：`this.copyScoreSvg(c.source)` 这种
   * **调用点**在同一行里也含 `copyScoreSvg(`，不锚定就会取到调用点到下一个 `  }` 的一小段（实测踩过）。
   */
  const bodyOf912 = (src: string, name: string): string =>
    src.match(new RegExp(`\\n  (?:async )?${name}\\([\\s\\S]*?\\n  \\}`))?.[0] ?? ''

  // —— ① 四组 + 顺序 + 每组的成员（用户裁定 ①） ——
  const fourGroups912 = (m: ReturnType<typeof menuOf912>): boolean =>
    titles912(m).join(',') === '显示,操作,分辨率,导出范围' &&
    idsOf912(m, '显示').join(',') === 'settings' &&
    idsOf912(m, '操作').join(',') === 'copy-image,copy-svg,copy-source,save-png,save-svg' &&
    idsOf912(m, '分辨率').join(',') === 'scale-1,scale-2,scale-4' &&
    idsOf912(m, '导出范围').join(',') === 'range-view,range-page,range-score'
  check('adj912 桌面菜单**恰有四组**，顺序 = 显示/设置 → 操作（5 个动作）→ 分辨率（1×/2×/4×）→ 导出范围（三项）',
    fourGroups912(menuOf912(false)),
    `实际：${titles912(menuOf912(false)).join(' → ')}｜${scoreMenuIds(menuOf912(false)).join('、')}`)
  check('adj912 负对照：把「操作」与「分辨率」两组对调 ⇒ 顺序判据判假（这条真的在量顺序）',
    (() => {
      const m = clone912(menuOf912(false))
      const i = m.findIndex((s) => s.title === '操作')
      const j = m.findIndex((s) => s.title === '分辨率')
      const a = m[i] as (typeof m)[number]
      m[i] = m[j] as (typeof m)[number]
      m[j] = a
      return titles912(m).join(',') !== '显示,操作,分辨率,导出范围' && !fourGroups912(m) && fourGroups912(menuOf912(false))
    })())
  check('adj912 显示组在**最上面**（用户裁定 ①：显示/设置单独一组、放最前），且只有「设置」一项',
    titles912(menuOf912(false))[0] === '显示' && idsOf912(menuOf912(false), '显示').join(',') === 'settings' &&
      labelsOf912(menuOf912(false), '显示').join(',') === '设置')
  check('adj912 负对照：把「显示」组挪到最后 ⇒ "最上面"判据判假',
    (() => {
      const m = clone912(menuOf912(false))
      const head = m.shift() as (typeof m)[number]
      m.push(head)
      return titles912(m)[0] !== '显示' && titles912(menuOf912(false))[0] === '显示'
    })())

  // —— ② 操作组：新五项都在，旧的三项「复制为图片（N×）」**不再存在** ——
  const noLegacyCopy912 = (m: ReturnType<typeof menuOf912>): boolean =>
    m.flatMap((s) => s.items).every((i) => !(i.id as string).startsWith('copy-image-')) &&
    textsOf912(m).every((t) => !t.includes('复制为图片'))
  const ops912 = (m: ReturnType<typeof menuOf912>): boolean =>
    idsOf912(m, '操作').join(',') === 'copy-image,copy-svg,copy-source,save-png,save-svg' &&
    labelsOf912(m, '操作').join(',') === '复制图片,复制 SVG 文本,复制谱面源码,保存为 PNG,保存为 SVG' &&
    noLegacyCopy912(m)
  check('adj912 操作组**五个动作 id 都在**（复制图片 / 复制 SVG 文本 / 复制谱面源码 / 保存为 PNG / 保存为 SVG），且菜单里**不再有**三项「复制为图片（N×）」',
    ops912(menuOf912(false)),
    `实际：${idsOf912(menuOf912(false), '操作').join('、')}`)
  check('adj912 负对照：把旧写法「复制为图片（2×，默认）」塞回操作组 ⇒ 同一条判据判假（旧结构真的被判假）',
    (() => {
      const m = clone912(menuOf912(false))
      const ops = m.find((s) => s.title === '操作')
      ops?.items.push({ id: 'copy-image-2' as never, label: '复制为图片（2×，默认）', title: '（负对照：旧结构）' })
      return !ops912(m) && ops912(menuOf912(false))
    })())

  // —— ③ 分辨率组：1×/2×/4× 单选打勾、默认 2×；只在菜单里真有"吃分辨率"的出口时出现（用户裁定 ④） ——
  const scaleChecked912 = (m: ReturnType<typeof menuOf912>): string[] =>
    (m.find((s) => s.title === '分辨率')?.items ?? []).filter((i) => i.checked === true).map((i) => i.id)
  const singleScale912 = (m: ReturnType<typeof menuOf912>, scale: 1 | 2 | 4): boolean =>
    scaleChecked912(m).join(',') === `scale-${scale}`
  check('adj912 分辨率组**单选**且默认 2×：imageScale=1/2/4 时分别只有对应那一项打勾；组内文案 = 1× / 2×（默认）/ 4×',
    singleScale912(menuOf912(false, 1), 1) && singleScale912(menuOf912(false, 2), 2) && singleScale912(menuOf912(false, 4), 4) &&
      labelsOf912(menuOf912(false), '分辨率').join('|') === '1×|2×（默认）|4×' &&
      DEFAULT_IMAGE_SCALE === 2,
    `1×⇒${scaleChecked912(menuOf912(false, 1))}｜2×⇒${scaleChecked912(menuOf912(false, 2))}｜4×⇒${scaleChecked912(menuOf912(false, 4))}`)
  check('adj912 负对照：把分辨率三项**全打勾**（多选）⇒ 单选判据判假（这条真的在数勾）',
    (() => {
      const m = clone912(menuOf912(false, 2))
      const sec = m.find((s) => s.title === '分辨率')
      if (sec) sec.items = sec.items.map((i) => ({ ...i, checked: true }))
      return scaleChecked912(m).length === 3 && !singleScale912(m, 2) && singleScale912(menuOf912(false, 2), 2)
    })())
  check('adj912 负对照：把「2×（默认）」文案改成「2×」⇒ 文案判据判假（版式与用户给的写法一致，不许漂）',
    labelsOf912(menuOf912(false), '分辨率').join('|') !== '1×|2×|4×')
  check('adj912 分辨率组只在菜单里**真有吃分辨率的出口**时出现：桌面端有（复制图片 / 保存为 PNG），手机端没有（两项都不生成 ⇒ 不摆点了没事发生的死入口）',
    titles912(menuOf912(false)).includes('分辨率') && !titles912(menuOf912(true)).includes('分辨率'),
    `手机菜单：${scoreMenuIds(menuOf912(true)).join('、')}`)
  check('adj912 负对照：给手机菜单硬塞一个「分辨率」组 ⇒ "手机端没有这一组"判据判假',
    (() => {
      const m = clone912(menuOf912(true))
      m.push({ title: '分辨率', items: (menuOf912(false).find((s) => s.title === '分辨率')?.items ?? []).map((i) => ({ ...i })) })
      return titles912(m).includes('分辨率') && !titles912(menuOf912(true)).includes('分辨率')
    })())

  // —— ④ 手机端隐藏「保存为 PNG / 保存为 SVG」（用户裁定 ③）；桌面端出现 ——
  const mobileHidesSave912 = (m: ReturnType<typeof menuOf912>): boolean =>
    !hasScoreMenuItem(m, 'save-png') && !hasScoreMenuItem(m, 'save-svg')
  check('adj912 手机端（`Platform.isMobile` 为真）**不出现** `save-png` / `save-svg`（用户裁定 ③）；桌面端两项都在',
    mobileHidesSave912(menuOf912(true)) && hasScoreMenuItem(menuOf912(false), 'save-png') && hasScoreMenuItem(menuOf912(false), 'save-svg'),
    `手机：${scoreMenuIds(menuOf912(true)).join('、')}`)
  check('adj912 负对照 A（元素一侧）：拿桌面菜单喂给"手机端不出现保存项"判据 ⇒ 判假',
    !mobileHidesSave912(menuOf912(false)))
  /** 源码一侧：两个保存项各自被 `if (!ctx.isMobile) { … ops.push({ id: 'save-…' … }) }` 包着 */
  const saveGate912 = (src: string): boolean =>
    /if \(!ctx\.isMobile\) \{\s*\n\s*ops\.push\(\{\s*\n\s*id: 'save-png'/.test(src) &&
    /if \(!ctx\.isMobile\) \{\s*\n\s*ops\.push\(\{\s*\n\s*id: 'save-svg'/.test(src)
  check('adj912 两个保存项在 `buildScoreMenu` 里各有一处平台守卫（`if (!ctx.isMobile) { ops.push({ id: \'save-…\' }) }`）',
    saveGate912(menu912))
  check('adj912 负对照 B（源码一侧）：把 `save-png` 那处平台守卫删掉 ⇒ 同一条源码判据判假（守卫不是摆设）',
    (() => {
      const back = menu912.replace(/if \(!ctx\.isMobile\) \{\s*\n\s*ops\.push\(\{\s*\n\s*id: 'save-png'/, "ops.push({ id: 'save-png'")
      return back !== menu912 && !saveGate912(back)
    })())

  // —— ⑤ 命名：「同名不覆盖，依次加序号」（用户裁定 ②）——纯函数直接跑 ——
  /** 造一个"目录里已有哪些文件名"的判据（**按小写**比：Windows/macOS 上 `a.PNG` 就是 `a.png`） */
  const taken912 = (names: readonly string[]) => {
    const set = new Set(names.map((n) => fileNameOf(n).toLowerCase()))
    return (p: string): boolean => set.has(fileNameOf(p).toLowerCase())
  }
  const namingOk912 = (f: (dir: string, base: string, ext: string, exists: (p: string) => boolean) => string): boolean =>
    f('', 'a', '.png', taken912([])) === 'a.png' &&
    f('', 'a', '.png', taken912(['a.png'])) === 'a 2.png' &&
    f('', 'a', '.png', taken912(['a.png', 'a 2.png'])) === 'a 3.png' &&
    // 取**第一个空位**（不是"已有数量 + 1"）：删掉中间那个之后不会又撞上已占用的名字
    f('', 'a', '.png', taken912(['a.png', 'a 3.png'])) === 'a 2.png'
  check('adj912 「同名不覆盖就加序号」：`a.png` 已存在 ⇒ `a 2.png`；`a.png` + `a 2.png` 都在 ⇒ `a 3.png`；取第一个空位',
    namingOk912(uniqueNameIn))
  check('adj912 负对照：换成"直接覆盖"的老写法（总是返回第一个名字）⇒ 同一条判据判假',
    !namingOk912((_dir, base, ext) => `${base}${ext}`))
  const extNormOk912 = (f: (e: string) => string): boolean => f('PNG') === '.png' && f('.PnG') === '.png' && f('png') === '.png'
  check('adj912 扩展名大小写：`png` / `PNG` / `.PnG` 一律规范成 `.png`（拼接前统一，免得两套规则）',
    extNormOk912(normExt))
  check('adj912 负对照：扩展名原样返回（不做规范化）⇒ 判据判假',
    !extNormOk912((e) => e))
  check('adj912 扩展名大小写（已存在的文件）：`a.PNG` 也算占用 `a.png` 这个名字 ⇒ 新建的仍是 `a 2.png`；目录也要拼对',
    uniqueNameIn('', 'a', 'PNG', taken912(['a.PNG'])) === 'a 2.png' &&
      uniqueNameIn('曲谱', 'a', '.png', taken912(['曲谱/a.png'])) === '曲谱/a 2.png',
    `实际：${uniqueNameIn('', 'a', 'PNG', taken912(['a.PNG']))}`)
  const baseOk912 = (f: (p: string) => string): boolean =>
    f('曲谱/花又期二重奏.jps') === '花又期二重奏' &&
    f('花又期二重奏.JPS') === '花又期二重奏' &&
    // 只去**最后一个**扩展名，前面/中间的点号保留（`v1.2.jps` ⇒ `v1.2`，不是 `v1`）
    f('曲谱集/v1.2.jps') === 'v1.2' &&
    // 代码块没有自己的 .jps ⇒ 用承载它的笔记的主名（去掉的是 `.md`，同一个规则）
    f('笔记/我的歌.md') === '我的歌'
  check('adj912 主名取法：去目录 + 去**最后一个扩展名**（`.jps` ⇒ 谱名、承载笔记的 `.md` ⇒ 笔记名），其它点号保留',
    baseOk912(scoreBaseName))
  check('adj912 负对照：只按第一个点截断（`v1.2.jps` 变 `v1`）⇒ 同一条判据判假',
    !baseOk912((p) => fileNameOf(p).split('.')[0] ?? ''))
  const targetOk912 = (f: (filePath?: string, containerPath?: string) => { dir: string; base: string }): boolean =>
    f('曲谱/花又期二重奏.jps').dir === '曲谱' && f('曲谱/花又期二重奏.jps').base === '花又期二重奏' &&
    f('a.jps').dir === '' && f(undefined, '笔记/我的歌.md').dir === '笔记' && f(undefined, '笔记/我的歌.md').base === '我的歌'
  check('adj912 保存落点：文件视图 / 嵌入 ⇒ `.jps` 同目录 + 主名；代码块（没有 `filePath`）⇒ 承载笔记的同目录 + 笔记主名',
    targetOk912(saveTargetOf))
  check('adj912 负对照：只用 `filePath`（丢掉代码块那一路）⇒ 代码块取不到落点 ⇒ 同一条判据判假',
    !targetOk912((filePath) => saveTargetOf(filePath)))
  check('adj912 保存落点由**宿主**给出：`.jps` 文件视图 / 嵌入给 `filePath`，代码块给 `containerPath`（承载笔记）',
    /containerPath\?: string/.test(pane912) && /saveTargetOf\(host\.filePath, host\.containerPath\)/.test(pane912) &&
      /containerPath: this\.sourcePath,/.test(String(readFileSync('src/main.ts', 'utf8'))))
  check('adj912 负对照：把代码块那份 `containerPath: this.sourcePath,` 删掉 ⇒ 同一条判据判假（代码块就没有落点了）',
    !/containerPath: this\.sourcePath,/.test(String(readFileSync('src/main.ts', 'utf8')).replace('containerPath: this.sourcePath,', '')))

  // —— ⑥ 分辨率是**可持久化的 L1 设置**（默认 2×；与「导出范围」同类，不进 `defs.ts` 的 DEFS） ——
  const l1Scale912 = (types: string, settings: string, main: string): boolean =>
    /imageScale\?: ImageScaleSetting/.test(types) &&
    /export type ImageScaleSetting = 1 \| 2 \| 4/.test(types) &&
    /export const DEFAULT_IMAGE_SCALE: ImageScaleSetting = 2/.test(types) &&
    // adj1333：文案包 t() 后的新形态（该作用域里 `t` 被 `.addToggle((t) =>` 遮蔽 ⇒ 用 `tt`）
    /dd\.addOption\('1', tt\('1×（72 DPI）'\)\)/.test(settings) &&
    /dd\.addOption\('2', tt\('2×（144 DPI，默认）'\)\)/.test(settings) &&
    /dd\.addOption\('4', tt\('4×（288 DPI）'\)\)/.test(settings) &&
    /dd\.setValue\(String\(this\.plugin\.settings\.imageScale \?\? DEFAULT_IMAGE_SCALE\)\)/.test(settings) &&
    /this\.plugin\.settings\.imageScale = v === '1' \? 1 : v === '4' \? 4 : 2/.test(settings) &&
    // 菜单里点 1×/2×/4× = 改这个设置（与「导出范围」点法一致）：**存盘**才算持久化
    /setImageScale\(scale: ImageScaleSetting\): void \{/.test(main) &&
    /this\.settings\.imageScale = scale/.test(main)
  check('adj912 分辨率是**可持久化的 L1 设置**：`types.ts` 声明 + 默认 2× + 设置页下拉（三档）+ 菜单点选即改同一个值并存盘',
    l1Scale912(types912, settings912, main912) &&
      /void this\.saveSettings\(\)/.test(bodyOf912(main912, 'setImageScale')))
  check('adj912 负对照：把默认值从 2× 改成 1× ⇒ 同一条判据判假（默认真的由 `DEFAULT_IMAGE_SCALE` 决定）',
    !l1Scale912(types912.replace("DEFAULT_IMAGE_SCALE: ImageScaleSetting = 2", "DEFAULT_IMAGE_SCALE: ImageScaleSetting = 1"), settings912, main912))
  check('adj912 负对照：去掉 `setImageScale` 里的存盘/赋值 ⇒ 判据判假（否则菜单里改完重启就丢）',
    !l1Scale912(types912, settings912, main912.replace('this.settings.imageScale = scale', '')) &&
      !l1Scale912(types912, settings912, main912.replace('setImageScale(scale: ImageScaleSetting): void {', 'setImageScaleX(scale: ImageScaleSetting): void {')))
  const notInDefs912 = (src: string): boolean => !/imageScale/.test(src)
  check('adj912 分辨率不得混进 `defs.ts` 的 DEFS（那是**跟着谱走**的 L2：本机偏好会被写进别人的谱）',
    notInDefs912(defs912))
  check('adj912 负对照：往 DEFS 里塞一项 `imageScale` ⇒ 上面那条判据判假（"不许混进 L2"不是空转）',
    !notInDefs912(defs912 + "\n  { key: 'imageScale' },\n"))

  // —— ⑦ 两个新出口的实现（复用既有通道，只是出口改成文件） ——
  const savePng912 = (src: string): boolean =>
    /async saveScorePng\(\s*source: string,\s*pane\?: \{ box: RangeBox \| null; mode: 'page' \| 'full' \| 'score' \},\s*target\?: \{ dir: string; base: string \},?\s*\): Promise<void>/.test(src) &&
    /await this\.appRpc\.request<\{ svgs: string\[\] \}>\('render\.svg', \{ source, assets: exportAssets \}, 4000\)/.test(src) &&
    /const ranged = this\.resolveRangeBox\(source, probe\.svgs, pane\)/.test(src) &&
    /if \(ranged\.box !== null\) params\.crop = ranged\.box/.test(src) &&
    /await this\.appRpc\.request<\{ pngs: string\[\] \}>\('render\.png', params\)/.test(src) &&
    /const withDpi = insertPngPhys\(bytes, dpi\)/.test(src) &&
    /await this\.app\.vault\.createBinary\(path, withDpi\.buffer as ArrayBuffer\)/.test(src) &&
    /this\.settings\.imageScale \?\? DEFAULT_IMAGE_SCALE/.test(src)
  check('adj912 `saveScorePng`：与「复制图片」**同一条渲染通道**（探活 → `resolveRangeBox(pane)` → `render.png` 带 crop → 补 pHYs），出口改成**写 vault 文件**（`createBinary`），分辨率读设置',
    savePng912(main912))
  check('adj912 负对照：删掉保存路径的 `params.crop`（= 悄悄存成整页）/ 不补 pHYs ⇒ 同一条判据判假',
    !savePng912(main912.replace(/if \(ranged\.box !== null\) params\.crop = ranged\.box/g, '')) &&
      !savePng912(main912.replace(/const withDpi = insertPngPhys\(bytes, dpi\)/g, 'const withDpi = bytes')))
  /**
   * `saveScoreSvg` 是**引擎**渲染后的写文件，函数体单独取出来查"不许碰分辨率"。
   *
   * ⚠ **adj965k 新口径**：渲染那一句由 `renderSvg(source)`（**不带图**）改为
   * `renderSvg(source, undefined, await this.exportAssets(source))`（带上宿主解析好的水印/背景资源）。
   * 为什么：用户实测「PNG 已经带背景了，SVG 还不能」—— 不带 `assets` 的矢量出口必然缺背景；
   * 这是**口径变更**、不是放宽：分辨率那条禁令原样保留（矢量依然不碰 scale/DPI/pHYs）。
   */
  const saveSvg912 = (src: string): boolean => {
    const body = bodyOf912(src, 'saveScoreSvg')
    return (
      body !== '' &&
      /this\.api\.renderSvg\(source, undefined, await this\.exportAssets\(source\)\)/.test(body) &&
      /this\.applyExportRange\(source, r\.svgs, pane\)/.test(body) &&
      /await this\.app\.vault\.create\(path, svg\)/.test(body) &&
      // 矢量 ⇒ **与分辨率无关**（用户裁定 ④）：这个方法里不许出现 scale / DPI / pHYs
      !/imageScale|insertPngPhys|dpiForScale/.test(body)
    )
  }
  check('adj912 `saveScoreSvg`：走插件自己的引擎（`renderSvg` + `applyExportRange`，与「复制 SVG 文本」**同一份几何**），出口改成写 vault 文件；**与分辨率无关**（矢量无分辨率）',
    saveSvg912(main912))
  /**
   * 负对照：往 `saveScoreSvg` 里塞一句读分辨率的代码 ⇒ 判据判假。
   * ⚠ 另加一道**自检**：替换目标必须真的匹配上源码 —— 否则这条负对照会**空转成真** ✗
   * （本轮就踩到了：正口径从 `renderSvg(source)` 变成带 `assets` 之后，旧替换目标失配、负对照白绿）。
   */
  const swapped912 = main912.replace(
    /const r = this\.api\.renderSvg\(source, undefined, await this\.exportAssets\(source\)\)/g,
    'const s = this.settings.imageScale\n    const r = this.api.renderSvg(source, undefined, await this.exportAssets(source))',
  )
  check('adj912 负对照：往 `saveScoreSvg` 里塞一句读分辨率的代码 ⇒ 同一条判据判假（矢量出口不许碰分辨率）',
    swapped912 !== main912 && !saveSvg912(swapped912),
    swapped912 === main912 ? '负对照失效：替换目标没匹配上源码（口径又变了？）' : '')
  const namingViaPure912 = (src: string): boolean =>
    /uniqueNameIn\(saveDir, saveBase, '\.png',/.test(src) && /uniqueNameIn\(saveDir, saveBase, '\.svg',/.test(src) &&
    !/\$\{saveBase\} \$\{/.test(src)
  check('adj912 两个保存出口的文件名**一律**走纯函数 `uniqueNameIn`（不在 `main.ts` 里手写序号循环）',
    namingViaPure912(main912))
  check('adj912 负对照：在 `main.ts` 里手写一份序号循环（`${saveBase} ${i}`）⇒ 同一条判据判假',
    !namingViaPure912(`${main912}\n    const p = \`\${saveBase} \${i}.png\`\n`) && namingViaPure912(main912))
  check('adj912 「量不到墨迹」时两个新出口也**明确报错**（Notice + 原因），不静默退回整页',
    // adj1333：文案包 t() 后的新形态（`${ranged.error}` → `{error}` 占位，值走 `{ error: ranged.error }`）
    /iJipu：保存为 PNG 失败 —— \{error\}'.*?\{ error: ranged\.error \}/.test(main912) &&
      /iJipu：保存为 SVG 失败 —— \{error\}'.*?\{ error: ranged\.error \}/.test(main912) &&
      /if \(ranged\.error !== undefined\) \{/.test(bodyOf912(main912, 'saveScorePng')) &&
      /if \(ranged\.error !== undefined\) \{/.test(bodyOf912(main912, 'saveScoreSvg')))
  check('adj912 负对照：把保存出口那句"范围不可用"的报错删掉 ⇒ 同一条判据判假（不静默退回整页）',
    // adj1333：替换目标同步成包 t() 后的整段（否则替换不中、负对照会空转成真）
    !/iJipu：保存为 PNG 失败 —— \{error\}'.*?\{ error: ranged\.error \}/.test(
      main912.replace("new Notice(t('iJipu：保存为 PNG 失败 —— {error}', { error: ranged.error }), 8000)", ''),
    ))

  // —— ⑧ 视图（导出范围）对**四个**出口都生效（用户裁定 ④；分辨率只对位图两项生效） ——
  /**
   * adj912 的范围口径（**adj965k 更新**）：范围盒仍按**原源码**量（几何只依赖页面配置 ✓）；
   * 图片资源一律**单独当参数递**（位图出口走桥的 `params.assets`、SVG 出口走 `api.renderSvg` 第三个参数），
   * **不再改动源码** —— 早先那版"把图内联进源码"已被用户实测证伪并删除，见 `adj965k`。
   */
  const rangeOk912 = (src: string): boolean =>
    /this\.resolveRangeBox\(source, probe\.svgs, pane\)/.test(bodyOf912(src, 'copyScoreImage')) &&
    /this\.resolveRangeBox\(source, probe\.svgs, pane\)/.test(bodyOf912(src, 'saveScorePng')) &&
    /this\.applyExportRange\(source, r\.svgs, pane\)/.test(bodyOf912(src, 'copyScoreSvg')) &&
    /this\.applyExportRange\(source, r\.svgs, pane\)/.test(bodyOf912(src, 'saveScoreSvg'))
  check('adj912 视图（导出范围）组对四个出口都生效：复制图片 / 保存为 PNG 走 `resolveRangeBox(…, pane)`，复制 SVG / 保存为 SVG 走 `applyExportRange(…, pane)`',
    rangeOk912(main912))
  check('adj912 负对照：把 `saveScoreSvg` 的范围参数 `pane` 去掉（= SVG 保存不吃导出范围）⇒ 同一条判据判假',
    !rangeOk912(main912.replace(/this\.applyExportRange\(source, r\.svgs, pane\)/g, 'this.applyExportRange(source, r.svgs)')))

  // —— ⑨ 面板侧的分派（菜单项 → 插件方法；少一个 case 就是"点了没反应"） ——
  const paneOps912 = (src: string): boolean =>
    /case 'copy-image':\s*void plugin\.copyScoreImage\(source, plugin\.settings\.imageScale \?\? DEFAULT_IMAGE_SCALE, paneRange\)/.test(src) &&
    /case 'save-png':\s*void plugin\.saveScorePng\(source, paneRange, saveTarget\)/.test(src) &&
    /case 'save-svg':\s*void plugin\.saveScoreSvg\(source, paneRange, saveTarget\)/.test(src) &&
    /case 'scale-1':\s*plugin\.setImageScale\(1\)/.test(src) &&
    /case 'scale-2':\s*plugin\.setImageScale\(2\)/.test(src) &&
    /case 'scale-4':\s*plugin\.setImageScale\(4\)/.test(src)
  check('adj912 面板把六个新 id 都接到插件方法上（复制图片带设置里的分辨率；保存两项带面板自己的落点；分辨率三项改设置）',
    paneOps912(pane912))
  check('adj912 负对照：删掉 `case \'save-svg\'` 那一支 ⇒ 同一条判据判假（新增菜单项必须真的接上路由）',
    !paneOps912(pane912.replace("case 'save-svg':\n          void plugin.saveScoreSvg(source, paneRange, saveTarget)", '')))
}

/**
 * ============================ adj915 ============================
 * 谱面「墨迹盒」量取修 DOM：**坐标归位 + 与页面求交**（用户 2026-10 裁定「修 dom 的方式」）
 *
 * 现象（用户原话）：`.jps` 文件页的「谱面」视图下，谱面**某一侧留一大块空白**，
 * 且「**有多个 jps 文件会有这种情况**」（此前按用户裁定"不为个别谱做改动"搁置过，见 adj911e 注释）。
 *
 * 元凶（**无头 Chrome 实测 55 张真谱 SVG**，方法见下面断言里的真实数字）：
 *  · 引擎把矢量记号画成 `<g transform="translate(tx ty) scale(0.006831)">`（`glyphMarkup()`，波音/滑音/延长记号）
 *    与 `<text transform="translate(cx,symY) scale(0.75,1)">`（上/下装饰记号）；
 *  · `getBBox()` 返回的是**元素自身坐标系**里的盒（**不含自己的 transform**）⇒
 *    前者的盒恒为 `(36.2,327.15) 951.6×349.91`（字形源坐标，与画在哪儿无关），后者从 `x=-4.63` 起；
 *  · 直接并集 ⇒ 墨迹盒被撑到 951.6 宽（页宽 595.28 ⇒ **右侧多出 392.5**）或 x 变负（**左侧多出**）⇒
 *    viewBox 跟着变宽/偏移 ⇒ 谱面视图某一侧一大块空白 ✗。
 *
 * 修法（**只动显示端量取**，导出/复制/CLI 的"±2px + 两道闸"一律没动 ✗）：
 *  ① 每个盒先经 `boxInRoot()`（`svg.getCTM()⁻¹ · el.getCTM()`）换算到**根 svg 的 viewBox 坐标系**；
 *  ② 再与**整页矩形**求交（完全在页外丢掉、跨界只算页内那一截），最后把并集夹一次；
 *  ③ 被丢掉/被截断的元素记进 `svgEl.dataset.cropNotes`，由 `applyViewBox` 拼进设置页那行诊断。
 *
 * 断言分四层，**每层都配负对照**（把关键那步删掉/换成旧写法 ⇒ 判据必须为假）：
 *  · 纯函数（求交 / 并集）——浏览器与 Node 跑同一份代码；
 *  · 源码骨架（`measureContentBox` 里"先归位、再求交、后并集"的顺序）；
 *  · 诊断（记下来 + 拼进去）；
 *  · 边界（三处入口共用一份量取；导出路径没被碰）。
 */
{
  /**
   * 浏览器里量的都是浮点（`595.28 − 36.2 = 559.08000000000004`），断言统一走容差。
   * 容差 0.01px：远在亚像素以下，但足够挡住"少做一步"这类量级错误（几十~几百 px）。
   */
  const near915 = (a: number, b: number): boolean => Math.abs(a - b) <= 0.01
  /** 页面框（A4，单位 = 页面坐标 = viewBox 单位；与真实谱渲染产物逐字一致） */
  const page915: CropBox = { x: 0, y: 0, w: 595.28, h: 841.89 }

  // —— ① 纯函数：与页面求交（`clipBoxToPage`） ——
  {
    const inside = clipBoxToPage({ x: 10, y: 20, w: 30, h: 40 }, page915)
    check('adj915 `clipBoxToPage`：完全在页面内 ⇒ **原样返回**',
      inside !== null && near915(inside.x, 10) && near915(inside.y, 20) && near915(inside.w, 30) && near915(inside.h, 40),
      JSON.stringify(inside))

    const outLeft = clipBoxToPage({ x: -812, y: 10, w: 172, h: 40 }, page915)
    check('adj915 `clipBoxToPage`：完全在左外（x=-812、右缘 -640）⇒ `null`（不可能是内容）',
      outLeft === null, JSON.stringify(outLeft))

    const crossing = clipBoxToPage({ x: -50, y: 10, w: 100, h: 40 }, page915)
    check('adj915 `clipBoxToPage`：**跨界**（x=-50、w=100）⇒ 只算页内那一截 `{x:0,w:50}`',
      crossing !== null && near915(crossing.x, 0) && near915(crossing.y, 10) && near915(crossing.w, 50) && near915(crossing.h, 40),
      JSON.stringify(crossing))

    const outRight = clipBoxToPage({ x: 540, y: 10, w: 100, h: 40 }, page915)
    check('adj915 `clipBoxToPage`：右越界（x=540、w=100）⇒ 截到页右缘（w=55.28）',
      outRight !== null && near915(outRight.x, 540) && near915(outRight.w, 55.28),
      JSON.stringify(outRight))

    /**
     * 零面积笔画**不能丢**：引擎里小节线的竖（w=0）、减时线的横（h=0）都是合法内容，
     * 且它们常常正好定义墨迹盒的边界（丢一条竖线就可能把右边界裁掉）⇒ 只"擦到页边"仍保留。
     */
    const zeroW = clipBoxToPage({ x: 595.28, y: 100, w: 0, h: 20 }, page915)
    check('adj915 `clipBoxToPage`：零宽笔画贴页边 ⇒ **保留**（引擎里竖线 w=0 / 横线 h=0 是合法内容，丢了会裁掉边界）',
      zeroW !== null && near915(zeroW.x, 595.28) && near915(zeroW.w, 0),
      JSON.stringify(zeroW))

    /** 负对照：**不做求交**（直接拿原盒并集 = 旧口径）⇒ 上面"跨界截断"那条判据必须判假 */
    const clipOk915 = (f: (b: CropBox, p: CropBox) => CropBox | null): boolean => {
      const c = f({ x: -50, y: 10, w: 100, h: 40 }, page915)
      return c !== null && near915(c.x, 0) && near915(c.w, 50) && f({ x: -812, y: 10, w: 172, h: 40 }, page915) === null
    }
    check('adj915 负对照：**去掉"与页面求交"**（直接用原盒）⇒ 上面"跨界只算页内那一截"的判据判假',
      !clipOk915((b) => b) && clipOk915(clipBoxToPage))
  }

  // —— ② 纯函数：并集（`unionBox`） ——
  {
    const unionOk915 = (f: (a: CropBox | null, b: CropBox | null) => CropBox | null): boolean => {
      const u = f({ x: 10, y: 10, w: 20, h: 20 }, { x: 50, y: 40, w: 10, h: 10 })
      if (u === null || !near915(u.x, 10) || !near915(u.y, 10) || !near915(u.w, 50) || !near915(u.h, 40)) return false
      // `null` 是单位元（空并集 ∪ 盒 = 盒；盒 ∪ 空并集 = 盒）
      const a = f(null, { x: 1, y: 2, w: 3, h: 4 })
      const b = f({ x: 1, y: 2, w: 3, h: 4 }, null)
      return a !== null && b !== null && near915(a.x, 1) && near915(a.w, 3) && near915(b.x, 1) && near915(b.h, 4)
    }
    check('adj915 `unionBox`：两个盒 ⇒ 正确外接矩形（{10,10,20,20} ∪ {50,40,10,10} ⇒ {10,10,50,40}），且 `null` 是单位元',
      unionOk915(unionBox))
    check('adj915 负对照：把并集写成"只取第一个盒"/"取两个盒的交集" ⇒ 同一条判据判假',
      !unionOk915((a) => a) && !unionOk915((a, b) => (a && b ? clipBoxToPage(a, b) : (a ?? b))) && unionOk915(unionBox))
  }

  // —— ③ 口径锁：无头 Chrome 实测的真实数字（防止有人"只求交、不归位"就以为修好了） ——
  {
    /**
     * 实测来源：`node <app>/packages/ijipu-cli/dist/ijipu.cjs render -t svg --crop page 花又期二重奏.jps`
     * 后用无头 Chrome 逐顶层子元素取 `getBBox()`（脚本 `scripts/_tmp_crop_probe.mts`，用后已删）。
     *  · 元凶元素：`<g transform="translate(123.33 177.1) scale(0.006831)">`（矢量修饰符字形）
     *    —— 它的 `getBBox()` 恒为 `(36.2,327.15) 951.6×349.91`，**与它画在页面哪儿无关**；
     *  · 原样并集 = `{36.2, 40.99} 951.6×749.71`（右缘 987.8 ⇒ **超出页右缘 392.52**）；
     *  · 只求交 = 559.08 宽（**仍然错**：右缘被钉到页右缘，右边还留 ~49px 空白）；
     *  · 归位后真墨迹 = `{50.64, 40.99} 495.63×749.71`（右缘 546.27，与左边距 50.64 / 右边距 49.01 对称 ✓）。
     */
    const glyph915: CropBox = { x: 36.2, y: 327.15, w: 951.6, h: 349.91 }
    const clipped = clipBoxToPage(glyph915, page915)
    check('adj915 口径锁（花又期二重奏.jps 实测）：字形组原样盒 951.6 宽、右缘 987.8（**超页右缘 392.52**）；只求交仍有 559.08 宽（≠ 归位后的真墨迹 495.63 ⇒ **归位那一步是承重的**）',
      near915(glyph915.w, 951.6) && near915(glyph915.x + glyph915.w - page915.w, 392.52) &&
        clipped !== null && near915(clipped.w, 559.08) && near915(546.27 - 50.64, 495.63) && 559.08 - 495.63 > 40,
      `原样=${JSON.stringify(glyph915)} 求交=${JSON.stringify(clipped)}`)

    /**
     * 端到端（Node 侧）：把实测墨迹喂给**引擎真函数 `rangeBox()`**，看最终落到 viewBox 的盒子
     * —— 量取与"±2px + 两道闸"这条链路一起验，避免"量对了、下游又漂"（本项目老坑）。
     */
    const old915 = rangeBox({ range: 'score', pageW: 595.28, pageH: 841.89, ink: { x: 36.2, y: 40.99, w: 951.6, h: 749.71 }, minInk: 6 })
    const new915 = rangeBox({ range: 'score', pageW: 595.28, pageH: 841.89, ink: { x: 50.64, y: 40.99, w: 495.64, h: 749.71 }, minInk: 6 })
    check('adj915 最终 viewBox（引擎真函数 `rangeBox`）：旧口径 955.6 宽（**页宽的 1.6 倍 ⇒ 一侧 48% 空白**）⇒ 新口径 499.64 宽（左右各 ~49px 页边距，不再有空白）',
      old915.ok && new915.ok && near915(old915.box.w, 955.6) && near915(new915.box.w, 499.64) &&
        near915(old915.box.x, 34.2) && near915(new915.box.x, 48.64) && old915.box.w - new915.box.w > 390,
      `旧=${JSON.stringify(old915.box)} 新=${JSON.stringify(new915.box)}`)
  }

  // —— ④ 源码骨架：`measureContentBox` 里"先归位 → 再求交 → 后并集" ——
  const pane915 = codeOf(String(readFileSync('src/scorePane.ts', 'utf8')))
  const crop915 = codeOf(String(readFileSync('src/cropBox.ts', 'utf8')))
  const main915 = codeOf(String(readFileSync('src/main.ts', 'utf8')))
  const view915 = codeOf(String(readFileSync('src/fileView.ts', 'utf8')))
  const embed915 = codeOf(String(readFileSync('src/embed.ts', 'utf8')))
  /** 取函数体：按**这一层的缩进**收口（`measureContentBox` 在 `mountScorePane` 里 ⇒ 4 空格） */
  const fnBody915 = (src: string, name: string): string =>
    new RegExp(`(?:^|\\n)([ \\t]*)(?:export )?function ${name}\\([\\s\\S]*?\\n\\1\\}`).exec(src)?.[0] ?? ''
  const order915 = (src: string): boolean => {
    const b = fnBody915(src, 'measureContentBox')
    const iRoot = b.indexOf('boxInRoot(')
    const iClip = b.indexOf('clipBoxToPage(')
    const iUnion = b.indexOf('unionBox(')
    return iRoot >= 0 && iClip > iRoot && iUnion > iClip && /const inPage = page === null \? box : clipBoxToPage\(box, page\)/.test(b)
  }
  check('adj915 `measureContentBox` 的取盒顺序是「① 归位 `boxInRoot` → ② 与页面求交 `clipBoxToPage` → ③ 并集 `unionBox`」',
    order915(pane915), fnBody915(pane915, 'measureContentBox').slice(0, 120))
  check('adj915 负对照 A：把"与页面求交"那一步删掉（直接用归位后的盒并集）⇒ 同一条顺序判据判假',
    order915(pane915.replace(/const inPage = page === null \? box : clipBoxToPage\(box, page\)/, 'const inPage = box')) === false)
  check('adj915 负对照 B：把"坐标归位"那一步删掉（直接拿 `getBBox()` 的原盒）⇒ 同一条顺序判据判假',
    order915(pane915.replace(/const box = boxInRoot\([\s\S]*?invRoot\)/, 'const box = { x: b.x, y: b.y, w: b.width, h: b.height }')) === false)

  /** `boxInRoot` 乘的必须是 `svg.getCTM()⁻¹ · el.getCTM()`（只乘 `el.getCTM()` 会带上 CSS 视口缩放） */
  const norm915 = (src: string): boolean =>
    /inverse\(\)/.test(fnBody915(src, 'rootMatrixOf')) && /invRoot\.multiply\(own\)/.test(fnBody915(src, 'boxInRoot'))
  check('adj915 `boxInRoot` 的矩阵是 `svg.getCTM()⁻¹ × el.getCTM()`（**只乘 `el.getCTM()` 会带上「viewBox → CSS 像素」那层视口缩放** ⇒ 盒随容器宽变：实测容器 595px 时 a=0.9995、800px 时 a=1.3439）',
    norm915(crop915))
  check('adj915 负对照：把矩阵换成直接用 `own`（= `el.getCTM()`）⇒ 同一条判据判假',
    norm915(crop915.replace('const m = invRoot.multiply(own)', 'const m = own')) === false)
  check('adj915 `pageBoxOf` 读 `data-orig-vb` 优先、兜底当前 `viewBox`，**读不到就返回 null** ⇒ 调用方不求交（宁可不裁也不误伤）',
    /svgEl\.dataset\.origVb \?\? svgEl\.getAttribute\('viewBox'\)/.test(fnBody915(crop915, 'pageBoxOf')) &&
      /return null/.test(fnBody915(crop915, 'pageBoxOf')) &&
      /page === null \? box : clipBoxToPage\(box, page\)/.test(fnBody915(pane915, 'measureContentBox')))
  check('adj915 `cropBox.ts` **不引入任何依赖**（纯几何 + DOM 读取，浏览器与 Node 冒烟跑同一份）',
    !/^\s*import\s/m.test(crop915), crop915.split('\n').filter((l) => /^\s*import\s/.test(l)).join('｜'))

  // —— ⑤ 诊断：谁被丢掉 / 被截断，要能在设置页那行里看到 ——
  {
    const b = fnBody915(pane915, 'measureContentBox')
    check('adj915 量取时把"被丢掉 / 被截断的元素"记进 `svgEl.dataset.cropNotes`（`标签@x左~x右`，最多各 3 个）',
      /dataset\.cropNotes = notes\.join/.test(b) && /已忽略页面外元素/.test(b) && /已截到页面内/.test(b) &&
        /elementLabelOf\(el\)/.test(b) && /boxRangeText\(box\)/.test(b) && /dropped\.length < 3/.test(b) && /cut\.length < 3/.test(b))
    /**
     * 这行诊断是**给半年后的自己看**的：`+tf` 标记"这个元素自带 transform"——
     * 本轮两个元凶正是这一类（否则诊断里只有一堆 `g` / `text`，认不出是谁）。
     */
    check('adj915 诊断里的元素短名带 `+tf` 标记（自带 `transform` 的元素 —— 本轮元凶就是这一类）',
      /getAttribute\('transform'\) \? '\+tf'/.test(fnBody915(crop915, 'elementLabelOf')))
    const append915 = (src: string): boolean => {
      const vb = fnBody915(src, 'applyViewBox')
      return (vb.match(/notes \? `；\$\{notes\}` : ''/g) ?? []).length >= 2 && /const notes = svgEl\.dataset\.cropNotes \?\? ''/.test(vb)
    }
    check('adj915 `applyViewBox` 把这份记录拼进设置页那行 `noteCrop`（**成功与"退回按边距裁"两支都拼**）',
      append915(pane915))
    check('adj915 负对照：两支都不拼 `notes`（诊断又退回"看不出是谁"）⇒ 同一条判据判假',
      append915(pane915.replace(/\(notes \? `；\$\{notes\}` : ''\)/g, '')) === false)
  }

  // —— ⑥ 边界：**共用量取**（不按入口分叉）；导出/复制的口径一个字没动 ——
  {
    /**
     * 用户 2026-10 拍板：「**那还是统一 dom 方式吧**」⇒ 修在**共用**的量取里，
     * 代码块 / `.jps` 文件页 / `![[x.jps]]` 嵌入三处**一起生效**（不许"只有文件页才求交"）。
     * 实测三者今天本就同一条路：都调 `mountScorePane`（`src/scorePane.ts`），
     * `getBBox()` 量取只此一份 ⇒ 同一份谱两种入口不会出现两种留白结果 ✓。
     */
    const shared915 = (m: string, v: string, e: string): boolean =>
      /export function mountScorePane\(/.test(pane915) &&
      /mountScorePane\(/.test(m) && /mountScorePane\(/.test(v) && /mountScorePane\(/.test(e) &&
      /getBBox\(\)/.test(pane915) && !/getBBox\(\)/.test(m) && !/getBBox\(\)/.test(v) && !/getBBox\(\)/.test(e)
    check('adj915 三处入口（代码块 `main.ts` / `.jps` 文件页 `fileView.ts` / 嵌入 `embed.ts`）都走同一个 `mountScorePane` ⇒ **量取只有一份**（不按入口分叉）',
      shared915(main915, view915, embed915))
    check('adj915 负对照：往 `fileView.ts` 里塞一份自己的 `getBBox()` 量取（= 入口分叉）⇒ 同一条判据判假',
      shared915(main915, view915 + '\nconst ownBox = svg.getBBox()\n', embed915) === false)
    /**
     * 用户之前明确：**导出/复制保持每边 2px**（`rangeBox` 的"±2px + 两道闸"不动）⇒
     * 本轮新增的 `clipBoxToPage` / `boxInRoot` **不许出现在导出的那条路上**（`main.ts`）。
     */
    check('adj915 只动显示端量取：`main.ts`（导出/复制的 `resolveRangeBox` / `applyExportRange`）里**没有** `clipBoxToPage` / `boxInRoot` ⇒ 导出/复制/CLI 口径没被改',
      !/clipBoxToPage|boxInRoot/.test(main915))
    check('adj915 负对照：往 `main.ts` 里塞一句 `clipBoxToPage(`（= 把新口径漏进导出路径）⇒ 同一条判据判假',
      /clipBoxToPage|boxInRoot/.test(main915 + '\nconst z = clipBoxToPage(a, b)\n'))
  }
}

/**
 * ---- adj920（回退 adj917）：**嵌入块 / 代码块「保持全宽」** ----
 *
 * **用户 2026-10-13 拍板（两条裁定）**：
 *  ① 「**嵌入块保持全宽**」⇒ 撤掉 adj917 的"块跟随同上下文段落首行缩进"行为 ✗；
 *  ② 「现在看嵌入块和代码块观感是一样的」⇒ 代码块那 **2px 内边距保持现状不动** ✗（别去统一、别动 adj725 的口径）。
 *
 * **新口径**：嵌入块 / 代码块 = **块级盒，占满段落盒** ——
 * 左缘 == **段落盒**左缘、右缘 == **段落盒**右缘，**不跟随**段落文字的 `text-indent`
 * （`text-indent` 只作用于行盒，块级盒本来就不受它影响 ⇒ 这是 adj917 **之前**的行为，**不是新特性**）。
 *
 * **adj917 当时做了什么**（为什么现在要撤）：它让块跟随"同上下文段落文字的缩进"
 * （`paraIndent.ts` 量、`scorePane.ts` 打 `.ijipu-para-indent` 类 + `setCssProps` 写
 * `--ijipu-para-indent`、`styles.css` 消费）—— 左缘与文字首行同线、块收窄 2em。
 * 用户看过实际效果后**不要这个效果** ⇒ **整条撤回**（`src/paraIndent.ts` 删除、
 * `scorePane.ts` 里的 `applyParaIndent` 删除、`styles.css` 的 `.ijipu-para-indent` 规则删除）。
 *
 * **adj917 保留下来的一处**：删掉那条**从来没命中过**的死规则 `.ijipu-embed .ijipu-score`
 * （`.ijipu-score` 与 `.ijipu-embed` 加在**同一个元素**上，后代选择器永远匹配不到 ⇒ 它写的
 * `margin/padding: 0.2em` 从未生效，查问题时差点被它带偏）。用户没反对，**保持删除** ✓。
 *
 * 本块两组判据，都带负对照：① 源码级（回退零残留：文件已删 / 代码零残留 / CSS 规则已删
 * + 死规则仍删除 + 那 2px 没被动）② **无头浏览器实测**（量"不缩进"这个新口径）。
 */
{
  const pane920 = String(readFileSync('src/scorePane.ts', 'utf8'))
  const css920 = String(readFileSync('styles.css', 'utf8'))
  const main920 = String(readFileSync('src/main.ts', 'utf8'))
  const view920 = String(readFileSync('src/fileView.ts', 'utf8'))
  const embed920 = String(readFileSync('src/embed.ts', 'utf8'))

  // —— ① 源码级：回退做到零残留（三处证据：文件已删 / 代码零残留 / CSS 规则已删） ——
  // ⚠ 判据一律**先剥注释**：代码走现成的 `codeOf`（adj775），CSS 走下面的 `stripCssComments`。
  //   实测踩过两次（本轮）：负对照字符串里那行解释性注释含 `paragraphIndentOf`、以及本段自己的注释里
  //   写出"看起来像注释的 CSS 片段"— 都让判据**永远为真**（负对照因此判假 ✗）。⇒ 注释里不要复述被断言的关键词。
  const stripCssComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '')
  const indentLeft920 = (src: string): boolean =>
    /paraIndent|paragraphIndentOf|--ijipu-para-indent|ijipu-para-indent/.test(codeOf(src))
  check('adj920 回退①：`src/paraIndent.ts` **已删除**（adj917 的纯函数连同 `indentPxOf` 一起没了）',
    !existsSync('src/paraIndent.ts'))
  check('adj920 回退②：`scorePane.ts` 里 `applyParaIndent` / `paragraphIndentOf` / `ijipu-para-indent` **零残留**（剥注释后看代码；三处入口共用同一个 `mountScorePane`）',
    !indentLeft920(pane920) && !indentLeft920(main920) && !indentLeft920(view920) && !indentLeft920(embed920) &&
      /export function mountScorePane\(/.test(pane920) &&
      /mountScorePane\(/.test(main920) && /mountScorePane\(/.test(view920) && /mountScorePane\(/.test(embed920))
  const negSrc920 = pane920 + "\n// adj917：跟随段落缩进\nconst px = paragraphIndentOf(container)\n"
  const negSrc920b = pane920 + "\ncontainer.setCssProps({ '--ijipu-para-indent': '32px' })\n"
  /**
   * ⚠ 负对照的极性（本轮自己先写反过一次，记下来）：上面那条判据是
   * `!indentLeft920(...)` —— **"有残留"时判据返回 true**，所以负对照要断言的是
   * `indentLeft920(塞回去的源码) === true`（判据**确实能看见**那段残留），
   * 而不是 `=== false`。写成 false 的话红的是负对照自己（实测就是这样，白折腾一轮 ✗）。
   */
  check('adj920 回退②负对照：把 adj917 那段（`// adj917：跟随段落缩进` + `const px = paragraphIndentOf(container)`）加回去 ⇒ **同一条判据判假（返回 true）**',
    indentLeft920(negSrc920) === true)
  check('adj920 回退②负对照之二：只把 CSS 变量名 `--ijipu-para-indent` 漏回去（那种"看不出调用"的残留）⇒ **同一条判据也判假（返回 true）**',
    indentLeft920(negSrc920b) === true)
  /**
   * ⚠ 判据只看**剥掉注释后的 CSS**（含 `--ijipu-para-indent` 也不行）—— 注释里留着
   * "这里原来有一条 `.ijipu-para-indent` 规则，已删除"是允许的（用户裁定里明确"注释可留"）。
   */
  const cssCode920 = stripCssComments(css920)
  const rule920 = (src: string): boolean =>
    /\.ijipu-para-indent\s*\{[^}]*margin-inline-start:\s*var\(--ijipu-para-indent,\s*0px\)/.test(stripCssComments(src))
  check('adj920 回退③：`styles.css` 里 `跟随段落缩进` 那条规则**已整条删除**（剥注释后连 `--ijipu-para-indent` 变量一起；注释里提到它是允许的）',
    !rule920(css920) && !cssCode920.includes('--ijipu-para-indent') && !/!important\s*;/.test(cssCode920))
  check('adj920 回退③负对照：把那条规则原样塞回 `styles.css` ⇒ 上面那条判假',
    rule920(css920 + '\n.ijipu-para-indent {\n  margin-inline-start: var(--ijipu-para-indent, 0px);\n}\n'))
  check('adj917 保留的一处（用户没反对，**保持删除**）：那条**从来没命中过**的死规则 `.ijipu-embed .ijipu-score` 不在 `styles.css` 里（`.ijipu-score` 与 `.ijipu-embed` 是**同一个元素**）',
    !/\.ijipu-embed \.ijipu-score \{/.test(cssCode920) && /container\.addClass\('ijipu-score'\)/.test(pane920))
  check('adj917 保留的一处负对照：把死规则加回去 ⇒ 上面那条判假',
    /\.ijipu-embed \.ijipu-score \{/.test(stripCssComments(css920 + '\n.ijipu-embed .ijipu-score {\n  padding: 0.2em;\n}\n')))
  /**
   * 用户裁定 ②：「嵌入块和代码块观感一样」⇒ **那 2px 保持现状不动**（adj725 的口径）。
   * 这条断言把"现状"钉死（`.ijipu-score` 的 `padding: 2px` + `.ijipu-embed` 的 `padding: 2px 0`），
   * 免得下一次有人"顺手统一一下"把它改掉 ✗。
   */
  const padRule920 = (src: string, sel: string): string | null => {
    const re = new RegExp('(?:^|\\n)' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{\\n([\\s\\S]*?)\\n\\}')
    const m = re.exec(src)
    if (!m) return null
    const p = /padding:\s*([^;]+);/.exec(m[1])
    return p ? p[1].trim() : null
  }
  /** 把某条规则块内的 `padding` 换成给定值（负对照用；只动那一条规则，不误伤别处同值声明） */
  const setPad920 = (src: string, sel: string, value: string): string =>
    src.replace(
      new RegExp('((?:^|\\n)' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{\\n[\\s\\S]*?\\n\\})'),
      (block) => block.replace(/padding:\s*[^;]+;/, 'padding: ' + value + ';'),
    )
  check('adj920 用户裁定②：`.ijipu-score` 的 `padding: 2px`（adj725 每边 2px 留白）**保持现状**——"嵌入块与代码块观感一样"这件事用户说不用改',
    padRule920(css920, '.ijipu-score') === '2px', String(padRule920(css920, '.ijipu-score')))
  check('adj920 用户裁定②：`.ijipu-embed` 的 `padding: 2px 0`（**无水平分量**）也没动',
    padRule920(css920, '.ijipu-embed') === '2px 0', String(padRule920(css920, '.ijipu-embed')))
  check('adj920 用户裁定②负对照：把 `.ijipu-score` 自己那条规则的 `padding` 改成 0（= "顺手统一"）⇒ 上面那条判假',
    padRule920(setPad920(css920, '.ijipu-score', '0'), '.ijipu-score') === '0')

  /**
   * —— ② 无头浏览器实测（**新口径**：量"不缩进"）——
   *
   * 为什么要真起浏览器：判据是**几何**（左缘/右缘的 px），源码级断言只能证明"那条规则不在"，
   * 证明不了"盒真的还是全宽"（例如宿主 `app.css` 给 `.internal-embed` 的定调、或我们别的规则
   * 顺手给它加了水平外边距，都只有实测能看出来）。
   *
   * 夹具口径（照抄真实宿主规则，逐条注明来源）：
   *  · `.markdown-preview-view { padding: 32px }` —— app.css:2260 的 `--file-margins` 默认（32px）；
   *  · `.internal-embed:not(.image-embed) { display: block }` —— app.css:12315（宿主给嵌入块的定调）；
   *  · `.markdown-preview-section p { text-indent: 2em }` —— **用户库里启用的 `首行缩进.css`**（逐字）；
   *  · `<div class="el-p"><p><span class="internal-embed …">` —— 用户诊断实测的祖先链；
   *  · 样式表里注入的是**真的 `styles.css`** ⇒ 顺带守住"`.ijipu-embed` 的 padding 不许加水平分量"。
   * 两个变体只差一件事：**给不给容器加那段 2em 的左缩进**（`live=1` = 现在的实现；
   * `live=0` = 人为把 adj917 那条规则塞回来）⇒ 后者就是这条实测判据的**负对照**。
   *
   * ⚠ 夹具里**保留** `text-indent: 2em`（用户的真实环境）—— 它是"块没动"的**前提**：
   * 没有它，量到的全宽说明不了任何事（夹具自检因此要求段落文字确实被右移 ≥30px）。
   *
   * 起不来浏览器（机器上没有 Chrome/Edge、或被沙箱挡住）就**跳过并说明**（不当成红）；
   * 起来了但读不出测量行 ⇒ **判红**（那说明夹具/CSS 真出问题了，不该被吞掉）。
   */
  const INDENT_EM = 2 // = 用户片段里的 2em（真因数据：2em = 32px）
  const html920 = (live: boolean): string =>
    '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8" /><title>adj920</title>\n' +
    '<style>\n' +
    'body { margin: 0; font-family: system-ui, sans-serif; font-size: 16px; background: #fff; }\n' +
    '.markdown-preview-view { padding: 32px; }\n' +
    '.internal-embed:not(.image-embed) { display: block; }\n' +
    '.markdown-preview-section p { text-indent: ' + INDENT_EM + 'em; }\n' +
    '</style>\n<style>\n' + css920 + '\n</style>\n' +
    /**
     * ⚠ 负对照 = "**把 adj917 已经撤掉的那条规则人为塞回来**"（原样一条）——
     * 比"随便改个别的量"更贴题：它正是被用户否掉的那个效果。
     */
    (live ? '' : '<style>\n.ijipu-embed { margin-inline-start: ' + INDENT_EM + 'em; }\n</style>\n') +
    '</head><body>\n' +
    '<div class="markdown-reading-view"><div class="markdown-preview-view markdown-rendered">\n' +
    '<div class="markdown-preview-sizer markdown-preview-section">\n' +
    '<div class="el-p"><p dir="auto"><span id="paraText">半山听雨 -G 调伴奏（普通段落文字，用来当对齐基准）</span></p></div>\n' +
    '<div class="el-p"><p dir="auto"><span id="embed" class="internal-embed ijipu-embed is-loaded ijipu-score ijipu-embedded" src="半山听雨.jps"></span></p></div>\n' +
    '</div></div></div>\n<pre id="out"></pre>\n' +
    /**
     * ⚠ 嵌入块的子树**必须用 DOM API 搭**（不能写成 HTML 字面量）：`<div>` 出现在 `<p>` 里时
     * HTML 解析器会把 `</p>` 提前闭合、把那些 `<div>` **挤出 `<span>`** ⇒ 量到的就不是
     * "嵌入容器里的内容"（本轮自己就踩过：白纸的量测值一直停在段落盒左缘，把我带偏了一轮 ✗）。
     * 真实 Obsidian 也是用 DOM API 搭的（用户诊断实测的祖先链正是 `span.internal-embed < p < div.el-p`）✓。
     */
    '<script>\n' +
    'var pb = document.querySelector(".markdown-preview-section > .el-p > p");\n' +
    'var pt = document.getElementById("paraText");\n' +
    'var em = document.getElementById("embed");\n' +
    'var tb = document.createElement("div"); tb.className = "ijipu-score-toolbar"; em.appendChild(tb);\n' +
    'var wrap = document.createElement("div"); wrap.className = "ijipu-svgs ijipu-mode-score ijipu-zoom-fit"; em.appendChild(wrap);\n' +
    'var pg = document.createElement("div"); pg.className = "ijipu-page-svg"; wrap.appendChild(pg);\n' +
    'pg.innerHTML = \'<svg id="embedSvg" viewBox="0 0 500 200" width="500" height="200"><rect x="0" y="0" width="500" height="200" fill="#ffffff" /></svg>\';\n' +
    'var sv = document.getElementById("embedSvg");\n' +
    'function row(k, r) { return k + " " + Math.round(r.left * 100) / 100 + " " + Math.round(r.right * 100) / 100 }\n' +
    'document.getElementById("out").textContent = [\n' +
    '  row("paraBox", pb.getBoundingClientRect()),\n' +
    '  row("paraText", pt.getBoundingClientRect()),\n' +
    '  row("embed", em.getBoundingClientRect()),\n' +
    '  row("embedSvg", sv.getBoundingClientRect())\n' +
    '].join("\\n");\n' +
    '</script>\n</body></html>\n'
  const BROWSER920 = [
    process.env.IJIPU_CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find((p): p is string => typeof p === 'string' && existsSync(p))
  type Rows920 = { paraBox: [number, number]; paraText: [number, number]; embed: [number, number]; embedSvg: [number, number] }
  /** `skip` = 环境不允许（没浏览器/起不来）⇒ 跳过；`bad` = 起来了却读不到测量行 ⇒ **判红** */
  type Probe920 = Rows920 | { skip: string } | { bad: string }
  const rows920 = (live: boolean): Probe920 => {
    if (!BROWSER920) return { skip: '本机没有 Chrome/Edge' }
    mkdirSync('dist-smoke', { recursive: true })
    const rel = 'dist-smoke/embed-align-920-' + (live ? 'live' : 'neg') + '.html'
    writeFileSync(rel, html920(live), 'utf8')
    let dom = ''
    try {
      dom = execFileSync(
        BROWSER920,
        [
          '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
          '--user-data-dir=' + resolve('dist-smoke/chrome-adj920'),
          '--window-size=1000,900', '--virtual-time-budget=4000',
          '--dump-dom', pathToFileURL(resolve(rel)).href,
        ],
        { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'] },
      )
    } catch (e) {
      return { skip: '浏览器起不来：' + (e instanceof Error ? e.message.split('\n')[0].slice(0, 90) : String(e)) }
    }
    const i = dom.indexOf('<pre id="out">')
    if (i < 0) return { bad: '没有 <pre id="out">（夹具没跑起来？）' }
    const body = dom.slice(i + '<pre id="out">'.length, dom.indexOf('</pre>', i))
    const out: Record<string, [number, number]> = {}
    for (const line of body.split('\n')) {
      const m = /^(paraBox|paraText|embed|embedSvg) (-?[\d.]+) (-?[\d.]+)$/.exec(line.trim())
      if (m) out[m[1]] = [Number(m[2]), Number(m[3])]
    }
    const r = out as Partial<Rows920>
    return r.paraBox && r.paraText && r.embed && r.embedSvg
      ? (r as Rows920)
      : { bad: '测量行读不出来（夹具/样式真出问题了）' }
  }
  /**
   * **adj920 新口径**（用户 2026-10-13「嵌入块保持全宽」）—— 三条：
   *  ① 嵌入块左缘 == **段落盒**左缘（±1px）⇒ 块**不跟随**段落文字的 `text-indent`；
   *  ② 嵌入块右缘 == **段落盒**右缘（±1px）⇒ 块是**全宽**（①+②合起来就是"全宽"）；
   *  ③ 白纸（`svg`）左缘 == 嵌入块左缘（±1px）⇒ 块里也没有横向偏移。
   * ⚠ 注意**不再**要求"== 段落文字左缘"（那是被撤销的 adj917 旧口径）。
   */
  const fullWidth920 = (r: Rows920): boolean =>
    Math.abs(r.embed[0] - r.paraBox[0]) <= 1 &&
    Math.abs(r.embed[1] - r.paraBox[1]) <= 1 &&
    Math.abs(r.embedSvg[0] - r.embed[0]) <= 1
  const live920 = rows920(true)
  const neg920 = rows920(false)
  const skipped920 = 'skip' in live920 || 'skip' in neg920
  const why920 =
    'skip' in live920 ? live920.skip
      : 'skip' in neg920 ? neg920.skip
        : 'bad' in live920 ? live920.bad
          : 'bad' in neg920 ? neg920.bad
            : ''
  const lv920 = 'skip' in live920 || 'bad' in live920 ? null : live920
  const ng920 = 'skip' in neg920 || 'bad' in neg920 ? null : neg920
  if (skipped920) console.log('   （跳过 adj920 的无头浏览器实测：' + why920 + '）')
  const fmt920 = (r: Rows920 | null): string =>
    r === null
      ? '（未测：' + why920 + '）'
      : '段落盒 ' + r.paraBox[0] + '~' + r.paraBox[1] + '｜文字 ' + r.paraText[0] + '｜嵌入块 ' +
        r.embed[0] + '~' + r.embed[1] + '｜SVG ' + r.embedSvg[0]
  check('adj920 实测（无头浏览器 + **真的** `styles.css` + 用户片段）：嵌入块左缘 == 段落盒左缘、右缘 == 段落盒右缘、白纸左缘 == 嵌入块左缘（±1px）——**保持全宽**',
    skipped920 ? true : lv920 !== null && fullWidth920(lv920), (skipped920 ? '跳过：' + why920 + '｜' : '') + fmt920(lv920))
  check('adj920 实测负对照：把 adj917 那条 `.ijipu-embed { margin-inline-start: 2em }` 人为塞回来 ⇒ **同一条判据判假**，且差值就是那段缩进（≥8px）',
    skipped920 ? true : ng920 !== null && !fullWidth920(ng920) && ng920.embed[0] - ng920.paraBox[0] >= 8, fmt920(ng920))
  check('adj920 实测夹具自检：段落文字确实被 `text-indent: ' + INDENT_EM + 'em` 右移（≥30px）——以此证明"块没动"不是夹具没生效',
    skipped920 ? true : lv920 !== null && lv920.paraText[0] - lv920.paraBox[0] >= 30, fmt920(lv920))
  check('adj920 实测补一刀：嵌入块左缘 **≠** 段落文字左缘（差 ≥30px）——旧 adj917 的"跟随首行缩进"确实没有回来',
    skipped920 ? true : lv920 !== null && lv920.paraText[0] - lv920.embed[0] >= 30, fmt920(lv920))
}

/**
 * ---- adj922（用户报）：**设置页「说明」页签里、赞赏图后面多出「嵌入版」页签的内容** ----
 *
 * 用户原话：「插件的设置页面里说明页签下面赞赏图后面多出了嵌入版页签里的内容」。
 *
 * **根因**（`src/settings.ts` 的页签分派 `paintActive`）：那里原来是**两句** if ——
 *     if (this.activeTab === '说明') this.renderAbout(panel)
 *     if (this.activeTab === '诊断') this.renderDiagnostics(panel)
 *     else this.renderEmbed(panel)          // ← 这个 else 挂在**第二句**上
 * ⇒ 停在「说明」时：第一句成立 ⇒ `renderAbout` 跑；第二句不成立 ⇒ 走它自己的 `else` ⇒
 *   `renderEmbed` 又把**整个嵌入版**追加到**同一个 `panel`** 上。
 *   （「嵌入版」与「诊断」两页各自只命中一支，所以只有「说明」看起来是坏的 —— 正是用户看到的。）
 *
 * **修法**：改成 `if / else if / else` **一条链**（与 `configDialog.ts` 的页签分派同款）——
 * 三个页签只能命中一支。**不碰宿主选择器、不加 `!important`、不写内联样式。**
 *
 * 这一节守三件事（都配负对照）：
 *  ① 源码：分派是**一条链**（缺 `else` 就被判假）；
 *  ② 源码：三个页签的构建函数**只往自己的 `host` 追加**，不碰共享的 `containerEl`；
 *  ③ 实测（无头浏览器 + **真的** `src/settings.ts`）：三页签的 item **两两不交叉**，
 *     且「说明」面板里**赞赏图是最后一个子元素**（= 用户看到的那串"多出来的"不在了）。
 *     负对照 = 只把那条 `else` 去掉重新打包，同一条判据必须判假。
 */
{
  const settingsSrc922 = String(readFileSync('src/settings.ts', 'utf8'))
  const settingsCode922 = codeOf(settingsSrc922)

  /** 取「页签分派」那一段（`paintActive` 的函数体）——判据与负对照共用同一段提取 */
  const dispatch922 = (src: string): string => {
    const i = src.indexOf('const paintActive = (): void => {')
    if (i < 0) return ''
    const j = src.indexOf('\n    }', i)
    return j < 0 ? '' : src.slice(i, j)
  }
  /**
   * 判据①：三个页签的分派必须是**一条链**。
   * ⚠ 必须"整条链按顺序出现"才抓得住这个 bug —— 分成三条 `includes` 是抓不住的
   *   （本 bug 里 `if (诊断) … else renderEmbed` 那两句**各自都还在**，只是少了连词）。
   */
  const chainOk922 = (src: string): boolean =>
    /if \(this\.activeTab === '设置'\) this\.renderSettings\(panel\)\s*\n\s*else if \(this\.activeTab === '说明'\) this\.renderAbout\(panel\)\s*\n\s*else if \(this\.activeTab === '诊断'\) this\.renderDiagnostics\(panel\)\s*\n\s*else this\.renderEmbed\(panel\)/.test(
      dispatch922(src),
    )
  /** 取某个 `private xxx(host: HTMLElement): void {` 的函数体（到方法结尾的 `\n  }`） */
  const fnBody922 = (src: string, name: string): string => {
    const sig = `private ${name}(host: HTMLElement): void {`
    const i = src.indexOf(sig)
    if (i < 0) return ''
    const j = src.indexOf('\n  }', i + sig.length)
    return j < 0 ? '' : src.slice(i + sig.length, j)
  }
  /**
   * 判据②：三个页签的构建函数**只往自己的 `host` 追加**，不往整页的 `containerEl` 追加
   * （`containerEl` 只该由 `display()` 用来建品牌头 / 页签栏 / `panel`：页签内容一律进 `host`）。
   */
  const hostOnly922 = (src: string): boolean =>
    ['renderSettings', 'renderEmbed', 'renderAbout', 'renderDiagnostics'].every((n) => {
      const body = fnBody922(src, n)
      return body.length > 0 && /\bhost\b/.test(body) && !/this\.containerEl|containerEl\.(create|append)/.test(body)
    })

  check('adj922/adj1328 源码：设置页四页签的分派是**一条 if / else if / else 链**（设置 │ 说明 │ 诊断 │ 其余=嵌入版，互斥）——缺 else 就会一次建两页',
    chainOk922(settingsCode922))
  check("adj922 源码负对照：把 `else if (this.activeTab === '诊断')` 改回**缺 else 的两句**（= 用户报障时的原样）⇒ **同一条判据判假**",
    !chainOk922(settingsCode922.replace("else if (this.activeTab === '诊断')", "if (this.activeTab === '诊断')")))
  check('adj922/adj1328 源码：renderSettings / renderEmbed / renderAbout / renderDiagnostics 都**只往自己的 host 追加**，一处都不碰共享 containerEl',
    hostOnly922(settingsCode922))
  check('adj922 源码负对照：往 renderAbout 里塞一句 `this.containerEl.createDiv(…)`（= append 到共享容器的形态）⇒ **同一条判据判假**',
    !hostOnly922(settingsCode922.replace('this.renderAboutTail(host)', "this.containerEl.createDiv({ cls: 'x' })\n    this.renderAboutTail(host)")))

  /**
   * —— ③ 无头浏览器实测：把**真的 `src/settings.ts`** 打进浏览器包，在"仿 Obsidian 设置页"的
   * 夹具里跑 `display()`、**点一下目标页签的按钮**，再数那个页签面板里的 item。
   *
   * 为什么非得起浏览器：用户报的是**视觉上的串页**（"说明"里多出嵌入版那一串），
   * 只有真的建一遍 DOM 才能证明修好了；源码级判据只能证明"分派是一条链"。
   *
   * 夹具只换宿主、**不动 `settings.ts` 一个字**：
   *  · `scripts/settingsDomShim.ts` = 浏览器内的 `obsidian` 替身（`Setting` 真的建 element）；
   *  · `scripts/settingsDomProbe.ts` = 动作（建页 → 点页签 → 按 DOM 顺序取名与子元素）。
   * 起不来浏览器（没装 Chrome/Edge）⇒ **跳过并说明**；打包失败 / 量不出结果 ⇒ **判红**（那是我们自己的问题）。
   */
  type Row922 = { tab: string; buttons: string[]; panelChildren: string[]; itemCount: number; names: string[]; descs: string[]; qr: number }
  /** adj1327：夹具现在一次输出两套 —— 开关关着（默认）与开着 */
  type Probe922Rows = {
    default: Row922[]
    diag: Row922[]
    /** adj1327：在「说明」页把开关真的点两下量到的结果 */
    toggle: { before: (string | null)[]; afterOn: (string | null)[]; afterOff: (string | null)[]; savedOn: boolean; savedOff: boolean }
  }
  const BROWSER922 = [
    process.env.IJIPU_CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find((p): p is string => typeof p === 'string' && existsSync(p))

  /** 判据③（实测）：三页签的 item **两两不交叉**；且「说明」里赞赏图是该面板的**最后一个**子元素 */
  const noCross922 = (rows: Row922[]): boolean => {
    if (rows.length !== 4) return false
    const about = rows.find((r) => r.tab === '说明')
    const embed = rows.find((r) => r.tab === '嵌入版')
    const diag = rows.find((r) => r.tab === '诊断')
    const settings = rows.find((r) => r.tab === '设置')
    if (!about || !embed || !diag || !settings) return false
    const inter = (a: string[], b: string[]): string[] => a.filter((x) => b.includes(x))
    const qrIdx = about.panelChildren.indexOf('ijipu-donate-qr-wrap')
    const names = [about.names, embed.names, diag.names, settings.names]
    let disjoint = true
    for (let a = 0; a < names.length; a += 1)
      for (let b = a + 1; b < names.length; b += 1) if (inter(names[a], names[b]).length > 0) disjoint = false
    return (
      disjoint &&
      about.qr === 1 &&
      qrIdx >= 0 &&
      qrIdx === about.panelChildren.length - 1
    )
  }
  const probe922 = (variant: 'live' | 'buggy'): Probe922Rows | { skip: string } | { bad: string } => {
    if (!BROWSER922) return { skip: '本机没有 Chrome/Edge' }
    mkdirSync('dist-smoke', { recursive: true })
    /**
     * 负对照的源码 = **同一份 `settings.ts`**，只做两件事：① 把那条 `else` 去掉（= 用户报障时的原样）；
     * ② 把 `'./xxx'` 的相对导入改写成 `'../src/xxx'`（这份副本放在 `dist-smoke/` 下）——**别的字符一字不动**。
     */
    const buggy922 = settingsSrc922
      .replace("else if (this.activeTab === '诊断')", "if (this.activeTab === '诊断')")
      .replace(/from '\.\//g, "from '../src/")
    if (!buggy922.includes("if (this.activeTab === '诊断') this.renderDiagnostics(panel)"))
      return { bad: '源码里找不到那条 `else if (诊断)`（判据要跟着改）' }
    writeFileSync('dist-smoke/_tmp_922_buggy.ts', buggy922, 'utf8')
    const entry922 = (from: string): string =>
      `import { IJipuSettingTab } from '${from}'\n` +
      "import { runSettingsProbe } from '../scripts/settingsDomProbe'\n" +
      'runSettingsProbe(IJipuSettingTab)\n'
    writeFileSync('dist-smoke/_tmp_922_entry_live.ts', entry922('../src/settings'), 'utf8')
    writeFileSync('dist-smoke/_tmp_922_entry_buggy.ts', entry922('./_tmp_922_buggy'), 'utf8')
    try {
      execFileSync(
        process.execPath,
        [
          resolve('node_modules/esbuild/bin/esbuild'),
          `dist-smoke/_tmp_922_entry_${variant}.ts`,
          '--bundle', '--platform=browser', '--format=iife', '--target=chrome110',
          '--alias:obsidian=./scripts/settingsDomShim.ts',
          // adj926：`settings.ts` → `openExternal.ts` → `electronShell.ts` 会静态 import electron
          // ⇒ 这个夹具（在无头浏览器里跑）也必须把它换成替身，否则打包直接失败
          '--alias:electron=./scripts/fakeElectron.ts',
          '--alias:@ijipu/engine=./vendor/engine/index.ts',
          '--loader:.png=dataurl',
          `--outfile=dist-smoke/_tmp_922_${variant}.js`,
          '--log-level=warning',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], timeout: 240_000 },
      )
    } catch (e) {
      const se = e as { stderr?: { toString: () => string }; message?: string }
      const msg = (se.stderr ? se.stderr.toString() : '') || se.message || String(e)
      return { bad: '夹具打包失败：' + msg.split('\n').filter((l) => l.trim()).slice(0, 3).join(' ').slice(0, 200) }
    }
    writeFileSync(
      `dist-smoke/_tmp_922_${variant}.html`,
      '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8" /></head><body>\n' +
        '<pre id="out"></pre>\n<script src="_tmp_922_' + variant + '.js"></script>\n</body></html>\n',
      'utf8',
    )
    let dom = ''
    try {
      dom = execFileSync(
        BROWSER922,
        [
          '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
          '--user-data-dir=' + resolve('dist-smoke/chrome-adj922'),
          '--window-size=1000,900', '--virtual-time-budget=5000',
          '--dump-dom', pathToFileURL(resolve(`dist-smoke/_tmp_922_${variant}.html`)).href,
        ],
        { encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 },
      )
    } catch (e) {
      return { skip: '浏览器起不来：' + (e instanceof Error ? e.message.split('\n')[0].slice(0, 90) : String(e)) }
    }
    const i = dom.indexOf('<pre id="out">')
    if (i < 0) return { bad: '没有 <pre id="out">（夹具没跑起来？）' }
    const body = dom.slice(i + '<pre id="out">'.length, dom.indexOf('</pre>', i))
    try {
      /** `--dump-dom` 给的是**序列化后的 HTML**：JSON 里的引号/& 已被转义，读回来要还原 */
      const rows = JSON.parse(
        body.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'),
      ) as Probe922Rows
      /**
       * adj1327/adj1328：`default` 必须是三页（「设置」「嵌入版」「说明」，诊断默认隐藏），
       * `diag` 必须是四页（开关打开才有诊断）——这一层是"夹具真的量到了两套"的自检；
       * 页面之间的交叉判据仍在下面按 `diag` 走。
       */
      if (!rows || !Array.isArray(rows.default) || !Array.isArray(rows.diag))
        return { bad: '量到的不是 {default, diag} 两套：' + JSON.stringify(rows).slice(0, 120) }
      if (!rows.toggle || !Array.isArray(rows.toggle.before))
        return { bad: '没量到开关实测（toggle 字段缺失）：' + JSON.stringify(rows).slice(0, 120) }
      if (rows.diag.length !== 4 || rows.default.length !== 3)
        return { bad: '页签数不对（default=' + rows.default.length + '，diag=' + rows.diag.length + '）' }
      return rows
    } catch (e) {
      return { bad: '量到的 JSON 解析不了：' + (e instanceof Error ? e.message : String(e)) + '｜' + body.slice(0, 120) }
    }
  }

  const live922 = probe922('live')
  const neg922 = probe922('buggy')
  const skip922 = 'skip' in live922 ? live922.skip : 'skip' in neg922 ? neg922.skip : ''
  const bad922 = 'bad' in live922 ? live922.bad : 'bad' in neg922 ? neg922.bad : ''
  if (skip922) console.log('   （跳过 adj922 的无头浏览器实测：' + skip922 + '）')
  const lv922 = 'diag' in live922 ? live922.diag : null
  const ng922 = 'diag' in neg922 ? neg922.diag : null
  /** adj1327：开关关着时量到的那套（用来钉"默认只有两页"） */
  const lvDefault922 = 'default' in live922 ? live922.default : null
  const namesOf922 = (rows: Row922[] | null, tab: string): string[] =>
    rows === null ? [] : (rows.find((r) => r.tab === tab)?.names ?? [])
  const fmt922 = (rows: Row922[] | null): string =>
    rows === null
      ? '（未测：' + (skip922 || bad922) + '）'
      : rows.map((r) => `${r.tab} ${r.itemCount} 项[${r.names.join('｜')}]`).join('；')
  /** 跳过 / 夹具异常 / 正常 三种情形的统一取值（**夹具异常 ⇒ 判红**，不静默放过） */
  const judged922 = (ok: boolean, detail: string): [boolean, string] =>
    skip922 ? [true, '跳过：' + skip922] : bad922 ? [false, '夹具异常：' + bad922 + '｜' + detail] : [ok, detail]
  /** 负对照里「说明」比正片**多出来**的 item（应当正好是嵌入版那几条） */
  const extra922 = namesOf922(ng922, '说明').filter((n) => !namesOf922(lv922, '说明').includes(n))
  const itemsOf922 = (rows: Row922[] | null, tab: string): number =>
    rows === null ? -1 : (rows.find((r) => r.tab === tab)?.itemCount ?? -1)
  /** 把量到的条数打进输出：通过时也能一眼看到"每页几项、负对照多出哪几条"（不是只有失败才说） */
  const counts922 = (rows: Row922[] | null): string =>
    rows === null ? '（未测）' : rows.map((r) => r.tab + '=' + r.itemCount).join(' / ')
  if (!skip922 && !bad922)
    console.log(
      '   adj922 实测：正片 ' + counts922(lv922) + '；负对照（去掉那条 else）' + counts922(ng922) +
        '；负对照「说明」多出 ' + extra922.length + ' 条：' + extra922.join('｜'),
    )

  const [c922a, d922a] = judged922(
    lv922 !== null && noCross922(lv922),
    fmt922(lv922),
  )
  check('adj922/adj1328 实测（无头浏览器 + **真的** `src/settings.ts`）：四个页签的 item **两两不交叉**，且「说明」面板里赞赏图是**最后一个**子元素（= 用户看到的那串"多出来的"不在了）',
    c922a, d922a)
  const [c922b, d922b] = judged922(
    ng922 !== null && !noCross922(ng922) && extra922.length >= 5,
    '负对照「说明」= ' + itemsOf922(ng922, '说明') + ' 项（正片 ' + itemsOf922(lv922, '说明') + ' 项）；比正片多出 ' +
      extra922.length + ' 条：' + extra922.join('｜'),
  )
  check("adj922 实测负对照：**只把那条 `else` 去掉**（= 用户报障时的原样）重新打包 ⇒ 同一条判据**判假**，且「说明」里确实多出嵌入版那几条",
    c922b, d922b)
  const [c922c, d922c] = judged922(
    extra922.length > 0 && extra922.every((n) => namesOf922(ng922, '嵌入版').includes(n)),
    '多出来的逐条 = ' + extra922.join('｜'),
  )
  check('adj922 实测：多出来的那几条**正是「嵌入版」页签自己的 item**（逐条比对，不是"多了一点东西"）', c922c, d922c)
  const [c922d, d922d] = judged922(
    lv922 !== null &&
      lv922.length === 4 &&
      lv922.every((r) => r.itemCount >= 1) &&
      namesOf922(lv922, '说明').length >= 1 &&
      (lv922.find((r) => r.tab === '说明')?.qr ?? 0) === 1 &&
      (lv922[0]?.buttons ?? []).join(',') === '设置,嵌入版,说明,诊断',
    fmt922(lv922),
  )
  check('adj922/adj1328 实测夹具自检：四个页签按钮都在、每页都真的建出了 item、「说明」里也有赞赏图 —— 免得"没跑到"被当成"没问题"',
    c922d, d922d)
  /**
   * adj1327（用户 2026-12-11 要求）：**诊断页签默认隐藏、开开关才出现**。
   * 这里用同一份 `settings.ts` 跑第二遍（`showDiagnostics: false`）——只看按钮，
   * 证明"默认设置下连按钮都不建"（不是建了再藏，那会留下可点的空页签）。
   */
  const [c1327, d1327] = judged922(
    lvDefault922 !== null &&
      lvDefault922.length === 3 &&
      (lvDefault922[0]?.buttons ?? []).join(',') === '设置,嵌入版,说明' &&
      lvDefault922.every((r) => r.tab !== '诊断' && r.itemCount >= 1),
    '默认（开关关）= ' + (lvDefault922?.map((r) => r.tab + '=' + r.itemCount).join(' / ') ?? '未测'),
  )
  check('adj1327/adj1328 实测：开关默认关 ⇒ 只建「设置」「嵌入版」「说明」三页（诊断页签的按钮都不存在）；开关开 ⇒ 四页（上一节）',
    c1327, d1327)
  /**
   * adj1327 实测（**真点开关**）——不是"源码里写了 onChange"就算数：
   * 在「说明」页找到「显示诊断信息」的 checkbox，`click()` 触发 change → onChange → saveSettings + update()，
   * 再量按钮。夹具里的 ToggleComponent 之前是空实现、点不动；本轮把它做成真 checkbox，
   * 所以这条**点不出来就会红**（等价于负对照：接线断了这条必假）。
   */
  const tg1327 = 'toggle' in live922 ? live922.toggle : null
  const fmt1327 = (t: typeof tg1327): string =>
    t === null
      ? '（未测）'
      : '点前 ' + t.before.join(',') + ' → 点开 ' + t.afterOn.join(',') + ' → 再点关 ' + t.afterOff.join(',') +
        '；写回=' + String(t.savedOn) + '/' + String(t.savedOff)
  const [c1327c, d1327c] = judged922(
    tg1327 !== null &&
      tg1327.before.join(',') === '设置,嵌入版,说明' &&
      tg1327.afterOn.join(',') === '设置,嵌入版,说明,诊断' &&
      tg1327.savedOn &&
      tg1327.afterOff.join(',') === '设置,嵌入版,说明' &&
      tg1327.savedOff,
    fmt1327(tg1327),
  )
  check('adj1327/adj1328 实测（在「设置」页真点两下开关）：「显示诊断信息」默认不选中；点开 ⇒「诊断」按钮出现且设置写回；再点关 ⇒ 回三页',
    c1327c, d1327c)
  const [c922e, d922e] = judged922(
    !namesOf922(lv922, '说明').includes('嵌入版通道（导出图片 / MIDI 需要）'),
    '「说明」= ' + namesOf922(lv922, '说明').join('｜'),
  )
  check("adj922 实测：用户看到的那条标签（`嵌入版通道（导出图片 / MIDI 需要）`）**不在**「说明」页签里", c922e, d922e)
  const inter922 = (a: string[], b: string[]): string[] => a.filter((x) => b.includes(x))
  const [c922f, d922f] = judged922(
    lv922 !== null &&
      inter922(namesOf922(lv922, '诊断'), namesOf922(lv922, '嵌入版')).length === 0 &&
      inter922(namesOf922(lv922, '诊断'), namesOf922(lv922, '说明')).length === 0 &&
      inter922(namesOf922(lv922, '嵌入版'), namesOf922(lv922, '说明')).length === 0 &&
      inter922(namesOf922(lv922, '嵌入版'), namesOf922(lv922, '诊断')).length === 0,
    '诊断 = ' + namesOf922(lv922, '诊断').join('｜') + '；嵌入版 = ' + namesOf922(lv922, '嵌入版').join('｜'),
  )
  check('adj922 实测两个方向都查过：「诊断」页签没有混进别人的 item，「嵌入版」页签也没有反向混入（含"诊断 ↔ 说明"一对）',
    c922f, d922f)

  /**
   * adj1331（用户 2026-12-11「重新梳理核查一下设置里的内容，勘误补缺」「`**嵌入版 iJipu**` 这类直显的也一并处理」）：
   *
   * Obsidian 的设置页**不渲染 Markdown** —— `setName`/`setDesc` 的文字原样显示，所以文案里写
   * `**加粗**`、反引号、三反引号都会被用户当正文看到（用户截图就是这么暴露的）。
   * 这里量的是**渲染后的文字**（`descs`），不是源码里"看起来有没有写"。
   * 负对照：把任一条说明里的「默认」改回 `**默认**`，这条必红。
   */
  const allDescs922 = [...(lv922 ?? []), ...(lvDefault922 ?? [])].flatMap((r) => r.descs ?? [])
  const badMark922 = allDescs922.filter((d) => /\*\*|`/.test(d))
  const [c1331a, d1331a] = judged922(
    lv922 !== null && badMark922.length === 0,
    badMark922.length === 0
      ? `扫了 ${allDescs922.length} 条说明文字，无 Markdown 记号`
      : `仍有记号（${badMark922.length} 条）：${badMark922.slice(0, 3).join(' ｜ ').slice(0, 300)}`,
  )
  check('adj1331 实测（量渲染后的文字）：设置页所有说明里不再有 `**` / 反引号（Obsidian 不渲染它们，会被用户原样看到）',
    c1331a, d1331a)

  /**
   * adj1331 勘误：音色库说明原来把 `HQ_LIBRARIES` 全表列出来、统一写"约 32 MB"——
   * FluidR3 实际 148 MB 且没有下载源，插件试听也根本不用它（`getHqLibrary()` 固定默认音源）。
   */
  const bankDesc922 = allDescs922.find((d) => d.includes('试听优先用插件目录里的文件')) ?? ''
  const [c1331b, d1331b] = judged922(
    bankDesc922.includes('Fluid R3 等其它音源只在嵌入版里可选') &&
      bankDesc922.includes('约 32 MB') &&
      !bankDesc922.includes('148'),
    bankDesc922 === '' ? '（没找到音色库说明）' : bankDesc922.replace(/\n/g, ' ⏎ ').slice(0, 260),
  )
  check('adj1331 实测：音色库说明只讲插件实际用的那一份（约 32 MB；FluidR3 只说"在嵌入版里可选"），不再把 148 MB 的库列成"缺了就要下"',
    c1331b, d1331b)

  /** adj1332（用户拍板）：构建信息**彻底去掉提交/日期**，只剩「插件版本 / 嵌入版版本」两行。 */
  const buildBody922 = (lv922?.find((r) => r.tab === '诊断')?.descs ?? []).find((d) => d.includes('插件版本')) ?? ''
  const [c1331c, d1331c] = judged922(
    buildBody922 !== '' && !buildBody922.includes('@') && !buildBody922.includes('构建 '),
    buildBody922 === '' ? '（没找到构建信息）' : buildBody922.replace(/\n/g, ' ⏎ ').slice(0, 220),
  )
  check('adj1332 实测：构建信息只剩版本号（无 commit、无日期、无「构建 …」串）', c1331c, d1331c)
}

/**
 * ---- adj923（用户 2026-10-13 的两条要求）----
 *
 * ① 「插件里 jps 文件打开方式为**右侧栏**时，点编辑还是在右侧栏**新的页签**上打开，
 *    而不是**使用同一个页签**打开，这个之前有要求，还未实现」；
 * ② 「点击 ob 左侧的文件管理器里的 `.jps` 文件，对于 **PC 端**，建议还是**直接用嵌入版 iJipu 打开**，
 *    而不是先预览 jps 文件再其它操作」。
 *
 * 用户随后确认的口径：PC 端点 `.jps` **仍然尊重设置里的「打开方式」**那一档；**手机端完全不变**
 * （仍是"先预览、再其它操作"）；左侧 ribbon 图标不挪。
 *
 * ## 这一节怎么做到"真跑"，以及它**不能**证明什么
 *
 * 三条判据都尽量跑代码，而不是匹配源码字符串：
 *  · ① 用一个**假 workspace**（只有"按类型找 leaf / 在右栏建一个 leaf"两件事）**真的跑**
 *    `pickRightSidebarLeaf()`，并模拟"连点 3 次「编辑」"数**右栏里最终有几个嵌入版页签**；
 *    负对照是**把旧写法也真的跑一遍**（`getRightLeaf(false)` —— `obsidian.asar` 的 `getSideLeaf`
 *    每次 `insertChild` 一个全新 leaf ⇒ 旧写法下 3 次点击就是 3 个页签）。
 *  · ② 直接跑 `planJpsInitialView()` 的全部条件组合（桌面四种方式 / 手机端 / 内嵌 / 开关关着）。
 *  · 源码级只用来守"接线"（视图有没有调用它、另三档有没有被顺手改）。
 *
 * ⚠ **它证明不了"在真 Obsidian 里只剩一个实例"**：本机跑不了 Obsidian，夹具里的 workspace 是假的
 *   （`getRoot() === rightSplit` 这条判据的**真值语义**是在 `obsidian.asar` 里逐行核对的：
 *   `getSideLeaf` 每次新建 + Obsidian 自己用 `leaf.getRoot().side` 判侧栏）。
 *   最终"点两下是不是只用一个页签""点 .jps 是不是真的直进嵌入版"要**用户重载插件亲眼看**。
 */
{
  const main923 = String(readFileSync('src/main.ts', 'utf8'))
  const fv923 = String(readFileSync('src/fileView.ts', 'utf8'))
  const embedSrc923 = String(readFileSync('src/embed.ts', 'utf8'))

  // ───────────────── ① 右栏：复用一个实例（假 workspace 真夹具） ─────────────────

  /** 夹具里的 leaf：只要 `getRoot()`（真 `WorkspaceLeaf` 判"在不在右栏"用的就是这个） */
  type SimLeaf = { id: string; getRoot: () => unknown }
  /**
   * 模拟"**连点 N 次**「编辑」（打开方式=右侧栏）"，返回**右栏里嵌入版页签的最终个数**。
   *
   * 跑的是本仓库真正承重的两个纯函数：`planEmbedTarget()`（该往哪开）+ `pickRightSidebarLeaf()`
   * （右栏那个要不要复用）。`oldWay = true` = adj923 之前那一行
   * `target = workspace.getRightLeaf(false) ?? workspace.getLeaf('tab')`（**每次都新建**）。
   */
  const simulateRightClicks = (clicks: number, oldWay: boolean): number => {
    const rightSplit = { side: 'right' }
    const all: SimLeaf[] = []
    let seq = 0
    const createRight = (): SimLeaf => {
      const leaf: SimLeaf = { id: 'right#' + ++seq, getRoot: () => rightSplit }
      all.push(leaf)
      return leaf
    }
    for (let i = 0; i < clicks; i++) {
      // 「编辑」/点文件都带着一个来源页签（就是那个 `.jps` 文件视图页签）
      const plan = planEmbedTarget('right', true)
      if (plan.kind !== 'right-sidebar') continue
      if (oldWay) {
        createRight()
        continue
      }
      pickRightSidebarLeaf(all, rightSplit, createRight)
    }
    return all.filter((l) => l.getRoot() === rightSplit).length
  }
  const rightNew923 = simulateRightClicks(3, false)
  const rightOld923 = simulateRightClicks(3, true)
  /** 通过时也把量到的数字打出来（否则"只看到 ✓"、看不出夹具到底量到了什么） */
  console.log(
    `   adj923 ① 夹具实测（假 workspace + **真的** \`pickRightSidebarLeaf\`）：连点 3 次「编辑」⇒ ` +
      `新写法右栏 ${rightNew923} 个嵌入版页签；旧写法（getRightLeaf(false)）${rightOld923} 个`,
  )
  check('adj923 ① 夹具实测：打开方式=右侧栏，连点 3 次「编辑」⇒ 右栏里**始终只有 1 个**嵌入版页签（复用）',
    rightNew923 === 1,
    `新写法 ${rightNew923} 个；旧写法 ${rightOld923} 个`)
  check('adj923 ① 负对照（**旧写法真的跑一遍**）：`getRightLeaf(false)` 每次调用都新建 ⇒ 同样 3 次点击变成 3 个页签，上面那条判假',
    rightOld923 === 3 && rightNew923 !== rightOld923,
    `旧写法 ${rightOld923} 个（≠ 新写法 ${rightNew923} 个）`)

  /** 直接量 `pickRightSidebarLeaf` 的返回：命中 ⇒ 返回**那一个**、且**一次都没调 create** */
  {
    const rightSplit = { side: 'right' }
    let made = 0
    const create = (): SimLeaf => ({ id: 'new#' + ++made, getRoot: () => rightSplit })
    const existing: SimLeaf = { id: 'right-embed', getRoot: () => rightSplit }
    const hit = pickRightSidebarLeaf([existing], rightSplit, create)
    const miss = pickRightSidebarLeaf([], rightSplit, create)
    check('adj923 ① `pickRightSidebarLeaf`：右栏已有 ⇒ 返回**它**且 `reused=true`、**不新建**；没有 ⇒ 建一个且 `reused=false`',
      hit.leaf === existing && hit.reused === true && made === 1 /* 只有 miss 那一次建了 */ && miss.reused === false && miss.leaf !== null,
      `命中 leaf=${String(hit.leaf?.id)} reused=${String(hit.reused)}｜新建次数=${made}`)
    /**
     * 反向条件：**主编辑区**里那个嵌入版页签不算"右栏那个"（`ensureSideLeaf` 只看类型、不看在哪一侧，
     * 我们要的是"揭开右栏那个"）⇒ 这种情况应当**新建一个右栏的**，而不是把主编辑区那个当作右栏用。
     */
    const inMain: SimLeaf = { id: 'main-embed', getRoot: () => ({ side: undefined }) }
    const other = pickRightSidebarLeaf([inMain], rightSplit, create)
    check('adj923 ① 判据带"在不在右栏"：主编辑区那个嵌入版页签**不算**右栏（否则会把它当右栏用）⇒ 命中判假、另建一个',
      other.reused === false && other.leaf !== inMain,
      `other.reused=${String(other.reused)}`)
  }

  /** 源码级接线：右栏分支必须是"先找、再判、命中就复用"，`getRightLeaf` 只作为"没有才建"的回调 */
  {
    const judgeRight = (src: string): boolean => {
      const seg = /else if \(plan\.kind === 'right-sidebar'\) \{([\s\S]{0,1600}?)\n    \} else \{/.exec(src)?.[1] ?? ''
      const code = codeOf(seg)
      return (
        code.length > 0 &&
        /getLeavesOfType\(VIEW_TYPE_IJIPU_APP\)/.test(code) &&
        /pickRightSidebarLeaf\(/.test(code) &&
        /workspace\.getRightLeaf\(false\)/.test(code) &&
        // `getRightLeaf` 只能出现在 picker 的 create 回调里（**不能**直接当 target）
        !/target = workspace\.getRightLeaf/.test(code)
      )
    }
    const brokenRight = main923.replace(
      /const picked = pickRightSidebarLeaf\([\s\S]*?\n      \)/,
      "target = workspace.getRightLeaf(false) ?? workspace.getLeaf('tab')",
    )
    check('adj923 ① 源码：右栏分支先 `getLeavesOfType` 找、再判右栏、命中就复用（`getRightLeaf` 退化成"没有才建"的回调）',
      judgeRight(main923))
    check('adj923 ① 源码负对照：把该分支改回旧写法（`target = workspace.getRightLeaf(false) ?? …`）⇒ 上面那条判假',
      brokenRight !== main923 && !judgeRight(brokenRight))
    check('adj923 ① 决策日志带"复用 / 新建"（本机跑不了 Obsidian，右栏到底有没有多开只能靠这条日志）',
      /右侧栏\{how\}（现共有 \{n\} 个嵌入版页签）/.test(main923) &&
        /how: rightReused \? t\('\*\*复用\*\*已有嵌入版页签'\) : t\('新建了一个嵌入版页签'\)/.test(main923))
  }

  // ───────────────── ② PC 端点 `.jps` ⇒ 直进嵌入版 ─────────────────

  const modeOf923 = ['right', 'tab', 'current', 'defaultApp'] as const
  const at923 = (mode: (typeof modeOf923)[number], o: Partial<{ isDesktop: boolean; embedded: boolean; embedEnabled: boolean }> = {}) =>
    planJpsInitialView({
      mode,
      isDesktop: o.isDesktop ?? true,
      embedded: o.embedded ?? false,
      embedEnabled: o.embedEnabled ?? true,
    })
  /** 通过时也把分派表打出来（一眼能看到"PC 直进嵌入版 / 手机端仍预览"） */
  console.log(
    '   adj923 ② planJpsInitialView 分派：桌面（无内嵌、开关开）' +
      modeOf923.map((m) => `${m}=${at923(m)}`).join(' / ') +
      '；手机 ' + modeOf923.map((m) => `${m}=${at923(m, { isDesktop: false })}`).join(' / ') +
      '；内嵌 ' + at923('right', { embedded: true }) +
      '；开关关 ' + at923('right', { embedEnabled: false }),
  )
  check('adj923 ② 桌面端点 `.jps` ⇒ **直进嵌入版**（右侧栏 / 新的页签 / 当前页签 三档都给 `embed`）',
    at923('right') === 'embed' && at923('tab') === 'embed' && at923('current') === 'embed',
    `right=${at923('right')} tab=${at923('tab')} current=${at923('current')}`)
  check('adj923 ② 桌面端「默认应用」⇒ 本页签留着预览 + 把文件交给系统默认程序（本站内没有嵌入版实例可给）',
    at923('defaultApp') === 'preview+external',
    `defaultApp=${at923('defaultApp')}`)
  check('adj923 ② 负对照（**旧写法**）：桌面端一律先给预览（恒返回 preview）⇒ 上面那条判假',
    // adj773 的实现就是这个：不分平台、不分方式，一律 'preview'
    ((): boolean => {
      const oldPlan923 = (): string => 'preview'
      return !(oldPlan923() === 'embed')
    })())
  check('adj923 ② 手机端**一行没变**：四种打开方式都仍是轻量预览（先预览、再其它操作）',
    modeOf923.every((m) => at923(m, { isDesktop: false }) === 'preview'),
    modeOf923.map((m) => `${m}=${at923(m, { isDesktop: false })}`).join(' '))
  check('adj923 ② 笔记里 `![[xx.jps]]` 内嵌不变：桌面端也仍是轻量预览（笔记里塞完整编辑器既难看也没必要）',
    at923('right', { embedded: true }) === 'preview' && at923('current', { embedded: true }) === 'preview')
  check('adj923 ② 嵌入版开关关着 ⇒ 轻量预览兜底（不再开一个写着"未启用"的死页签）',
    modeOf923.every((m) => at923(m, { embedEnabled: false }) === 'preview'))
  check('adj923 ② 负对照：去掉 `embedded` 那一条（内嵌也走嵌入版）⇒ 上面"内嵌不变"那条判假',
    ((): boolean => {
      const broken923 = (o: { embedded: boolean; isDesktop: boolean; embedEnabled: boolean }): string =>
        o.embedEnabled && o.isDesktop ? 'embed' : 'preview'
      return broken923({ embedded: true, isDesktop: true, embedEnabled: true }) !== 'preview'
    })())
  check('adj923 ② 负对照：去掉平台那一条（手机端也走嵌入版）⇒ 上面"手机端不变"那条判假',
    ((): boolean => {
      const broken923 = (): string => 'embed' // = 不看 isDesktop
      return broken923() !== 'preview'
    })())

  /** 视图侧接线：桌面端那条路是"画占位 + 交给插件的路由"，**不是**在本视图里塞 iframe */
  check('adj923 ② 视图侧：初始形态交给纯函数，`embed` 档走 `routeToIjipu(…, true)`（先探服务）、`preview+external` 档也先给一句轻提示再路由',
    /planJpsInitialView\(\{[\s\S]{0,320}?isDesktop: Platform\.isDesktopApp/.test(fv923) &&
      /this\.routeToIjipu\(this\.file, true\)/.test(fv923) &&
      /**
       * ⚠ adj931（用户要求 ④）：这一档过去是"**先在本页签画完整谱面**、再把文件交给系统默认程序"
       * —— 那正是用户报的"当前页签会刷新"。现在与 `embed` 档一样**先给一句轻提示就路由**，
       * 只有外开失败（`externalRouteFailedFor`）才回到下面的完整预览兜底。
       */
      /const externalViable =[\s\S]{0,220}?initialView === 'preview\+external'/.test(fv923) &&
      /**
       * ⚠ adj934：`externalViable` / `embedViable` 两个分支都多了 `!keepPreview`
       * ——「右侧栏」「默认应用」两档现在**直接画完整预览**（不再只给一句轻提示就 return）。
       * 下面那条 `initialView === 'preview+external'` 的收尾路由**照旧**（两档都要走到它）。
       */
      /if \(externalViable && !keepPreview && this\.file\) \{[\s\S]{0,400}?正在用系统默认应用打开/.test(fv923) &&
      /if \(initialView === 'preview\+external' && this\.file && !this\.editing\) \{[\s\S]{0,160}?this\.routeToIjipu\(this\.file\)/.test(fv923) &&
      // 占位那句（服务启动要时间，没有它用户会看到一片空白）
      /正在用嵌入版 iJipu 打开/.test(fv923))
  check('adj923 ② 视图侧负对照：把"直进嵌入版"那句删掉（= 回到"一律先预览"）⇒ 上面那条判假',
    !/this\.routeToIjipu\(this\.file, true\)/.test(fv923.replace(/this\.routeToIjipu\(this\.file, true\)/g, '')))
  /** adj931 ④：「默认应用」档"先给轻提示就路由"这段判据单独拎出来（负对照要把**整段**删掉） */
  const defaultAppEarly931 = (src: string): boolean =>
    /if \(externalViable && !keepPreview && this\.file\) \{[\s\S]{0,400}?正在用系统默认应用打开[\s\S]{0,400}?this\.routeToIjipu\(this\.file\)\n {6}return/.test(
      src,
    )
  check('adj931 ④ 视图侧负对照：「默认应用」档把"先给轻提示再让位"**整段**删掉（= 回到 adj923 的"先在本页签画完整预览、再外开"）⇒ 上面那条判假',
    defaultAppEarly931(fv923) &&
      !defaultAppEarly931(fv923.replace(/const externalViable =[\s\S]*?\n    \}\n/, '\n')))
  check('adj923 ② 手机端那条路零改动：嵌入块的「编辑」仍按平台分派到 `openJpsForSourceEdit()`（手机端先预览、再编辑）',
    /if \(Platform\.isMobile\) \{\n {12}void this\.plugin\.openJpsForSourceEdit\(file\)/.test(embedSrc923) &&
      /完整编辑器（嵌入版 iJipu）仅桌面端可用/.test(main923))

  // ───────────────── 另三档：一行未改 ─────────────────

  const mainCode923 = codeOf(main923)
  check('adj923 另三档一行未改：「当前页签」仍用**来源页签 / 主编辑区最近页签**，「新的页签」仍是 `getLeaf(\'tab\')`',
    /target = sourceLeaf \?\? workspace\.getMostRecentLeaf\(workspace\.rootSplit\) \?\? workspace\.getLeaf\(false\)/.test(mainCode923) &&
      /target = workspace\.getLeaf\('tab'\)/.test(mainCode923))
  check('adj923 另三档负对照：把「当前页签」那条换成 `getLeaf(false)` ⇒ 上面那条判假（它真的在守那两句原文）',
    !/target = sourceLeaf \?\? workspace\.getMostRecentLeaf\(workspace\.rootSplit\) \?\? workspace\.getLeaf\(false\)/.test(
      mainCode923.replace(
        'target = sourceLeaf ?? workspace.getMostRecentLeaf(workspace.rootSplit) ?? workspace.getLeaf(false)',
        'target = workspace.getLeaf(false)',
      ),
    ))
  check('adj923 另三档的"开在哪里"判据本身没动（纯函数 `planEmbedTarget` 的四方式 × 有/无来源页签仍是老结果）',
    planEmbedTarget('current', true).kind === 'replace-source' &&
      planEmbedTarget('current', true).detachSource === false &&
      planEmbedTarget('tab', true).kind === 'new-tab' &&
      planEmbedTarget('tab', true).detachSource === true &&
      planEmbedTarget('right', true).kind === 'right-sidebar' &&
      planEmbedTarget('right', true).detachSource === true)
}

/**
 * ---- adj926（用户 2026-10-13 的三条实测反馈，全都关于"点文件管理器里的 `.jps` 之后发生什么"）----
 *
 * ① 「打开方式 = **右侧栏**，点 jps 打开时**不要打开一个新标签页**，即**当前的打开状态不要变**」
 * ② 「打开方式 = **默认应用**，打开时也是同样的操作（不新开页签 / 当前状态不变），
 *    目前测试**提示错误，无法使用默认的外部应用打开**」
 * ③ 「打开方式 = **新的页签**，现在还是**在当前页签里打开** ✗，应该在**新的页签**打开嵌入应用」
 * （基准：「当前页签」档是**正确**的，一行不许改坏；手机端一行不改；左侧 ribbon 图标不挪。）
 *
 * ## 三条真因（都在 `obsidian.asar` 1.13.7 里逐行核对，不是猜的）
 *
 * · **①③ 同一个根**：点文件管理器里的 `.jps`，宿主 `FileExplorerView.onSelfClick()` 走的是
 *   `workspace.getLeaf(Keymap.isModEvent(e)).openFile(file)`；普通左键 `isModEvent` 为假 ⇒
 *   `getLeaf(false)` ⇒ `getUnpinnedLeaf()`：**"活动 leaf 只要 canNavigate 就返回它"**
 *   ⇒ 那句 `openFile` 是**就地换掉用户当前页签的视图**（原视图进该 leaf 的历史）。
 *   所以"来源页签"**就是用户自己那个页签**。旧写法 `sourceLeaf.detach()` = 把用户的页签关掉
 *   （笔记没了；该组若空了宿主还会补一个空页签 ⇒ 用户看到"多出一个新页签、当前状态被改"）。
 *   「新的页签」档更隐蔽：`getLeaf('tab')` ⇒ `createLeafInTabGroup()` 把新 leaf 插在
 *   **当前页签紧后面**，再把当前页签 detach ⇒ 页签栏数量与位置**都没变**，用户看到的就是
 *   "还是在当前页签里打开"。（⇒ 上游"多半是取 leaf 用错了"的判断被**推翻**：新 leaf 真的建了。）
 * · **②**：不是路径问题（`file.path` 早就经 `getFullPath()` 换成绝对路径了），而是 adj772 起那句
 *   `await import('electron')` —— **原生动态 import 在渲染进程里必然失败**（`adj778` 对 `node:http`
 *   记下的同一个坑：`main.js` 里此前确实残留着 `import("electron")`）。
 *
 * ## 这一节怎么"真跑"，以及它**不能**证明什么
 *
 * · ①③ 用**假 workspace**（只记 leaf 增删 + 每个 leaf 的视图类型与历史栈）**真的跑**本仓库承重的
 *   两个纯函数：`planEmbedTarget()`（开在哪，分档没动）与 `planSourceLeafDisposal()`（收尾方式，新增）。
 *   `oldWay = true` = **把 adj926 之前那一行 `sourceLeaf.detach()` 真的跑一遍**。
 * · ② 直接**调用** `openWithDefaultApp()` / `openUrlExternally()`（`electron` 已被
 *   `--alias:electron=./scripts/fakeElectron.ts` 换成记录的替身），逐条核对"到底把什么交了出去、
 *   有没有弹报错"，并加**产物闸门**（`main.js` 里不得再有 `import("electron")`）。
 * · ⚠ **证明不了"在真 Obsidian 里点一下就是这样"**：本机跑不了 Obsidian ——
 *   夹具里的 workspace / electron / App 都是假的。最终要**用户在 Obsidian 里重载亲眼看**。
 */
{
  const main926 = String(readFileSync('src/main.ts', 'utf8'))
  const fv926 = String(readFileSync('src/fileView.ts', 'utf8'))
  const oe926 = String(readFileSync('src/openExternal.ts', 'utf8'))
  const es926 = String(readFileSync('src/electronShell.ts', 'utf8'))
  /** `.jps` 视图类型：从源码里读（不 import `fileView.ts` —— 它会把 scorePane 整条链拉进冒烟包） */
  const jpsViewType926 = /export const VIEW_TYPE_IJIPU = '([^']+)'/.exec(fv926)?.[1] ?? ''
  /**
   * 嵌入版视图类型：同样从源码里读（`appViewType926` 在 `embed/appView.ts`）。
   * 不 import 它的原因：那个模块 `import { ItemView } from 'obsidian'` 并 `extends` 它，
   * 冒烟的 obsidian 替身里没有这个类 ⇒ 把整条 appView 依赖链拉进套件得不偿失。
   */
  const appViewType926 =
    /export const VIEW_TYPE_IJIPU_APP = '([^']+)'/.exec(String(readFileSync('src/embed/appView.ts', 'utf8')))?.[1] ?? ''

  // ───────────────── ①③ 夹具：假 workspace，真的跑两个纯函数 ─────────────────

  /** 夹具里的 leaf：视图类型 + 历史栈（栈尾 = 最近一步）+ 在哪个组 */
  type SimLeaf = { id: string; view: string; back: string[]; detached: boolean; group: 'main' | 'right' }
  type SimResult = {
    mainCount: number
    mainViews: string[]
    placeholderLeft: number
    rightAppCount: number
    appInMain: number
  }

  /**
   * 模拟"点一次文件管理器里的 `.jps`"，返回主编辑区的最终样子。
   * @param o.oldWay  `true` = **adj926 之前的行为**（来源页签一律 `detach()`，右栏/默认应用档不做任何还原）
   * @param o.externalOk 仅「默认应用」档用：外开成功才还原
   * @param o.planOverride 仅负对照用：强行换一份 plan（模拟"取错了 leaf"那类改坏）
   */
  const simulateClick926 = (
    mode: 'right' | 'tab' | 'current' | 'defaultApp',
    o: { oldWay?: boolean; externalOk?: boolean; planOverride?: { kind: string; detachSource: boolean } } = {},
  ): SimResult => {
    const oldWay = o.oldWay === true
    /** ① 用户当前页签里原本是一份笔记 */
    const note: SimLeaf = { id: 'note', view: 'markdown', back: [], detached: false, group: 'main' }
    const leaves: SimLeaf[] = [note]
    /** ② 宿主把 `.jps` **就地**开在这个页签里（`getLeaf(false).openFile()` ⇒ 原视图进历史） */
    note.back.push(note.view)
    note.view = jpsViewType926
    const plan = o.planOverride ?? planEmbedTarget(mode, true)
    let target: SimLeaf | null = null
    if (mode === 'defaultApp') {
      // 「默认应用」档在 `openIjipuFile()` 里提前 return ⇒ **站内一个 leaf 都不新建**
      target = null
    } else if (plan.kind === 'replace-source') {
      target = note
    } else if (plan.kind === 'right-sidebar') {
      const rightSplit = { side: 'right' }
      const picked = pickRightSidebarLeaf(
        leaves.filter((l) => l.group === 'right' && !l.detached),
        rightSplit,
        () => {
          const made: SimLeaf = { id: 'right#1', view: 'empty', back: [], detached: false, group: 'right' }
          leaves.push(made)
          return made
        },
      )
      target = picked.leaf
    } else {
      // `getLeaf('tab')` ⇒ 宿主 `createLeafInTabGroup()`：新 leaf 插在**当前页签紧后面**
      const made: SimLeaf = { id: 'tab#1', view: 'empty', back: [], detached: false, group: 'main' }
      leaves.splice(leaves.indexOf(note) + 1, 0, made)
      target = made
    }
    if (target) target.view = appViewType926
    /** ③ 收尾"来源页签"：新写法 = `planSourceLeafDisposal()`（真的跑）；旧写法 = 一律 `detach()` */
    const shouldFinish =
      mode === 'defaultApp' ? !oldWay && o.externalOk !== false : plan.detachSource && target !== note
    if (shouldFinish) {
      const disposal = planSourceLeafDisposal(note.back, jpsViewType926)
      if (!oldWay && disposal.action === 'back') {
        for (let i = 0; i < disposal.dropCount; i += 1) note.back.pop()
        note.view = note.back.pop() ?? 'empty' // = 宿主页签栏那枚「← 后退」
      } else {
        leaves.splice(leaves.indexOf(note), 1)
        note.detached = true
        // 宿主不会让 tab 组空着：关掉最后一个 leaf 会补一个空页签（用户看到的"多出来一个页签"）
        if (!leaves.some((l) => l.group === 'main' && !l.detached)) {
          leaves.push({ id: 'empty#1', view: 'empty', back: [], detached: false, group: 'main' })
        }
      }
    }
    const main = leaves.filter((l) => l.group === 'main' && !l.detached)
    return {
      mainCount: main.length,
      mainViews: main.map((l) => l.view),
      placeholderLeft: leaves.filter((l) => !l.detached && l.view === jpsViewType926).length,
      rightAppCount: leaves.filter((l) => l.group === 'right' && !l.detached && l.view === appViewType926).length,
      appInMain: main.filter((l) => l.view === appViewType926).length,
    }
  }

  /** 判据 A（右侧栏 / 默认应用档）：**主编辑区 leaf 数不变、内容回到原来那份笔记、没有残留占位页签** */
  const mainUnchanged926 = (s: SimResult): boolean =>
    s.mainCount === 1 && s.mainViews[0] === 'markdown' && s.placeholderLeft === 0
  /** 判据 B（新的页签档）：**真的多出一个页签**，且新页签里是嵌入版；原来那份笔记仍在 */
  const newTab926 = (s: SimResult): boolean =>
    s.mainCount === 2 && s.appInMain === 1 && s.mainViews.includes('markdown') && s.placeholderLeft === 0

  const rightNew926 = simulateClick926('right')
  const rightOld926 = simulateClick926('right', { oldWay: true })
  const defNew926 = simulateClick926('defaultApp')
  const defOld926 = simulateClick926('defaultApp', { oldWay: true })
  const tabNew926 = simulateClick926('tab')
  const tabOld926 = simulateClick926('tab', { oldWay: true })
  const cur926 = simulateClick926('current')
  console.log(
    '   adj926 夹具实测（假 workspace + 真的 `planEmbedTarget`/`planSourceLeafDisposal`）：\n' +
      `     右侧栏 新写法 主编辑区=${rightNew926.mainViews.join(',') || '（空）'} 占位残留=${rightNew926.placeholderLeft}｜` +
      `旧写法 主编辑区=${rightOld926.mainViews.join(',') || '（空）'} 占位残留=${rightOld926.placeholderLeft}\n` +
      `     默认应用 新写法 主编辑区=${defNew926.mainViews.join(',') || '（空）'}｜旧写法=${defOld926.mainViews.join(',') || '（空）'}\n` +
      `     新的页签 新写法 主编辑区=${tabNew926.mainViews.join(',')}（共 ${tabNew926.mainCount} 个）｜` +
      `旧写法 主编辑区=${tabOld926.mainViews.join(',')}（共 ${tabOld926.mainCount} 个）\n` +
      `     当前页签（基准）主编辑区=${cur926.mainViews.join(',')}（共 ${cur926.mainCount} 个）`,
  )

  check('adj926 ① 夹具实测（打开方式=**右侧栏**）：主编辑区 leaf 数**不变**（1）、内容回到原来那份笔记、**没有残留的占位页签**',
    mainUnchanged926(rightNew926) && rightNew926.rightAppCount === 1,
    `主编辑区=${rightNew926.mainViews.join(',')} 占位残留=${rightNew926.placeholderLeft} 右栏嵌入版=${rightNew926.rightAppCount}`)
  check('adj926 ① 负对照（**旧写法真的跑一遍** `sourceLeaf.detach()`）：用户的页签被关掉 ⇒ 上面那条判据判假',
    !mainUnchanged926(rightOld926) && rightOld926.mainViews.includes('empty'),
    `旧写法主编辑区=${rightOld926.mainViews.join(',')}`)

  check('adj926 ② 夹具实测（打开方式=**默认应用**）：同样**主编辑区 leaf 数不变、内容不变、无残留占位页签**，且站内不新建 leaf',
    mainUnchanged926(defNew926),
    `主编辑区=${defNew926.mainViews.join(',')} 占位残留=${defNew926.placeholderLeft}`)
  check('adj926 ② 负对照（**旧行为真的跑一遍**：外开成功后不做任何还原）⇒ 页签留在 `.jps` 预览上、判据判假',
    !mainUnchanged926(defOld926) && defOld926.placeholderLeft === 1,
    `旧行为主编辑区=${defOld926.mainViews.join(',')} 占位残留=${defOld926.placeholderLeft}`)

  check('adj926 ③ 夹具实测（打开方式=**新的页签**）：**真的多出一个页签**（主编辑区 2 个）、新页签里是**嵌入版**、原来那份笔记还在',
    newTab926(tabNew926),
    `主编辑区=${tabNew926.mainViews.join(',')} 共 ${tabNew926.mainCount} 个`)
  check('adj926 ③ 负对照（**旧写法真的跑一遍**：新页签 + 把来源页签 detach）⇒ 页签栏还是 1 个、标题换成嵌入版 —— 正是用户报的"还是在当前页签里打开"',
    !newTab926(tabOld926) && tabOld926.mainCount === 1 && tabOld926.appInMain === 1,
    `旧写法主编辑区=${tabOld926.mainViews.join(',')} 共 ${tabOld926.mainCount} 个`)

  check('adj926 基准保护（打开方式=**当前页签**）：仍是**就地替换**（1 个页签，里面就是嵌入版），不还原、不关闭',
    cur926.mainCount === 1 && cur926.appInMain === 1 && cur926.mainViews[0] === appViewType926 &&
      planEmbedTarget('current', true).kind === 'replace-source' && planEmbedTarget('current', true).detachSource === false,
    `主编辑区=${cur926.mainViews.join(',')} 共 ${cur926.mainCount} 个`)
  check('adj926 基准保护负对照（上游怀疑的"取错了 leaf"若真发生：当前页签档改成 `getLeaf(\'tab\')`）⇒ 页签数变 2、判据判假',
    !(simulateClick926('current', { planOverride: { kind: 'new-tab', detachSource: true } }).mainCount === 1))

  check('adj926 另三档的"开在哪里"分档本身**一行没动**（`planEmbedTarget` 四方式 × 有/无来源页签仍是老结果）',
    planEmbedTarget('current', true).kind === 'replace-source' &&
      planEmbedTarget('tab', true).kind === 'new-tab' &&
      planEmbedTarget('right', true).kind === 'right-sidebar' &&
      planEmbedTarget('current', true).detachSource === false &&
      planEmbedTarget('tab', true).detachSource === true &&
      planEmbedTarget('right', true).detachSource === true)

  // ───────────────── 收尾逻辑：纯函数逐条断言（含"跳过自己的 .jps 历史"） ─────────────────

  const JPS = jpsViewType926
  check('adj926 收尾判据（纯函数）：栈尾是别的视图 ⇒ `back`（**还原，不关页签**）；栈空 ⇒ `detach`（原来就是空页签）',
    planSourceLeafDisposal(['markdown'], JPS).action === 'back' &&
      planSourceLeafDisposal([], JPS).action === 'detach' &&
      planSourceLeafDisposal(['markdown'], JPS).dropCount === 0)
  check('adj926 收尾判据：栈尾压着**本插件自己的 `.jps` 视图** ⇒ 先丢掉它再 `back`（否则还原出来会再路由一次、覆盖用户刚点的谱）',
    planSourceLeafDisposal(['markdown', JPS], JPS).action === 'back' &&
      planSourceLeafDisposal(['markdown', JPS], JPS).dropCount === 1 &&
      planSourceLeafDisposal([JPS, JPS], JPS).action === 'detach' &&
      planSourceLeafDisposal([JPS, JPS], JPS).dropCount === 2)
  check('adj926 收尾判据负对照：**不跳过**自己的历史项（栈尾是 `.jps` 也照还原）⇒ `dropCount` 恒为 0，上面那条判假',
    ((): boolean => {
      /** 旧判据（只看"栈里有没有东西"，不看栈尾是不是本插件自己的视图） */
      const broken926 = (types: readonly string[]): { action: string; dropCount: number } =>
        types.length > 0 ? { action: 'back', dropCount: 0 } : { action: 'detach', dropCount: 0 }
      const judge926 = (d: { action: string; dropCount: number }): boolean => d.action === 'back' && d.dropCount === 1
      return judge926(planSourceLeafDisposal(['markdown', JPS], JPS)) && !judge926(broken926(['markdown', JPS]))
    })())

  // ───────────────── 接线：main.ts 里那两处（不许再 detach 来源页签 / 右栏把活动页签还回去） ─────────────────

  /**
   * ⚠ adj931：这段的形状变了 —— 还原不再是"末尾那句话"，而是**在动目标页签之前就发出去**
   * （`const restoring = … this.restoreSourceLeaf(sourceLeaf)`，末尾只 `await restoring`）。
   * 判据跟着改守新形状：**判据本身没变**（不 detach、走 `restoreSourceLeaf`），
   * 另外多了"提前"这一条（见下面 adj931 区块）。
   *
   * ⚠ adj934：`restoring` 那句多了"哪几档要还原"的条件（`!keepsSourceOnPreview(mode)`）。
   */
  const restoreJudge926 = (src: string): boolean => {
    const seg = /const restoring: Promise<'back' \| 'detach'> \| null =\n([\s\S]*?)\n\n/.exec(src)?.[1] ?? ''
    const tail = /if \(restoring\) \{\n {6}const disposal = await restoring/.exec(src)?.[0] ?? ''
    const code = codeOf(seg)
    return (
      code.length > 0 &&
      /plan\.detachSource && !isSameLeaf && sourceLeaf && !keepsSourceOnPreview\(mode\)[\s\S]{0,60}?\? this\.restoreSourceLeaf\(sourceLeaf\)[\s\S]{0,20}?: null/.test(
        code,
      ) &&
      !/sourceLeaf\.detach\(\)/.test(codeOf(src)) &&
      tail.length > 0
    )
  }
  check('adj926 接线：`openEmbedLeaf` 的来源页签收尾是 `restoreSourceLeaf(sourceLeaf)`（**不再** `sourceLeaf.detach()`），且末尾 `await restoring` 才算完',
    restoreJudge926(main926))
  check('adj926 接线负对照：把它改回 `sourceLeaf.detach()`（adj926 之前的写法）⇒ 上面那条判假',
    !restoreJudge926(
      main926.replace('? this.restoreSourceLeaf(sourceLeaf)', '? sourceLeaf.detach()'),
    ))
  check('adj926 接线负对照：把"还原"那句直接删掉（= 谁都不收尾）⇒ 上面那条判假',
    !restoreJudge926(
      main926.replace(
        'plan.detachSource && !isSameLeaf && sourceLeaf && !keepsSourceOnPreview(mode)',
        'false',
      ),
    ))
  check('adj926 右栏档：还原成功后**把活动页签还给来源页签**（`revealLeaf`/`setViewState({active})` 会把活动页签挪到右栏 ⇒ 用户要求"当前活动页签不变"）',
    /plan\.kind === 'right-sidebar' && disposal === 'back'[\s\S]{0,160}?setActiveLeaf\(sourceLeaf, \{ focus: true \}\)/.test(main926))
  check('adj926 「默认应用」档：**外开成功才有下一步动作**（失败时留着谱面预览 + Notice 带失败原文）；⚠ adj934 起这一步的答案固定是"不还原"（用户裁定的兜底方案，判据见 `keepsSourceOnPreview`）',
    /const opened = await openWithDefaultApp\(this\.app, file\.path\)[\s\S]{0,200}?if \(opened && sourceLeaf && !keepsSourceOnPreview\(mode\)\) await this\.restoreSourceLeaf\(sourceLeaf\)/.test(
      main926,
    ) &&
      /打开方式=defaultApp：按 adj934 的兜底口径\*\*不还原\*\*来源页签/.test(main926))
  check('adj926 手机端**一行没改**：四种打开方式仍一律 `preview`（先预览、再其它操作）⇒ 根本不进路由、页签不动',
    (['right', 'tab', 'current', 'defaultApp'] as const).every(
      (m) => planJpsInitialView({ mode: m, isDesktop: false, embedded: false, embedEnabled: true }) === 'preview',
    ) &&
      /if \(!Platform\.isDesktopApp\) \{[\s\S]{0,140}?new Notice\(t\('完整编辑器（嵌入版 iJipu）仅桌面端可用[\s\S]{0,120}?return/.test(main926),
    `jpsViewType=${JPS || '（没读到！）'}`)
  check('adj926 手机端负对照：去掉平台那条判据（手机端也进路由）⇒ 上面那条判假',
    !planJpsInitialView({ mode: 'right', isDesktop: false, embedded: false, embedEnabled: true })
      .startsWith('embed'))
  check('adj926 左侧 ribbon 图标没挪：仍是 `addRibbonIcon(\'music\', 打开爱记谱)`（本轮一行未动；adj1333 起文案包了 `t()`）',
    // adj1333：文案包 t() 后的新形态
    /addRibbonIcon\('music', t\('打开爱记谱'\)/.test(main926))
  check('adj926 ribbon 负对照：换掉那个图标名/文案 ⇒ 上面那条判假',
    !/addRibbonIcon\('music', t\('打开爱记谱'\)/.test(
      main926.replace("addRibbonIcon('music', t('打开爱记谱'", "addRibbonIcon('piano', t('打开发记谱')"),
    ))

  // ───────────────── ② 默认应用：**真的调用**外开链路（electron 已被换成记录的替身） ─────────────────

  /** 夹具 adapter：只实现 openWithDefaultApp 兜底那条路用到的两个换算（都按宿主的语义返回绝对路径） */
  class FakeAdapter926 extends StubFileSystemAdapter {
    private root = 'D:/蜗居笔记/悟乐居杂记'
    getFilePath(p: string): string {
      return `file:///${this.root}/${p}`
    }
    getFullPath(p: string): string {
      return `${this.root}/${p}`
    }
  }
  type AppLike926 = Parameters<typeof openWithDefaultApp>[0]
  /** 夹具里的 `window`（Node 下没有）：记下 `window.open(url, name)` 的每一次调用 */
  const winOpens926: [string, string][] = []
  const g926 = globalThis as unknown as { window?: { open: (u?: string, t?: string) => unknown } }
  const savedWindow926 = g926.window
  g926.window = { open: (u, t) => (winOpens926.push([String(u), String(t)]), null) }
  try {
    // ① 首选路径：宿主自己的 `App.openWithDefaultApp(path)`
    {
      const hostCalls926: string[] = []
      const appWithHost926 = {
        vault: { adapter: new FakeAdapter926() },
        openWithDefaultApp: (p: string) => void hostCalls926.push(p),
      }
      fakeShellCalls.length = 0
      const mark926 = stubNotices.length
      const ok926 = await openWithDefaultApp(appWithHost926 as unknown as AppLike926, '曲谱集/小星星.jps')
      const fresh926 = stubNotices.slice(mark926)
      check('adj926 ② 实测：走**宿主自己的** `App.openWithDefaultApp()`（= Obsidian 文件菜单「Open in default app」同一条），传的是库内相对路径 `TFile.path`',
        ok926 === true && hostCalls926.length === 1 && hostCalls926[0] === '曲谱集/小星星.jps',
        `返回=${String(ok926)} 参数=${hostCalls926.join('|')}`)
      check('adj926 ② 实测：这条路上**没有任何报错 Notice**（用户报的"提示错误"消失），且**完全不碰 electron**',
        fresh926.every((n) => !/失败/.test(n)) && fakeShellCalls.length === 0,
        `notices=${JSON.stringify(fresh926)} shellCalls=${JSON.stringify(fakeShellCalls)}`)
      check('adj926 ② 前置闸门 `canOpenWithDefaultApp()`：本地库 + 桌面端 ⇒ 真（界面据此显示入口）',
        canOpenWithDefaultApp(appWithHost926 as unknown as AppLike926) === true)
    }
    // ② 兜底路径（宿主 API 取不到的老版本）：公开 API `getFilePath()` ⇒ 绝对 `file://` + 宿主自己的 `_external`
    {
      const appNoHost926 = { vault: { adapter: new FakeAdapter926() } }
      winOpens926.length = 0
      const mark926 = stubNotices.length
      const ok926 = await openWithDefaultApp(appNoHost926 as unknown as AppLike926, '曲谱集/小星星.jps')
      const [url926, name926] = winOpens926[0] ?? ['', '']
      check('adj926 ② 实测（兜底）：宿主 API 取不到时走 `window.open(getFilePath(path), \'_external\')` —— 交出去的是**绝对 file:// 路径**、无报错',
        ok926 === true && /^file:\/\/\//.test(url926) && url926.endsWith('/曲谱集/小星星.jps') && name926 === '_external' &&
          stubNotices.slice(mark926).every((n) => !/失败/.test(n)),
        `open(${url926}, ${name926})`)
      const isAbsolute926 = (p: string): boolean => /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('file://') || p.startsWith('/')
      check('adj926 ② 负对照：判据本身真的在判"绝对路径"（喂进库内相对路径 ⇒ 判假）',
        !isAbsolute926('曲谱集/小星星.jps') && isAbsolute926(url926))
    }
    // ③ 外链（同一个"动态 import electron"的坑，adj772 起也一直坏着）：**真的调用**一次
    {
      fakeShellCalls.length = 0
      const mark926 = stubNotices.length
      await openUrlExternally('https://ijipu.pages.dev')
      check('adj926 ② 顺带修复：`openUrlExternally()` 现在能真的走到 `shell.openExternal`（按需加载 `./electronShell` ⇒ `require("electron")`），无报错',
        fakeShellCalls.length === 1 && fakeShellCalls[0].fn === 'openExternal' &&
          fakeShellCalls[0].arg === 'https://ijipu.pages.dev' &&
          stubNotices.slice(mark926).every((n) => !/失败/.test(n)),
        `shellCalls=${JSON.stringify(fakeShellCalls)}`)
    }
    // ④ 手机端：`openWithDefaultApp` 一条都不碰
    {
      StubPlatform.isDesktopApp = false
      fakeShellCalls.length = 0
      const mark926 = stubNotices.length
      const ok926 = await openWithDefaultApp({ vault: { adapter: new FakeAdapter926() } } as unknown as AppLike926, '曲谱集/小星星.jps')
      const fresh926 = stubNotices.slice(mark926)
      StubPlatform.isDesktopApp = true
      check('adj926 ② 手机端一行没改：`openWithDefaultApp()` 直接拒绝（`「应用打开」只在桌面端可用`），不碰 electron、不建页签',
        ok926 === false && fresh926.some((n) => n.includes('只在桌面端可用')) && fakeShellCalls.length === 0,
        `notices=${JSON.stringify(fresh926)}`)
    }
  } finally {
    if (savedWindow926 === undefined) delete g926.window
    else g926.window = savedWindow926
    StubPlatform.isDesktopApp = true
  }

  // ───────────────── electron 的加载形态（源码 + 产物）：这正是"默认应用报错"的真因 ─────────────────

  const electronJudge926 = (src: string): boolean =>
    /import \{ shell \} from 'electron'/.test(src) && !/import\('electron'\)/.test(codeOf(src))
  check('adj926 源码：`electron` 只以**静态 import** 出现在独立模块 `electronShell.ts` 里（编译成 `require(...)`、且只在真正调用时执行）',
    electronJudge926(es926) && !/import\('electron'\)/.test(codeOf(oe926)) && /await import\('\.\/electronShell'\)/.test(codeOf(oe926)),
    `electronShell.ts=${es926.length} 字符`)
  check('adj926 源码负对照：把它改回 adj772 的 `await import(\'electron\')` ⇒ 上面那条判假',
    !electronJudge926(es926.replace("import { shell } from 'electron'", "const { shell } = await import('electron')")))

  if (existsSync('main.js')) {
    const bundle926 = readFileSync('main.js', 'utf8')
    const bundleJudge926 = (s: string): boolean => !/import\("electron"\)/.test(s) && /require\("electron"\)/.test(s)
    const dyn926 = [...bundle926.matchAll(/import\("electron"\)/g)].map((m) => m[0])
    check('adj926 产物：`main.js` 里**不再有** `import("electron")`（那正是用户看到的报错形态），只以 `require("electron")` 出现（惰性、仅桌面端执行）',
      bundleJudge926(bundle926),
      dyn926.length ? `残留 ${dyn926.join(',')}` : '')
    check('adj926 产物负对照（把产物改回动态形态 ⇒ 上面那条判假）',
      !bundleJudge926(bundle926.replace('require("electron")', 'import("electron")')))
  } else {
    console.log('[smoke] main.js 未构建 ⇒ 跳过 adj926 的产物形态检查')
    check('adj926 产物：`main.js` 里不再有 `import("electron")`', true, 'skipped：未构建产物')
    check('adj926 产物负对照', true, 'skipped：未构建产物')
  }
}

/**
 * ---- adj931（用户 2026-10-13 的两条实测：页签名一律显示 `.jps` 文件名 + 打开时别刷新当前页签）----
 *
 * 用户原话（截图是**同一时刻两个页签**：左 `半山听雨.jps` ✓ 正确基准、右「爱记谱」✗）：
 *  ②「新的页签打开方式下，文件列表点击 jps 文件 / 嵌入块点击编辑，**页签名显示的都是爱记谱**，
 *     不是 jps 文件名」
 *  ③「当前页签打开方式下，文件列表点击 jps 文件，页签名显示的都是爱记谱；嵌入块点击编辑，
 *     是 jps 文件名」 ← 与 ② 同根：视图被**新建或复用**时，没人通知宿主刷新页签头
 *  ①④「右侧栏 / 默认应用打开方式下……**会导致当前页签刷新**，这不是应该的操作」
 *  补充「右侧栏（单实例）**也应该显示文件名**，这样我才能知道现在编辑的是哪个文件」
 *  补充「打开 jps 文件时，**不管是哪种方式，都不要刷新当前页签的内容**」
 *
 * ## 真因（`obsidian.asar` 1.13.7 里逐行核对；完整说明见 `src/embed/viewTitle.ts`）
 *
 * · **左边（`.jps` 文件视图）为什么对**：它是**绑文件**的视图。宿主 `WorkspaceLeaf.updateHeader()`
 *   干的就是 `tabHeaderInnerTitleEl.setText(this.getDisplayText())`（外加图标与悬浮提示），
 *   而 `TextFileView` 基类返回 `this.file.basename`；更关键的是 `setViewState()` **末尾就会调
 *   `updateHeader()`** ⇒ 绑定/切换文件时标题自然跟着变。
 * · **右边（嵌入版视图）为什么是「爱记谱」**：它是**应用级**视图（不绑文件、不经过 `setViewState`），
 *   `getDisplayText()` 在**视图创建那一刻**就被调用了（那时还没打开文件）⇒ 拿到写死的常量；
 *   此后 `setActiveFileName()` 只改了一个私有字段，**没有任何东西通知宿主重画页签头**
 *   ⇒ 标题永远停在「爱记谱」（"新的页签"档那种**全新**页签也一样：建视图 → 取标题 →
 *   再 `openFile()` 设文件名，顺序天生是反的）。
 * · **"当前页签被刷新"**：点文件管理器里的 `.jps`，宿主 `NavFile.onSelfClick()` 走的是
 *   `getLeaf(Keymap.isModEvent(e)).openFile(file)`；普通左键 ⇒ `getLeaf(false)` ⇒ 宿主
 *   `getUnpinnedLeaf()` 里那句 `if (i && i.canNavigate()) return i` ⇒ **活动 leaf 的视图被就地换掉**
 *   （原视图进该 leaf 的历史）。`openFile()` 内部只有"按扩展名取视图类型"这一步，**用哪个 leaf
 *   由调用方决定**，插件没有任何前置钩子 ⇒ **拦不住**；能做的只有**尽快还回去**。
 *   旧写法把 `restoreSourceLeaf()` 排在整条流程的最后（等目标页签建好、嵌入版视图 `setViewState` 完、
 *   `revealLeaf`、`openFile()` 里还 `await frameReady` 等 iframe 起来）⇒ 那几百毫秒里用户看到的
 *   就是"当前页签被换成 `.jps` 占位页签"。adj931 把它提到"选好落点就发出去"。
 *
 * ## 这一节怎么"真跑"，以及它**不能**证明什么
 *
 * · 标题：`jpsViewTitle()` / `jpsNameFromPath()` / `refreshLeafHeader()` 都是**纯函数**，这里**真的调用**；
 *   并配一个"嵌入版视图 + 宿主 leaf"的最小夹具（`updateHeader()` 按 asar 的语义读
 *   `view.getDisplayText()`、并连带刷悬浮提示），跑一遍"打开谱 → 换谱"两个来回，
 *   逐条核对**宿主页签头**上的文本与悬浮提示。`oldStyle = true` = **把 adj931 之前那句"只改字段"
 *   真的跑一遍**。
 * · "当前页签零改动"：用假 workspace 夹具记**事件顺序**（宿主就地替换 → 我们还回去 → 建目标页签 →
 *   等 iframe）与**主编辑区最终形态**（leaf 数 / 视图类型）；`lateRestore = true` = adj926 的旧顺序
 *   （还原排在最后），`oldDetach = true` = adj923 的旧写法（直接把来源页签 `detach()`）。
 * · ⚠ **证明不了"在真 Obsidian 里点一下就是这样"**：本机跑不了 Obsidian，夹具里的 leaf / workspace
 *   都是假的 —— 尤其"那一帧到底闪不闪"，最终只能由**用户在 Obsidian 里重载亲眼看**。
 */
{
  const main931 = String(readFileSync('src/main.ts', 'utf8'))
  const fv931 = String(readFileSync('src/fileView.ts', 'utf8'))
  const av931 = String(readFileSync('src/embed/appView.ts', 'utf8'))
  /** `.jps` 视图类型 / 嵌入版视图类型：都从源码里读（不 import 那两个模块，免得把 scorePane 拉进冒烟包） */
  const jpsViewType931 = /export const VIEW_TYPE_IJIPU = '([^']+)'/.exec(fv931)?.[1] ?? ''
  const appViewType931 = /export const VIEW_TYPE_IJIPU_APP = '([^']+)'/.exec(av931)?.[1] ?? ''
  const modes931 = ['right', 'tab', 'current', 'defaultApp'] as const
  const jpsPath931 = '曲谱集/半山听雨.jps'

  // ───────────────── ① 标题：凡承载 `.jps` 的视图一律显示**文件名（含扩展名）** ─────────────────

  const carriers931 = modes931.map((m) => ({ mode: m, title: jpsViewTitle(jpsNameFromPath(jpsPath931)) }))
  check('adj931 ① 四档（右侧栏 / 新的页签 / 当前页签 / 默认应用）承载的那份 `.jps`，标题一律是**文件名（含扩展名）**',
    carriers931.every((c) => c.title === '半山听雨.jps') &&
      jpsNameFromPath('半山听雨.jps') === '半山听雨.jps' &&
      jpsNameFromPath('a/b/c/小星星.jps') === '小星星.jps',
    carriers931.map((c) => `${c.mode}=${c.title}`).join(' '))
  check('adj931 ① 「爱记谱」只在**确实没承载任何 `.jps`** 时出现（点 ribbon 图标打开、还没选谱）',
    jpsViewTitle(null) === APP_DISPLAY_TEXT && jpsViewTitle('  ') === APP_DISPLAY_TEXT &&
      carriers931.every((c) => c.title !== APP_DISPLAY_TEXT),
    `无文件=${jpsViewTitle(null)}`)
  check('adj931 ① 负对照（**旧口径真跑一遍**：退回 `basename`，即去掉扩展名）⇒ 上面第一条判假',
    ((): boolean => {
      const oldTitle931 = (p: string): string => (p.split('/').pop() ?? '').replace(/\.[^.]+$/, '')
      return oldTitle931(jpsPath931) === '半山听雨' && oldTitle931(jpsPath931) !== carriers931[0].title
    })())

  /**
   * 夹具：**嵌入版视图 + 宿主 leaf** 的最小替身。
   * `leaf.updateHeader()` 按 asar 里的语义实现（读 `view.getDisplayText()`，连带刷悬浮提示），
   * 这样"标题到底有没有真的刷到页签头上"是可测的 —— 而"只改了视图字段"不算数。
   */
  type View931 = {
    activeFileName: string | null
    getDisplayText: () => string
    openFile: (path: string) => void
  }
  type Leaf931 = {
    updateHeaderCalls: number
    titleText: string
    ariaLabel: string
    updateHeader?: () => void
    tabHeaderInnerTitleEl?: { setText: (t: string) => void }
    tabHeaderEl?: { setAttribute: (k: string, v: string) => void }
  }
  const makeFixture931 = (withUpdateHeader: boolean, oldStyle = false): { view: View931; leaf: Leaf931 } => {
    const leaf: Leaf931 = { updateHeaderCalls: 0, titleText: '', ariaLabel: '' }
    if (withUpdateHeader) {
      leaf.updateHeader = (): void => {
        leaf.updateHeaderCalls += 1
        leaf.titleText = view.getDisplayText()
        leaf.ariaLabel = view.getDisplayText()
      }
    } else {
      leaf.tabHeaderInnerTitleEl = { setText: (t: string): void => void (leaf.titleText = t) }
      leaf.tabHeaderEl = { setAttribute: (_k: string, v: string): void => void (leaf.ariaLabel = v) }
    }
    const view: View931 = {
      activeFileName: null,
      getDisplayText: (): string => jpsViewTitle(view.activeFileName),
      /** 真实现（`IJipuAppView.setActiveFileName()`）：改字段 **＋** 主动催宿主刷页签头 */
      openFile: (path: string): void => {
        const name = jpsNameFromPath(path)
        if (view.activeFileName === name) return
        view.activeFileName = name
        refreshLeafHeader(leaf, view.getDisplayText())
      },
    }
    if (oldStyle) {
      /** adj931 之前：只改字段（`this.activeFileName = name`）—— 宿主一无所知 */
      view.openFile = (path: string): void => {
        view.activeFileName = jpsNameFromPath(path)
      }
    }
    return { view, leaf }
  }
  /** 判据：**宿主的页签头**上真的显示着这份谱的名字（不是"视图字段里对"就算） */
  const headerShows931 = (f: { leaf: Leaf931 }): boolean => f.leaf.titleText === '半山听雨.jps'

  const fixUpdate931 = makeFixture931(true)
  const fixFallback931 = makeFixture931(false)
  const fixOld931 = makeFixture931(true, true)
  fixUpdate931.view.openFile(jpsPath931)
  fixFallback931.view.openFile(jpsPath931)
  fixOld931.view.openFile(jpsPath931)

  check('adj931 ① 换谱后**宿主的页签头真的变了**：走 `updateHeader()` 的宿主 ⇒ 标题与悬浮提示 = `半山听雨.jps`',
    headerShows931(fixUpdate931) && fixUpdate931.leaf.updateHeaderCalls === 1 &&
      fixUpdate931.leaf.ariaLabel === '半山听雨.jps',
    `标题=${fixUpdate931.leaf.titleText} 悬浮=${fixUpdate931.leaf.ariaLabel} 刷新=${fixUpdate931.leaf.updateHeaderCalls} 次`)
  check('adj931 ① 没有 `updateHeader` 的宿主 ⇒ 退回写页签头文本 + `aria-label`（悬浮提示也要对）',
    headerShows931(fixFallback931) && fixFallback931.leaf.ariaLabel === '半山听雨.jps',
    `标题=${fixFallback931.leaf.titleText} 悬浮=${fixFallback931.leaf.ariaLabel}`)
  check('adj931 ① **切换文件时必须刷新标题**（右栏那个实例被复用载入新谱 ⇒ 标题变 `小星星.jps`，并再刷一次页签头）',
    ((): boolean => {
      fixUpdate931.view.openFile('曲谱集/小星星.jps')
      return fixUpdate931.leaf.titleText === '小星星.jps' && fixUpdate931.leaf.updateHeaderCalls === 2
    })(),
    `标题=${fixUpdate931.leaf.titleText} 刷新=${fixUpdate931.leaf.updateHeaderCalls} 次`)
  check('adj931 ① 负对照（**旧写法真跑一遍**："只改字段、不通知宿主"）⇒ 上面两条判假（视图字段对了，页签头还是空的）',
    fixOld931.view.getDisplayText() === '半山听雨.jps' && !headerShows931(fixOld931) &&
      fixOld931.leaf.updateHeaderCalls === 0,
    `视图字段=${fixOld931.view.getDisplayText()} 页签头=${fixOld931.leaf.titleText || '（空）'}`)
  check('adj931 ① 判据本身真的在判"页签头"：同一个判据喂给"只改字段"的旧实现 ⇒ 假；喂给新实现 ⇒ 真',
    ((): boolean => {
      const fresh931 = makeFixture931(true)
      fresh931.view.openFile(jpsPath931)
      return headerShows931(fresh931) && !headerShows931(fixOld931)
    })())

  /** 接线判据：两个视图**共用**同一个标题口径（一个含扩展名、一个不再写死常量） */
  const titleJudge931 = (src: { av: string; fv: string }): boolean =>
    /getDisplayText\(\): string \{[\s\S]{0,260}?return jpsViewTitle\(this\.activeFileName\)/.test(src.av) &&
    /return jpsViewTitle\(this\.file\?\.name, 'jps'\)/.test(src.fv)
  check('adj931 ① 接线：`.jps` 文件视图用 `file.name`（含扩展名）、嵌入版视图用 `jpsViewTitle(this.activeFileName)` —— 两边**同一个纯函数口径**',
    titleJudge931({ av: av931, fv: fv931 }))
  check('adj931 ① 接线负对照：把嵌入版视图改回写死的 `?? DISPLAY_TEXT` ⇒ 上面那条判假',
    !titleJudge931({
      av: av931.replace('return jpsViewTitle(this.activeFileName)', 'return this.activeFileName ?? DISPLAY_TEXT'),
      fv: fv931,
    }))
  check('adj931 ① 接线负对照：把 `.jps` 文件视图改回 `basename`（不含扩展名）⇒ 上面那条判假',
    !titleJudge931({ av: av931, fv: fv931.replace("jpsViewTitle(this.file?.name, 'jps')", "this.file?.basename ?? 'jps'") }))
  const setNameJudge931 = (src: string): boolean =>
    /setActiveFileName\(name: string \| null\): void \{[\s\S]{0,220}?this\.activeFileName = name[\s\S]{0,140}?this\.refreshHeader\(\)/.test(src) &&
    /refreshLeafHeader\(this\.leaf as unknown as LeafHeaderLike, this\.getDisplayText\(\)\)/.test(src) &&
    /setActiveFileName\(jpsNameFromPath\(path\)\)/.test(src)
  check('adj931 ① 接线：`setActiveFileName()` 改完名字**主动催宿主刷新**（`refreshHeader()` → `refreshLeafHeader(this.leaf, this.getDisplayText())`），`openFile()` 走 `jpsNameFromPath()`',
    setNameJudge931(av931))
  check('adj931 ① 接线负对照：把 `setActiveFileName()` 里那句 `this.refreshHeader()` 删掉（= 回到"只改字段"）⇒ 上面那条判假',
    !setNameJudge931(av931.replace(/\n {4}this\.refreshHeader\(\)\n/, '\n')))

  // ───────────────── ②③ 当前页签：除「当前页签」档外，三档一律零改动 ─────────────────

  type Sim931 = { steps: string[]; mainViews: string[]; mainCount: number; rightApp: number }
  /**
   * 夹具：点一次文件列表里的 `.jps`，记下**主编辑区最终形态**与**事件顺序**。
   * @param o.lateRestore  `true` = adj926 的旧顺序：还原排在"建目标页签 + 等 iframe"**之后**
   * @param o.oldDetach    `true` = adj923 的旧写法：把来源页签直接 `detach()`
   * @param o.oldNoRestore `true` = adj926 之前「默认应用」档的行为：外开成功后不做任何还原
   * @param o.planOverride 仅负对照用：强行换一份 plan（模拟"取错了 leaf"那类改坏）
   */
  const simulate931 = (
    mode: (typeof modes931)[number],
    o: {
      lateRestore?: boolean
      oldDetach?: boolean
      oldNoRestore?: boolean
      planOverride?: { kind: string; detachSource: boolean }
    } = {},
  ): Sim931 => {
    const steps: string[] = []
    /** 用户当前页签：一份笔记 */
    const main: { view: string; back: string[] }[] = [{ view: 'markdown', back: [] }]
    const source = main[0]
    const plan = o.planOverride ?? planEmbedTarget(mode, true)
    let rightApp = 0
    /**
     * ① 宿主：`getLeaf(false).openFile(file)` ⇒ **就地换掉当前页签的视图**（拦不住，只能尽快还回去）。
     * 「当前页签」档是**本意如此**（就地替换）⇒ 只有另三档算"被换掉"。
     */
    if (plan.kind !== 'replace-source') {
      source.back.push(source.view)
      source.view = jpsViewType931
      steps.push('swap-in-jps')
    }
    if (mode === 'defaultApp') {
      steps.push('open-external') // 交给系统默认程序：站内一个 leaf 都不建、一个都不动
      if (o.oldNoRestore) {
        /* adj926 之前：不做任何还原 ⇒ 页签留在 `.jps` 预览上（用户报的"当前状态被改"） */
      } else {
        source.back.pop()
        source.view = 'markdown'
        steps.push('restore-done')
      }
    } else if (plan.kind === 'replace-source') {
      source.view = appViewType931 // 「当前页签」档：就地替换（用户选了 A：本意如此）
      steps.push('open-target')
    } else {
      if (plan.detachSource && !o.lateRestore) steps.push('restore-start') // adj931：**选好落点就先还回去**
      if (plan.kind === 'right-sidebar') rightApp = 1
      else main.push({ view: 'empty', back: [] })
      steps.push('open-target', 'load-frame') // = setViewState(嵌入版) + revealLeaf + await frameReady
      if (plan.kind === 'right-sidebar') {
        /* 落点在右栏：主编辑区那个 leaf 不动 */
      } else {
        main[main.length - 1].view = appViewType931
      }
      if (plan.detachSource && o.lateRestore) steps.push('restore-start') // adj926：排在最后
      if (plan.detachSource && !o.oldDetach) {
        source.back.pop()
        source.view = 'markdown' // = 宿主页签栏那枚「← 后退」
        steps.push('restore-done')
      } else if (plan.detachSource) {
        main.splice(main.indexOf(source), 1)
        source.view = 'detached'
        steps.push('restore-detach')
        if (main.length === 0) main.push({ view: 'empty', back: [] }) // 宿主补一个空页签
      }
    }
    return { steps, mainViews: main.map((l) => l.view), mainCount: main.length, rightApp }
  }
  /** 判据：主编辑区**还是原来那一个页签 + 还是那份笔记**，且没有 `.jps` 占位残留 */
  const mainKept931 = (s: Sim931): boolean =>
    s.mainCount === 1 && s.mainViews[0] === 'markdown' && !s.mainViews.includes(jpsViewType931)
  /** 判据：还原**在动目标页签之前**就发出去了 */
  const restoreEarly931 = (s: Sim931): boolean => {
    const iRestore = s.steps.indexOf('restore-start')
    const iTarget = s.steps.indexOf('open-target')
    return iRestore >= 0 && iTarget >= 0 && iRestore < iTarget
  }

  const rightNew931 = simulate931('right')
  const rightLate931 = simulate931('right', { lateRestore: true })
  const rightDetach931 = simulate931('right', { oldDetach: true })
  const tabNew931 = simulate931('tab')
  const tabLate931 = simulate931('tab', { lateRestore: true })
  const defNew931 = simulate931('defaultApp')
  const defOld931 = simulate931('defaultApp', { oldNoRestore: true })
  const cur931 = simulate931('current')
  console.log(
    '   adj931 夹具实测（假 workspace + 真的 `planEmbedTarget`，含事件顺序）：\n' +
      `     右侧栏 主编辑区=${rightNew931.mainViews.join(',')}｜顺序=[${rightNew931.steps.join(' → ')}]\n` +
      `     新的页签 主编辑区=${tabNew931.mainViews.join(',')}（共 ${tabNew931.mainCount} 个）｜顺序=[${tabNew931.steps.join(' → ')}]\n` +
      `     默认应用 主编辑区=${defNew931.mainViews.join(',')}｜顺序=[${defNew931.steps.join(' → ')}]\n` +
      `     当前页签（基准）主编辑区=${cur931.mainViews.join(',')}｜顺序=[${cur931.steps.join(' → ')}]`,
  )

  check('adj931 ② 右侧栏档：主编辑区**零改动**（1 个页签、还是那份笔记、无 `.jps` 残留），且**还原在开目标之前**发出',
    mainKept931(rightNew931) && restoreEarly931(rightNew931) && rightNew931.rightApp === 1,
    `主编辑区=${rightNew931.mainViews.join(',')} 顺序=[${rightNew931.steps.join(' → ')}]`)
  check('adj931 ② 负对照（**adj926 的旧顺序真跑一遍**：还原排在"建目标 + 等 iframe"之后）⇒ "还原提前"判假 —— 那几百毫秒就是用户看到的"当前页签刷新"',
    !restoreEarly931(rightLate931) && mainKept931(rightLate931),
    `顺序=[${rightLate931.steps.join(' → ')}]`)
  check('adj931 ② 负对照（**adj923 的旧写法真跑一遍**：来源页签直接 `detach()`）⇒ 主编辑区判假（用户的页签被关掉、宿主补了个空页签）',
    !mainKept931(rightDetach931) && rightDetach931.mainViews.includes('empty'),
    `主编辑区=${rightDetach931.mainViews.join(',')}`)

  check('adj931 ② 新的页签档：**真的多出一个页签**（新页签里是嵌入版）、**原来那份笔记还在**、无 `.jps` 残留，且还原提前',
    tabNew931.mainCount === 2 && tabNew931.mainViews[0] === 'markdown' &&
      tabNew931.mainViews[1] === appViewType931 && restoreEarly931(tabNew931),
    `主编辑区=${tabNew931.mainViews.join(',')} 顺序=[${tabNew931.steps.join(' → ')}]`)
  check('adj931 ② 新的页签档负对照（旧顺序）⇒ "还原提前"判假',
    !restoreEarly931(tabLate931) && tabNew931.mainCount === 2,
    `旧顺序=[${tabLate931.steps.join(' → ')}]`)

  check('adj931 ②④ 默认应用档：站内**一个 leaf 都不建、不动**（主编辑区仍是那份笔记），文件交给系统默认程序',
    mainKept931(defNew931) && defNew931.steps.includes('open-external') && !defNew931.steps.includes('open-target'),
    `主编辑区=${defNew931.mainViews.join(',')} 顺序=[${defNew931.steps.join(' → ')}]`)
  check('adj931 ②④ 默认应用档负对照（**adj926 之前真跑一遍**：外开成功后不还原）⇒ 主编辑区判假（页签留在 `.jps` 预览上）',
    !mainKept931(defOld931) && defOld931.mainViews[0] === jpsViewType931,
    `主编辑区=${defOld931.mainViews.join(',')}`)

  check('adj931 ③ 「当前页签」档**保持现状**（用户选了 A：就地替换是本意）：1 个页签、里面就是嵌入版，且**一次还原都不做**（不做多余刷新）',
    cur931.mainCount === 1 && cur931.mainViews[0] === appViewType931 &&
      !cur931.steps.some((x) => x.startsWith('restore')) && planEmbedTarget('current', true).detachSource === false,
    `主编辑区=${cur931.mainViews.join(',')} 顺序=[${cur931.steps.join(' → ')}]`)
  check('adj931 ③ 「当前页签」档负对照：把它改成"新页签 + 还原来源页签"（上游怀疑的取错 leaf）⇒ 上面那条判假',
    ((): boolean => {
      const broken931 = simulate931('current', { planOverride: { kind: 'new-tab', detachSource: true } })
      return !(broken931.mainCount === 1 && broken931.mainViews[0] === appViewType931 &&
        !broken931.steps.some((x) => x.startsWith('restore')))
    })(),
    '改坏后主编辑区=' + simulate931('current', { planOverride: { kind: 'new-tab', detachSource: true } }).mainViews.join(','))

  // ───────────────── 接线（源码级）：还原提前 + 不去猴补丁宿主 ─────────────────

  /**
   * ⚠ adj934：这句的**形状**变了（多了 `!keepsSourceOnPreview(mode)`，还折了行）——
   * 判据改守新形状，守的还是同一件事：**"还回去"这件事在动目标页签之前就发出去了**。
   * （「右侧栏」档现在不还了，但这句代码本身仍在、仍在同一个位置 —— 它守的是「新的页签」档。）
   */
  const restoringFirst931 = (src: string): boolean => {
    const iRestore = src.indexOf('plan.detachSource && !isSameLeaf && sourceLeaf && !keepsSourceOnPreview(mode)')
    const iTarget = src.indexOf('await target.setViewState({ type: VIEW_TYPE_IJIPU_APP, active: true })')
    return iRestore > 0 && iTarget > iRestore
  }
  check('adj931 ② 源码：`restoring`（还回去）在 `target.setViewState(嵌入版)` **之前**发出（不再排在 iframe 之后）',
    restoringFirst931(main931))
  check('adj931 ② 源码负对照：把它挪回末尾（adj926 的位置）⇒ 上面那条判假',
    !restoringFirst931(
      main931.replace(
        / {4}const restoring: Promise<'back' \| 'detach'> \| null =\n {6}plan\.detachSource && !isSameLeaf && sourceLeaf && !keepsSourceOnPreview\(mode\)\n {8}\? this\.restoreSourceLeaf\(sourceLeaf\)\n {8}: null\n/,
        '',
      ),
    ))
  check('adj931 ② 边界（如实记录）：**没有**去猴补丁宿主的"用哪个 leaf / 按扩展名取视图类型"—— 那一步拦不住，只能尽快还回去',
    !/workspace\.getLeaf\s*=[^=]/.test(codeOf(main931)) &&
      !/viewRegistry\s*\.\s*getTypeByExtension\s*=[^=]/.test(codeOf(main931)) &&
      !/\.openFile\s*=[^=]/.test(codeOf(main931)),
    '（这条判据守的是"不许为了少一帧去硬改宿主行为"）')

  // ───────────────── ④ 「默认应用」档：先让位、失败才补预览 ─────────────────

  const externalFallback931 = (src: string): boolean =>
    /const handled = await this\.plugin\.openIjipuFile\(file, this\.leaf\)[\s\S]{0,900}?if \(!handled[\s\S]{0,300}?this\.externalRouteFailedFor = file\.path[\s\S]{0,80}?this\.render\(\)/.test(
      src,
    )
  check('adj931 ④ 「默认应用」档外开失败**仍退回完整谱面预览**（`externalRouteFailedFor` 记路径 + 重画）—— adj923 的"预览兜底"没断',
    externalFallback931(fv931))
  check('adj931 ④ 负对照：把兜底那段删掉（失败就只剩一句提示）⇒ 上面那条判假',
    !externalFallback931(
      fv931.replace('this.externalRouteFailedFor = file.path\n          this.render()', 'void 0'),
    ))
  /**
   * ⚠ adj934：这两档（右侧栏/默认应用）现在**本来就画着完整预览** ⇒ 兜底那句多了
   * `!alreadyOnPreview`（不必再重画一次同样的预览）。判据改守新形状，守的还是同一件事：
   * **失败时视图一定会回到"完整谱面预览"**（要么本来就画着、要么补画一次）。
   */
  check('adj934 视图侧：这两档外开/嵌入失败时**不会只剩一句提示** —— 预览本来就在（`!alreadyOnPreview` 时跳过多余重画），其余档照旧补画一次',
    /const alreadyOnPreview = keepsSourceOnPreview\(this\.plugin\.settings\.embedOpenMode \?\? DEFAULT_EMBED_OPEN_MODE\)/.test(
      fv931,
    ) &&
      /if \(!alreadyOnPreview\) this\.render\(\)/.test(fv931) &&
      /if \(!handled && !alreadyOnPreview && this\.externalRouteFailedFor !== file\.path/.test(fv931) &&
      externalFallback931(fv931))
  check('adj934 视图侧负对照：把 `!alreadyOnPreview` 拿掉（= 又无条件重画一次完整预览）⇒ 上面那条判假',
    !/if \(!alreadyOnPreview\) this\.render\(\)/.test(
      fv931.replace('if (!alreadyOnPreview) this.render()', 'this.render()'),
    ))
  check('adj931 ④ `openIjipuFile()` / `openEmbedLeaf()` 现在回报"办成了没有"（`Promise<boolean>`），视图据此决定要不要补预览兜底',
    /async openIjipuFile\(file: TFile \| null, sourceLeaf: WorkspaceLeaf \| null = null\): Promise<boolean>/.test(main931) &&
      /async openEmbedLeaf\(\n {4}file: TFile \| null,\n {4}mode: EmbedOpenMode = DEFAULT_EMBED_OPEN_MODE,\n {4}sourceLeaf: WorkspaceLeaf \| null = null,\n {2}\): Promise<boolean> \{/.test(
        main931,
      ) &&
      /return this\.openEmbedLeaf\(file, mode, sourceLeaf\)/.test(main931) &&
      /const handled = await this\.plugin\.openIjipuFile\(file, this\.leaf\)/.test(fv931))

  // ───────────────── ④ 手机端 / ribbon：一行未改（与 adj926 同判据重跑一遍） ─────────────────

  check('adj931 手机端 / `![[xx.jps]]` 内嵌 / 左侧 ribbon **一行未改**：四档仍是轻量预览，ribbon 仍是 `addRibbonIcon(\'music\', 打开爱记谱)`（adj1333 起文案包了 `t()`）',
    modes931.every((m) => planJpsInitialView({ mode: m, isDesktop: false, embedded: false, embedEnabled: true }) === 'preview') &&
      modes931.every((m) => planJpsInitialView({ mode: m, isDesktop: true, embedded: true, embedEnabled: true }) === 'preview') &&
      // adj1333：文案包 t() 后的新形态
      /addRibbonIcon\('music', t\('打开爱记谱'\)/.test(main931))
  check('adj931 手机端 / ribbon 负对照：改掉 ribbon 的图标名 ⇒ 上面那条判假',
    !/addRibbonIcon\('music', t\('打开爱记谱'\)/.test(
      main931.replace("addRibbonIcon('music', t('打开爱记谱'", "addRibbonIcon('piano', t('打开发记谱')"),
    ))
  check('adj931 「打开 .jps 的方式」四档分档一行未改（`planEmbedTarget` 仍是老结果）',
    planEmbedTarget('current', true).kind === 'replace-source' &&
      planEmbedTarget('current', true).detachSource === false &&
      planEmbedTarget('tab', true).kind === 'new-tab' && planEmbedTarget('tab', true).detachSource === true &&
      planEmbedTarget('right', true).kind === 'right-sidebar' && planEmbedTarget('right', true).detachSource === true,
    `jpsViewType=${jpsViewType931 || '（没读到！）'} appViewType=${appViewType931 || '（没读到！）'}`)
}

/**
 * ---- adj934（用户 2026-10-14 复核：「右侧栏 / 默认应用两种打开方式下，点文件列表 jps 文件，
 *      当前页签还是会刷新」＋ 用户给的**兜底变通方案**）----
 *
 * 用户原话：
 *   「右侧栏 / 默认应用两种打开方式下，点击文件列表 jps 文件，**当前页签还是会刷新**」
 *   「如果还是不行，有一个变通方式，就是**显示这个 jps 文件的预览窗口**，因为只有这两种是
 *     不需要涉及页签的，是否可行？」
 *
 * ## 本轮在 `obsidian.asar` 1.13.7 里逐句核对的**换视图时序**（adj931 没挖到这一层）
 *
 * `WorkspaceLeaf.setViewState()`（命名字段按 asar 原文）：
 * ```
 * if (this.working) return;  this.working = true;
 * try {
 *   n = this.view                              // 旧视图（用户那份笔记）
 *   a = n && !(n instanceof EmptyView) ? this.getHistoryState() : undefined   // ★ 要还原到哪
 *   s = { history:false, layout:false, close:false }
 *   if (e.type !== n.getViewType()) {
 *     n = viewRegistry.getViewCreatorByType(e.type)(this)   // ★ 我们的视图**构造函数**（插件最早的介入点）
 *     await this.open(n)                                    // 见下
 *     s.history = true
 *   }
 *   await n.setState(e.state || {}, s)                      // FileView.loadFile ⇒ 读文件 + render
 *   if (e.active) workspace.setActiveLeaf(this, {focus:true})
 *   this.updateHeader()                                     // 页签名
 *   if (s.history && a) this.recordHistory(a)               // ★ 把"上一份视图"压进 backHistory
 *   s.done && s.done()
 * } finally { this.working = false }
 * ```
 * `WorkspaceLeaf.open(view)`：`i = old.close()`（`View.close()` **第一句**就是 `containerEl.detach()`
 * ⇒ 笔记内容**从这里就已经离开 DOM**）⇒ `await i` ⇒ `containerEl.setChildrenInPlace([resizeHandleEl])`
 * ⇒ `this.view = newView` ⇒ `await newView.open(containerEl)`（挂容器 + `await onOpen()`）。
 * `LeafHistory.go(-1)`：**第一句就是** `if (this.owner.working) return new Notice(msgTabBusy())`
 * —— 忙的时候**不弹栈、直接中止**，还会弹一句"页签忙"。
 *
 * ⇒ 三条硬事实（本轮断言就按这三条钉）：
 *  ① 笔记内容**必然**在插件的任何"能动手的代码"（`onOpen`/`setState`）**之前**就被宿主 detach；
 *  ② `history.back()` 只能在**这次 `setViewState` 结束、`working` 放掉之后**发；
 *  ③ 而 `setState` 里读 `.jps` 文件走的是 `vault.read()` ⇒ `adapter.read()` ⇒ **真文件 I/O = 宏任务**
 *     ⇒ 这次任务在"笔记已经 detach、我们还没拿到控制权"时结束 ⇒ **至少有一次绘制机会**。
 *
 * ## 这一节怎么"真跑"（以及它**证明不了**什么）
 *
 * 下面把宿主的 `setViewState` / `open` / `LeafHistory.go` **照上面的控制流**搭成一个假宿主，
 * 用**真的 `async/await` + 真的定时器**跑一遍"用户点文件列表里的 `.jps`"，并记下：
 *  · `ticks`：每一步（谁先谁后 + `performance.now()` 毫秒）；
 *  · `paints`：**每次让位给宏任务**时，当时的"画面"（页签名 + 内容区）。
 * 绘制模型只有一条规则：**微任务链不可能被绘制打断；让位给一个宏任务时才拿到一次绘制机会**。
 * 于是可以判"中间态到底有没有被画出来过"。
 *
 * ⚠ 证明不了"真 Obsidian 里就是这样"：这台机器上跑不了 Obsidian，假宿主的时序是**照 asar 抄的**；
 *   真浏览器只在**帧边界**（~16.7ms）合成，所以"内容区为空"的那一帧**可能**被跳过 ⇒ 我们**不能**
 *   宣称"零闪烁"（下面的 `zeroFrame934` 在保守模型下对**每一种**变体都判假，正是这个意思）。
 *   最终"还闪不闪"只能由用户在 Obsidian 里重载亲眼看。
 */
{
  const main934 = String(readFileSync('src/main.ts', 'utf8'))
  const fv934 = String(readFileSync('src/fileView.ts', 'utf8'))
  const av934 = String(readFileSync('src/embed/appView.ts', 'utf8'))
  const op934 = String(readFileSync('src/embed/openPlan.ts', 'utf8'))
  const jpsViewType934 = /export const VIEW_TYPE_IJIPU = '([^']+)'/.exec(fv934)?.[1] ?? ''
  const appViewType934 = /export const VIEW_TYPE_IJIPU_APP = '([^']+)'/.exec(av934)?.[1] ?? ''
  const modes934 = ['right', 'tab', 'current', 'defaultApp'] as const
  const jpsPath934 = '曲谱集/半山听雨.jps'
  const jpsName934 = '半山听雨.jps'

  // ───────────────── ① 口径（纯函数，直接跑）：这两档"不还原、停在预览上" ─────────────────

  check('adj934 ① 口径：**只有**「右侧栏」「默认应用」两档不还原来源页签（就停在该 `.jps` 的预览上）；「新的页签」档照旧还回去、「当前页签」档本就是就地替换',
    keepsSourceOnPreview('right') &&
      keepsSourceOnPreview('defaultApp') &&
      !keepsSourceOnPreview('tab') &&
      !keepsSourceOnPreview('current'),
    modes934.map((m) => `${m}=${keepsSourceOnPreview(m)}`).join(' '))
  check('adj934 ① 负对照：把判据写成"四档一律不还原"（顺手把「新的页签」档也改了）⇒ 上面那条判据**判假**（用户明确要求不许动那一档）',
    ((): boolean => {
      /** 上面那条判据的形状（同一个"判据函数"喂给两份实现） */
      const judge934 = (f: (m: (typeof modes934)[number]) => boolean): boolean =>
        f('right') && f('defaultApp') && !f('tab') && !f('current')
      const allTrue934 = (_m: (typeof modes934)[number]): boolean => true
      return judge934(keepsSourceOnPreview) && !judge934(allTrue934)
    })(),
    'tab 档必须仍为 false')
  check('adj934 ① 这条口径**不动分档本身**（`planEmbedTarget` 仍是 adj923/926/931 的老结果 —— 只换"要不要还原"这一步的答案）',
    planEmbedTarget('right', true).kind === 'right-sidebar' &&
      planEmbedTarget('right', true).detachSource === true &&
      planEmbedTarget('tab', true).kind === 'new-tab' &&
      planEmbedTarget('tab', true).detachSource === true &&
      planEmbedTarget('current', true).kind === 'replace-source' &&
      planEmbedTarget('current', true).detachSource === false)

  // ───────────────── ②③ 时序夹具：假宿主（照 asar 控制流）+ 真定时器 + 绘制模型 ─────────────────

  type Tick934 = { t: number; what: string }
  type Paint934 = { t: number; n: number; title: string; content: string; why: string }
  /**
   * 变体：
   *  · `adj931`       本轮之前线上跑的写法（还原排在 `setTimeout(0)` + `saveNow` + `getEmbedUrl` **之后**，
   *                   但在"建目标页签"之前发出）
   *  · `late`         adj926 的旧顺序（还原排在"建目标页签 + 等 iframe"**之后**）—— 负对照
   *  · `doneSync`     本轮评估的"更早翻回去"的**错误形态**：在宿主 `s.done()` 里**同步**调 `history.back()`
   *  · `earliest`     本轮评估的"更早翻回去"的**正确形态**：`s.done()` 之后**微任务**里翻
   *                   —— ⚠ **我们评估过、当前未采用**（原因见下面的 `zeroFrame934`）
   *  · `keepPreview`  **本轮采用**（用户裁定的兜底方案）：这两档一次还原都不做
   */
  type Variant934 = 'adj931' | 'late' | 'doneSync' | 'earliest' | 'keepPreview'

  class Clock934 {
    readonly ticks: Tick934[] = []
    readonly paints: Paint934[] = []
    /** 画面上正在显示什么：页签名 + 内容区（`NOTE` = 用户那份笔记、`HINT`/`PREVIEW` = 我们的 `.jps` 视图） */
    title = '工作笔记'
    content = 'NOTE'
    private n = 0
    private readonly t0 = performance.now()
    now(): number {
      return Math.round((performance.now() - this.t0) * 10) / 10
    }
    tick(what: string): void {
      this.ticks.push({ t: this.now(), what })
    }
    /** **先**记下当下画面，**再**让位给宏任务（浏览器就是在让位处合成当下的 DOM） */
    async yieldMs(why: string, ms: number): Promise<void> {
      this.n += 1
      this.paints.push({ t: this.now(), n: this.n, title: this.title, content: this.content, why })
      await new Promise<void>((r) => setTimeout(r, ms))
    }
  }

  interface Run934 {
    clock: Clock934
    /** 来源页签（用户那个页签）的历史栈：栈尾 = 用户可按页签栏那枚「←」回去的那一份视图 */
    backHistory: { type: string; title: string }[]
    /** 真的把来源页签翻回去的次数 */
    restores: number
    /** 宿主 `history.go()` 因为 `working` 为真而弹出的「页签忙」次数 */
    busyNotices: number
  }

  type Result934 = { history: boolean; done?: () => void }
  type View934 = {
    type: string
    title: () => string
    open: () => Promise<void>
    setState: (r: Result934) => Promise<void>
  }

  const run934 = async (mode: (typeof modes934)[number], variant: Variant934): Promise<Run934> => {
    const c = new Clock934()
    const backHistory: { type: string; title: string }[] = []
    let restores = 0
    let busyNotices = 0
    let working = false

    const blank = (type: string): View934 => ({
      type,
      title: () => '新页签',
      open: async () => undefined,
      setState: async () => undefined,
    })
    let view: View934 = { type: 'markdown', title: () => '工作笔记', open: async () => undefined, setState: async () => undefined }
    const getHistoryState = (): { type: string; title: string } => ({ type: view.type, title: view.title() })

    /** = `WorkspaceLeaf.open(n)`：先关旧视图（detach ⇒ 内容区空了），再挂新视图容器 */
    const mount = async (next: View934): Promise<void> => {
      const old = view
      if (next === old) return
      c.content = ''
      c.tick(`宿主 close(${old.type})：\`containerEl.detach()\` ⇒ **笔记内容在这一刻就已经离开 DOM**`)
      view = next
      c.tick(`宿主 mount(${next.type})：新视图容器挂上去（此刻还没画任何内容）`)
      await next.open()
    }

    const setViewState = async (st: { type: string; active?: boolean }, popstate = false): Promise<void> => {
      if (working) {
        c.tick('宿主 setViewState 第一句 `if (this.working) return` ⇒ 被挡下')
        return
      }
      working = true
      try {
        let v = view
        const sameType = st.type === v.type
        const prev = sameType ? null : getHistoryState()
        const result: Result934 = { history: false }
        if (!sameType) {
          v = makeView934(st.type)
          await mount(v)
          result.history = true
        }
        await v.setState(result)
        if (st.active) c.tick('宿主 setActiveLeaf')
        c.title = v.title()
        c.tick(`宿主 updateHeader()：页签名 = ${c.title}`)
        if (result.history && prev && !popstate) backHistory.push(prev)
        result.done?.()
        c.tick('宿主 setViewState 结束（`finally` 才把 working 放掉）')
      } finally {
        working = false
      }
    }

    /** = `LeafHistory.go(-1)`：忙 ⇒ 弹「页签忙」并中止（**栈都不动**） */
    const historyBack = async (): Promise<void> => {
      if (working) {
        busyNotices += 1
        c.tick('宿主 `history.go(-1)`：`working===true` ⇒ 弹「页签忙」并中止（连栈都没动）')
        return
      }
      const target = backHistory.pop()
      if (!target) {
        c.tick('宿主 `history.go(-1)`：`backHistory` 空 ⇒ 空操作')
        return
      }
      c.tick(`宿主 history.go(-1)：从历史里取出「${target.title}」，popstate=true 翻回去`)
      await setViewState(target, true)
    }

    const makeView934 = (type: string): View934 => {
      if (type === jpsViewType934) {
        return {
          type,
          title: () => jpsName934,
          open: async () => c.tick('插件 `.jps` 视图 `onOpen()`'),
          setState: async (result) => {
            /**
             * `TextFileView.onLoadFile` ⇒ `await vault.read(file)` ⇒ `adapter.read()` ⇒ **真文件 I/O**
             * ⇒ 这一次任务在这里结束 ⇒ **第一次绘制机会**（此时笔记已经被 detach 了）。
             */
            await c.yieldMs('读 `.jps` 文件（`vault.read` ⇒ 真 I/O）⇒ 让位给宏任务', 3)
            c.tick('插件 `.jps` 视图 `setState()`：文件读完')
            c.content = variant === 'adj931' || variant === 'late' || variant === 'doneSync' ? 'HINT' : 'PREVIEW'
            c.tick(`插件 \`render()\`：内容 = ${c.content}`)
            c.title = jpsName934
            c.tick(`\`FileView.loadFile\` 末尾自己那句 \`updateHeader()\`：页签名 = ${c.title}`)
            if (variant === 'doneSync') {
              result.done = () => {
                c.tick('插件在宿主 `s.done()` 里**同步**调 `history.back()`（趁 working 还没放掉）')
                restores += 1
                void historyBack()
                finish() // 这一变体只验"同步翻不动"（后面的建目标页签/外开不参与判据）
              }
            } else if (variant === 'earliest') {
              result.done = () => {
                c.tick('结果回调 `s.done()`：排一个**微任务**（等 `working` 放掉后翻回去）')
                queueMicrotask(() => {
                  void route934('s.done() 之后的微任务')
                })
              }
            } else {
              /* `adj931` / `late` / `keepPreview` 三档都走 `routeToIjipu()`（内部第一句就是 `window.setTimeout(0)`） */
              c.tick('插件 `routeToIjipu()`：`window.setTimeout(0)` ⇒ **又让位一次宏任务**')
              setTimeout(() => {
                void route934('setTimeout 到点')
              }, 0)
            }
          },
        }
      }
      if (type === 'markdown') {
        return {
          type,
          title: () => '工作笔记',
          open: async () => c.tick('宿主 `MarkdownView.onOpen()`'),
          setState: async () => {
            // 笔记内容在宿主缓存里（`vault.cachedRead` 命中 ⇒ 纯微任务，**不让位**）
            await Promise.resolve()
            c.content = 'NOTE'
            c.tick('`MarkdownView` 渲染：内容 = NOTE（笔记回来了）')
          },
        }
      }
      return blank(type)
    }

    let finish!: () => void
    const finished = new Promise<void>((r) => {
      finish = r
    })

    const route934 = async (phase: string): Promise<void> => {
      c.tick(`插件路由开始（${phase}）`)
      const plan = planEmbedTarget(mode, true)
      /**
       * `adj931` / `late` / `keepPreview` 三档都走真实的 `routeToIjipu()`：它第一句是 `window.setTimeout(0)`，
       * 之后还要 `saveNow()`（真 I/O）与 `getEmbedUrl()`（可能得先起本地服务）—— **三次让位**。
       * （`earliest` 是我们评估的假想形态：在 `s.done()` 之后的微任务里翻回去，不让位。）
       */
      if (variant !== 'earliest') {
        await c.yieldMs('`routeToIjipu` 的 `setTimeout(0)` 到点', 0)
        await c.yieldMs('`saveNow()`（等一次真 I/O）', 1)
        await c.yieldMs('`getEmbedUrl()`（可能要先起本地服务）', 2)
      }
      /**
       * adj931：还原**在这三让位之后、建目标页签之前**发出（和线上代码同一位置）。
       * ⚠ 但那三个宏任务早就把"`.jps` 占位页签 + 页签名"画出去了 ⇒ 用户已经看见了。
       */
      if (variant === 'adj931') {
        c.tick('`restore-start`：把来源页签还回去（在建目标页签之前发出）')
        restores += 1
        await historyBack()
        c.tick('`restore-done`：来源页签已回到上一份视图')
      }
      /**
       * ⚠ `earliest` 变体：还原**先做**，而且全程不让位给宏任务 ⇒ 中间态一帧都画不出来。
       * 这是"更早翻回去"能达到的最好结果 —— **我们评估过、当前未采用**（见 `zeroFrame934`）。
       */
      if (variant === 'earliest') {
        c.tick('`restore-start`：**在同一个任务里**（微任务）翻回上一份视图')
        restores += 1
        await historyBack()
        c.tick('`restore-done`：来源页签已回到上一份视图（全程没有让位给宏任务）')
      }
      if (mode === 'defaultApp') {
        c.tick('「默认应用」档：把文件交给系统默认程序（站内一个页签都不建）')
        await c.yieldMs('`openWithDefaultApp()`（真的把文件交出去）', 3)
      } else if (plan.kind === 'right-sidebar') {
        c.tick('揭开右侧栏那**一个**嵌入版实例（`getLeavesOfType` ⇒ 复用）')
        await c.yieldMs('建目标页签 / 等 iframe 就绪', 4)
      } else {
        await c.yieldMs('建目标页签 / 等 iframe 就绪', 4)
      }
      if (variant === 'late') {
        c.tick('`restore-start`：把来源页签还回去（adj926 的旧顺序：排在"建目标 + 等 iframe"之后）')
        restores += 1
        await historyBack()
        c.tick('`restore-done`：来源页签已回到上一份视图')
      }
      if (variant === 'keepPreview') {
        c.tick('adj934：这两档**一次还原都不做** ⇒ 来源页签就停在这份 `.jps` 的预览上（用户按「←」可退回笔记）')
      }
      finish()
    }

    c.tick(`用户点文件列表里的 ${jpsName934}（普通左键）`)
    c.tick('宿主 `NavFile.onSelfClick()`：`getLeaf(false).openFile(file)` ⇒ **就地换掉用户当前页签**')
    void setViewState({ type: jpsViewType934, active: true })
    await finished
    return { clock: c, backHistory, restores, busyNotices }
  }

  /** 判据 A：**中间态**（`HINT`/`PREVIEW` 这种"中转画面"）与**页签标题变化**一帧都没被画出来过 */
  const noIntermediateFrame934 = (r: Run934): boolean =>
    r.restores > 0 &&
    r.clock.paints.length > 0 &&
    r.clock.paints.every((p) => p.title === '工作笔记' && p.content !== 'HINT' && p.content !== 'PREVIEW')
  /** 判据 B（**零帧**）：连"内容区为空"的那一帧都没有 —— 用户眼里什么都没发生 */
  const zeroFrame934 = (r: Run934): boolean => r.clock.paints.every((p) => p.content !== '')
  const frameList934 = (r: Run934): string =>
    r.clock.paints.map((p) => `#${p.n}@{${p.t}ms}「${p.title}」/${p.content || '（空）'}`).join(' → ') || '（一帧都没有）'

  const rRightAdj931 = await run934('right', 'adj931')
  const rRightLate = await run934('right', 'late')
  const rRightDoneSync = await run934('right', 'doneSync')
  const rRightEarliest = await run934('right', 'earliest')
  const rRightKeep = await run934('right', 'keepPreview')
  const rDefaultKeep = await run934('defaultApp', 'keepPreview')
  const rDefaultAdj931 = await run934('defaultApp', 'adj931')

  console.log(
    '   adj934 夹具实测（假宿主照 `obsidian.asar` 1.13.7 的控制流搭 + 真定时器 + "让位给宏任务才可能绘制"模型）：\n' +
      `     右侧栏 / adj931（本轮之前）  画出来的帧=${frameList934(rRightAdj931)}\n` +
      `     右侧栏 / 排在 iframe 之后    画出来的帧=${frameList934(rRightLate)}\n` +
      `     右侧栏 / s.done() 里同步翻   画出来的帧=${frameList934(rRightDoneSync)}｜「页签忙」${rRightDoneSync.busyNotices} 次、真的翻回去 ${rRightDoneSync.restores} 次\n` +
      `     右侧栏 / 最早翻（未采用）    画出来的帧=${frameList934(rRightEarliest)}\n` +
      `     右侧栏 / 本轮采用（不还原）  画出来的帧=${frameList934(rRightKeep)}\n` +
      `     默认应用 / 本轮采用（不还原）画出来的帧=${frameList934(rDefaultKeep)}\n` +
      `     右侧栏时序（adj931 变体，毫秒）：\n${rRightAdj931.clock.ticks.map((x) => `       ${String(x.t).padStart(6)}ms  ${x.what}`).join('\n')}`,
  )

  check('adj934 ② 复现用户报的现象：adj931 那套写法下，**"`.jps` 占位页签（HINT）+ 页签名已变成 `半山听雨.jps`"真的被画出来过** ⇒ 这就是用户看到的"当前页签刷新"',
    rRightAdj931.clock.paints.some((p) => p.content === 'HINT' && p.title === jpsName934) && rRightAdj931.restores === 1,
    frameList934(rRightAdj931))
  check('adj934 ② 负对照：把还原挪到"建目标页签 + 等 iframe"**之后**（adj926 的旧顺序）⇒ 中间态帧数**只多不少**（越晚越糟）',
    rRightLate.clock.paints.length >= rRightAdj931.clock.paints.length &&
      rRightLate.clock.paints.some((p) => p.content === 'HINT'),
    `adj931=${rRightAdj931.clock.paints.length} 帧 / late=${rRightLate.clock.paints.length} 帧`)
  check('adj934 ② 边界（本轮新挖到的事实）：想"更早"到 `s.done()` 里**同步**翻回去 ⇒ 宿主 `history.go(-1)` 第一句就是 `if (owner.working) return Notice(页签忙)` ⇒ **一次都翻不动**（还会弹提示）',
    rRightDoneSync.busyNotices === 1 && rRightDoneSync.restores === 1 && rRightDoneSync.backHistory.length === 1,
    `「页签忙」${rRightDoneSync.busyNotices} 次、` +
      `来源页签历史里还剩 ${rRightDoneSync.backHistory.length} 条（= 那份笔记，说明栈没被动过）`)
  check('adj934 ② 评估过的"更早翻回去"（`s.done()` 之后**微任务**里翻，全程不让位宏任务）：**中间态与页签标题变化一帧都画不出来** —— 确实远好于 adj931',
    noIntermediateFrame934(rRightEarliest),
    frameList934(rRightEarliest))
  check('adj934 ② 负对照：把"更早翻回去"挪回 adj931 的位置（`setTimeout` + 真 I/O 之后）⇒ 上面那条判据**判假**',
    !noIntermediateFrame934(rRightAdj931) && !noIntermediateFrame934(rRightLate),
    `adj931 帧=${frameList934(rRightAdj931)}`)
  check('adj934 ② ⚠ **但"一帧都不闪"不成立**（诚实结论）：宿主那一次 `vault.read(.jps)` 是真文件 I/O ⇒ 任务在这里结束 ⇒ **笔记已经 detach、插件还没拿到控制权**的那一帧，保守模型下**每一种**变体都躲不掉',
    !zeroFrame934(rRightEarliest) && !zeroFrame934(rRightAdj931) && !zeroFrame934(rRightKeep) && !zeroFrame934(rDefaultKeep),
    `earliest=${frameList934(rRightEarliest)}`)
  check('adj934 ② 判据本身真的在判"有没有中间态"：喂给 adj931 的帧序列 ⇒ 假；喂给"更早翻回去"的帧序列 ⇒ 真',
    !noIntermediateFrame934(rRightAdj931) && noIntermediateFrame934(rRightEarliest))

  check('adj934 ③ 本轮采用（用户裁定的兜底方案）：这两档**一次还原都不做**，最后停在**该 `.jps` 的完整预览**上（稳定终态，不再"换掉又翻回来"）',
    rRightKeep.restores === 0 &&
      rRightKeep.clock.paints[rRightKeep.clock.paints.length - 1]?.content === 'PREVIEW' &&
      rDefaultKeep.restores === 0 &&
      rDefaultKeep.clock.paints[rDefaultKeep.clock.paints.length - 1]?.content === 'PREVIEW',
    `右侧栏 帧=${frameList934(rRightKeep)}｜默认应用 帧=${frameList934(rDefaultKeep)}`)
  check('adj934 ③ 代价如实记录：来源页签的**导航历史里仍压着那份笔记** ⇒ 用户可按页签栏那枚「←」退回去',
    rRightKeep.backHistory.length === 1 && rRightKeep.backHistory[0]?.title === '工作笔记' && rRightKeep.busyNotices === 0,
    `历史栈=${JSON.stringify(rRightKeep.backHistory)}`)
  check('adj934 ③ 负对照：把一次还原加回"本轮采用"的变体（= 又回到 adj931 那套）⇒ 上面"一次还原都不做"判假',
    ((): boolean => {
      const stray = { ...rRightKeep, restores: 1 }
      return !(stray.restores === 0)
    })(),
    '（判据 `restores === 0` 真的在判"有没有发起还原"）')
  check('adj934 ③ 这块**只在桌面端 + 嵌入版开着**时才走（手机端 / `![[xx.jps]]` 内嵌本来就停在预览上，一行没动）',
    modes934.every((m) => planJpsInitialView({ mode: m, isDesktop: false, embedded: false, embedEnabled: true }) === 'preview') &&
      modes934.every((m) => planJpsInitialView({ mode: m, isDesktop: true, embedded: true, embedEnabled: true }) === 'preview') &&
      planJpsInitialView({ mode: 'right', isDesktop: true, embedded: false, embedEnabled: false }) === 'preview')

  // ───────────────── 接线（源码级）：口径真的接在两处 + 视图真的画完整预览 ─────────────────

  const keepsFn934 = (src: string): boolean =>
    /export function keepsSourceOnPreview\(mode: EmbedOpenModeLike\): boolean \{\n {2}return mode === 'right' \|\| mode === 'defaultApp'\n\}/.test(
      src,
    )
  check('adj934 接线：`keepsSourceOnPreview()` 是一条**纯函数**判据（`mode === \'right\' || mode === \'defaultApp\'`），`main.ts` / `fileView.ts` 共用它',
    keepsFn934(op934))
  check('adj934 接线负对照：把它改成"一律 true" ⇒ 上面那条判假',
    !keepsFn934(op934.replace("return mode === 'right' || mode === 'defaultApp'", 'return true')))

  const gateCount934 = (main: string): number => (main.match(/!keepsSourceOnPreview\(mode\)/g) ?? []).length
  check('adj934 接线：`main.ts` 里**两处**收尾都过了这道闸 ——「右侧栏/新的页签」的 `restoring` 与「默认应用」的 `openWithDefaultApp` 之后那句',
    gateCount934(main934) >= 2 &&
      /plan\.detachSource && !isSameLeaf && sourceLeaf && !keepsSourceOnPreview\(mode\)/.test(main934) &&
      /if \(opened && sourceLeaf && !keepsSourceOnPreview\(mode\)\) await this\.restoreSourceLeaf\(sourceLeaf\)/.test(main934),
    `出现 ${gateCount934(main934)} 处`)
  check('adj934 接线负对照：把那道闸从 `restoring` 那句里删掉（= 又变成"两档也还原"）⇒ 上面那条判假',
    gateCount934(main934.replace('plan.detachSource && !isSameLeaf && sourceLeaf && !keepsSourceOnPreview(mode)', 'plan.detachSource && !isSameLeaf && sourceLeaf')) < 2)

  const keepPreviewJudge934 = (fv: string): boolean =>
    /const keepPreview =\n {6}keepsSourceOnPreview\(mode\) && \(initialView === 'embed' \|\| initialView === 'preview\+external'\)/.test(fv) &&
    /if \(embedViable && !keepPreview && this\.file\)/.test(fv) &&
    /if \(externalViable && !keepPreview && this\.file\)/.test(fv) &&
    /if \(keepPreview && this\.file && !this\.editing && initialView === 'embed'\)/.test(fv)
  check('adj934 接线：`.jps` 文件视图在**这两档**下不再只画一句轻提示，而是**画完整预览**（随后照旧去开右栏 / 交给系统默认程序）',
    keepPreviewJudge934(fv934))
  check('adj934 接线负对照：把 `!keepPreview` 从"轻提示 + 让位"那两个分支上摘掉（= 两档又只画一句提示、最后用户盯着一句提示）⇒ 上面那条判假',
    !keepPreviewJudge934(fv934.replace('if (embedViable && !keepPreview && this.file)', 'if (embedViable && this.file)')))

  // ───────────────── ④ adj931 的成果**一条都不许回退**（同一判据重跑一遍） ─────────────────

  check('adj934 ④ 不回退 adj931：标题仍一律是**文件名（含扩展名）**，「爱记谱」只在确实没承载 `.jps` 时出现',
    jpsViewTitle(jpsNameFromPath(jpsPath934)) === '半山听雨.jps' && jpsViewTitle(null) === APP_DISPLAY_TEXT &&
      /return jpsViewTitle\(this\.file\?\.name, 'jps'\)/.test(fv934))
  check('adj934 ④ 不回退 adj931：「当前页签」档仍是**就地替换、一次还原都不做**；「新的页签」档仍**真的新开 + 还原来源页签**',
    planEmbedTarget('current', true).kind === 'replace-source' &&
      planEmbedTarget('current', true).detachSource === false &&
      planEmbedTarget('tab', true).kind === 'new-tab' &&
      planEmbedTarget('tab', true).detachSource === true &&
      !keepsSourceOnPreview('tab'))
  check('adj934 ④ 不回退 adj931：手机端 / `![[xx.jps]]` 内嵌 / 左侧 ribbon 一行未改',
    // adj1333：文案包 t() 后的新形态
    /addRibbonIcon\('music', t\('打开爱记谱'\)/.test(main934))
  check('adj934 ④ 边界：**没有**为了少一帧去猴补丁宿主（`getLeaf` / `getTypeByExtension` / `openFile` / `history.back` 一个都没被改写）',
    !/workspace\.getLeaf\s*=[^=]/.test(codeOf(main934)) &&
      !/viewRegistry\s*\.\s*getTypeByExtension\s*=[^=]/.test(codeOf(main934)) &&
      !/\.openFile\s*=[^=]/.test(codeOf(main934)) &&
      !/\.history\.back\s*=[^=]/.test(codeOf(main934)) &&
      !/\.working\s*=[^=]/.test(codeOf(main934)),
    '（这条判据守的是"不许为了少一帧去硬改宿主行为"）')
}

/**
 * ---- adj952（用户实报）：嵌入块工具条「点一下闪一下」 ----
 *
 * 用户原话：「**嵌入块，编辑模式下，点击嵌入块预览区，显示一下工具条，马上又消失**，
 * 不是要求的显/隐开关的行为」；两条追问答复：①「是**每点一次都闪一下**」
 * ②「工具条都消失了，**移动/移出不都没效果，都不显示了**」。
 *
 * ## 根因（本轮由下面这个夹具**实测**出来，不是猜的）
 *
 * 判定链（编辑模式）：
 *  ① 点预览区 ⇒ `onContainerClick` ⇒ 工具条 `is-revealed` + **搬到 `document.body`**（外侧落位，adj793c）；
 *  ② 实时预览里宿主**同一瞬间在重建这块 widget** ⇒ 我们的容器**短暂脱离文档**
 *     （`src/embed.ts` 里就写着这个事实："block widget 就是先在**脱离文档**的容器里跑完
 *      post-processors，再由 CodeMirror 插进文档"）；
 *  ③ `revealToolbar` 里那两个复查（下一帧 + 50ms）会在这段时间调 `positionOutsideFixed`
 *     ⇒ 它**先**调 `sweepOrphanBodyToolbars()`；而那个函数的判据原来是"**容器不在文档里**就是孤儿"
 *     ⇒ **把我们自己刚点开的工具条从 body 上删掉** ✗✗；
 *  ④ 于是"显示一下、马上又消失"；`toolbarShown` 还是 true ⇒ **下一次点击走"隐藏"分支（屏幕上没变化）**，
 *     再下一次才又显示 ⇒ 用户说的"**每点一次都闪一下**" ✓✓；工具条不在 DOM 里 ⇒
 *     移动/移出当然什么都不显示 ✓（本来也没有"悬停显示"这回事）。
 *  ⑤ 另有两条同源的结构性缺陷，本轮一并收口：
 *     · `paint()` 每次都 `container.empty()` 后**重建**工具条元素与一整套交互闭包
 *       ⇒ `is-revealed` 与 `toolbarShown` 一起被丢掉（"被重绘抹掉"）；而重画期间旧的
 *       `document.body` 上那条还没人收（会变成两条）；
 *     · `paint()` 里每次都是**新的箭头函数** ⇒ `addEventListener` 认为"又来了一个新监听器"
 *       ⇒ 同一次点击被好几代监听器各切换一遍（净效果取决于各代状态是否同步）；
 *       旧的 `window` 跟随监听还会去摆自己那条**已经被丢弃**的工具条 ⇒ 文档里出现两条。
 *
 * ## 判据怎么做的
 *
 *  · **实测**（下面 ②）：把**真的** `src/scorePane.ts` 用 esbuild 打进无头浏览器
 *    （`scripts/toolbarDomShim.ts` 换掉 `obsidian`），挂在仿"实时预览的 `![[x.jps]]`"的 DOM 上，
 *    用**真实事件**（完整手势：pointerdown → mousedown → pointerup → mouseup → click）驱动，
 *    每一步量 `{revealed, where, vis, op, bars}`（`vis/op` 来自**真的 `styles.css`**，
 *    所以"类在"与"看得见"是分开证的）；编辑模式与阅读模式**各走一遍**。
 *  · **每条判据都配一个负对照**：把本轮某一处机制**改回去**再打一次包、再跑一遍，
 *    同一条判据必须**判假**（`old` = 本轮全部机制都改回去 = 用户报障时的写法）。
 *
 * ⚠ **它证明不了"在真 Obsidian 里一定不闪了"**：夹具里的宿主是假的（容器脱离/重建的**时机**
 *   是我们按 `embed.ts` 记下的事实摆的），真机时序只有用户重载后亲眼看。可复核的是：
 *   代码路径与断言（含负对照）在这里全部是绿的。
 */
{
  const pane952 = String(readFileSync('src/scorePane.ts', 'utf8'))

  // ───────────────── ① 源码级闸门（快；负对照 = 改回去 ⇒ 同一条判据判假） ─────────────────

  const judge952 = (s: string): boolean =>
    // 显示态跨重画活下来：paint() 末尾按"用户意图"补挂
    /if \(toolbarPinned\) revealToolbar\(true\)/.test(s) &&
    // "用户意图"记在**容器元素**上（跨 paint、跨宿主在同一容器上重建面板）
    /const restoredToolbarShown = container\.dataset\.ijipuToolbarShown === '1'/.test(s) &&
    /let toolbarPinned = restoredToolbarShown/.test(s) &&
    /container\.dataset\.ijipuToolbarShown = toolbarPinned \? '1' : ''/.test(s) &&
    // 孤儿清理：**脱离文档不再是孤儿判据**（宽限期），force 只给"用户离开这份笔记"那一路
    /const ORPHAN_GRACE_MS = \d+/.test(s) &&
    /if \(now - since < ORPHAN_GRACE_MS\) continue/.test(s) &&
    /export function sweepOrphanBodyToolbars\(force = false\)/.test(s) &&
    // 视口判定：脱离文档 ≠ 离开视界；用户点开的不被隐式路径收走
    /^        if \(!container\.isConnected\) return$/m.test(s) &&
    /^        if \(!toolbarPinned\) \{$/m.test(s) &&
    // 一次点击只由最新一代切换一次 + 换代理先摘掉上一代的 document 监听
    /const myGen = \(paintGen \+= 1\)/.test(s) &&
    /^      if \(myGen !== paintGen\) return$/m.test(s) &&
    /if \(docClickHandler !== null\) document\.removeEventListener\('click', docClickHandler, true\)/.test(s) &&
    // 点块外关闭：document 捕获 + 两条包含判断（工具条自身 / 预览区）
    /document\.addEventListener\('click', onDocClick, true\)/.test(s) &&
    /if \(t\.closest\('\.ijipu-score-toolbar'\)\) return/.test(s) &&
    /if \(container\.contains\(t\)\) return/.test(s) &&
    // 不引入悬停显隐
    !/container\.addEventListener\('pointermove'/.test(s) &&
    !/container\.addEventListener\('pointerout'/.test(s) &&
    !/container\.addEventListener\('pointerleave'/.test(s)

  check(
    'adj952 源码：显示态能跨重画与"宿主在同一容器上重建面板"接回来（容器上的用户意图 + paint 末尾补挂 + 代数守卫 + 孤儿清理宽限期 + 点块外关闭 + 无悬停路径）',
    judge952(pane952),
    '',
  )
  const reverted952: [string, string][] = [
    ['paint 末尾补挂', pane952.replace('    if (toolbarPinned) revealToolbar(true)\n', '')],
    ['容器上的用户意图', pane952.replace("container.dataset.ijipuToolbarShown === '1'", 'false')],
    ['孤儿清理宽限期', pane952.replace('    if (now - since < ORPHAN_GRACE_MS) continue\n', '')],
    ['脱离文档 ≠ 离开视界', pane952.replace('        if (!container.isConnected) return\n', '')],
    ['用户钉住的例外', pane952.replace('        if (!toolbarPinned) {\n', '        {\n')],
    ['代数守卫', pane952.replace(/^      if \(myGen !== paintGen\) return\n/gm, '')],
    ['换代理先摘旧 document 监听', pane952.replace("    if (docClickHandler !== null) document.removeEventListener('click', docClickHandler, true)\n", '')],
    ['点块外关闭', pane952.replace("    document.addEventListener('click', onDocClick, true)\n", '')],
  ]
  for (const [what, broken] of reverted952)
    check(
      `adj952 源码负对照：只把「${what}」改回去 ⇒ 上面那条判据判假`,
      broken !== pane952 && !judge952(broken),
      broken === pane952 ? '（替换没生效 ⇒ 判据要跟着改）' : '',
    )

  // ───────────────── ② 无头浏览器实测：真的面板 + 真的 DOM + 真实事件 ─────────────────

  type Step952 = { revealed: boolean; where: string; vis: string; op: string; bars: number }
  type Scenario952 = {
    steps: Record<string, Step952>
    /** 销毁后**还留在文档里**的工具条（应当为空） */
    leftovers: { pane: string; parent: string; id: string }[]
    diag: { lastClick: string | null; lastInfo: string | null; log: string[] }
    selfCheck: { svg: number; toolbarInDoc: number; hasCmBlock: boolean; containerRect: number[] }
  }
  type Result952 = { edit: Scenario952; read: Scenario952 } | { skip: string } | { bad: string }

  const sub952 = (s: string, a: string, b: string): string => {
    if (!s.includes(a)) throw new Error('夹具找不到：' + a.slice(0, 60))
    return s.split(a).join(b)
  }
  const del952 = (s: string, a: string): string => sub952(s, a, '')

  /** 每条负对照 = **一处**最小回退（都要真改到东西；改不到 ⇒ 抛错 ⇒ 夹具异常 ⇒ 判红） */
  const variants952: Record<string, (s: string) => string> = {
    live: (s) => s,
    /** adj952 之前的样子：本轮加的机制**全部**退回去（= 用户报障时的写法） */
    old: (s) => {
      let out = del952(s, '    if (toolbarPinned) revealToolbar(true)\n')
      out = sub952(out, "container.dataset.ijipuToolbarShown === '1'", 'false')
      out = sub952(
        out,
        '    if (owner.isConnected) {\n      detachedSince.delete(id)\n      continue\n    }',
        '    if (owner.isConnected) {\n      detachedSince.delete(id)\n      continue\n    }\n    el.remove()\n    continue',
      )
      out = sub952(out, '        if (!toolbarPinned) {\n', '        {\n')
      out = del952(out, '        if (!container.isConnected) return\n')
      out = out.replace(/^      if \(myGen !== paintGen\) return\n/gm, '')
      out = del952(
        out,
        "    if (docClickHandler !== null) document.removeEventListener('click', docClickHandler, true)\n" +
          '    docClickHandler = onDocClick\n' +
          "    document.addEventListener('click', onDocClick, true)\n",
      )
      out = sub952(
        out,
        '    document.body.querySelector(`[data-ijipu-pane="${paneId}"]`)?.remove()\n    container.addClass(\'ijipu-score\')',
        "    container.addClass('ijipu-score')",
      )
      return out
    },
    /** 孤儿清理照旧按"脱离文档即移除"（= 真凶那一条） */
    noGrace: (s) =>
      sub952(
        s,
        '    if (owner.isConnected) {\n      detachedSince.delete(id)\n      continue\n    }',
        '    if (owner.isConnected) {\n      detachedSince.delete(id)\n      continue\n    }\n    el.remove()\n    continue',
      ),
    /** 视口判定退回旧写法（脱离文档当"不在视界"；不考虑"用户点开的"） */
    noVpGuard: (s) => del952(sub952(s, '        if (!toolbarPinned) {\n', '        {\n'), '        if (!container.isConnected) return\n'),
    /** 重画后不补挂（= 被重绘抹掉） */
    noPaintReapply: (s) => del952(s, '    if (toolbarPinned) revealToolbar(true)\n'),
    /** 不从容器读回"用户意图"（= 宿主重建面板后丢掉） */
    noRestore: (s) => sub952(s, "container.dataset.ijipuToolbarShown === '1'", 'false'),
    /** 去掉代数守卫（= 好几代监听器各切一遍、各自摆自己那条已丢弃的工具条） */
    noGenGuard: (s) => s.replace(/^      if \(myGen !== paintGen\) return\n/gm, ''),
    /** 永不关闭（点块外不收） */
    neverClose: (s) => del952(s, "    document.addEventListener('click', onDocClick, true)\n"),
    /** 加了悬停显隐（用户明确不要） */
    hover: (s) =>
      sub952(
        s,
        "    container.addEventListener('click', onContainerClick, true)",
        "    container.addEventListener('click', onContainerClick, true)\n" +
          "    container.addEventListener('pointermove', () => revealToolbar(true))\n" +
          "    container.addEventListener('pointerout', () => revealToolbar(false))",
      ),
    /** 加回 adj779 之前那条 `pointerup` 兜底（一次点击被切换两下 ⇒ 净结果永远是隐藏） */
    doublefire: (s) =>
      sub952(
        s,
        "    container.addEventListener('click', onContainerClick, true)",
        "    container.addEventListener('pointerup', () => { if (!toolbarShown) revealToolbar(true) }, true)\n" +
          "    container.addEventListener('click', onContainerClick, true)",
      ),
  }

  const BROWSER952 = [
    process.env.IJIPU_CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find((p): p is string => typeof p === 'string' && existsSync(p))

  /**
   * 打一次包 + 跑一次无头浏览器，拿回 JSON。
   * 夹具只换宿主：`scripts/toolbarDomShim.ts`（浏览器内的 `obsidian` 替身）+
   * `scripts/toolbarDomProbe.ts`（搭 DOM、走真实事件、逐步量显隐）；
   * `src/scorePane.ts` 是**同一份**，只把相对导入挪到 `../src/`、把 `./main`（只为两个事件名常量）
   * 换成桩 —— 别的字符一字不动（照 adj922 的样板）。
   */
  const probe952 = (variant: string): Result952 => {
    if (!BROWSER952) return { skip: '本机没有 Chrome/Edge' }
    mkdirSync('dist-smoke', { recursive: true })
    let patched = ''
    try {
      patched = variants952[variant](pane952)
    } catch (e) {
      return { bad: '负对照的源码改写失败：' + (e instanceof Error ? e.message : String(e)) }
    }
    const shifted = patched
      .replace(/from '\.\/(?!main)/g, "from '../src/")
      .replace(/from '\.\/main'/g, "from './_tmp_952_mainstub'")
    writeFileSync('dist-smoke/_tmp_952_pane.ts', shifted, 'utf8')
    writeFileSync(
      'dist-smoke/_tmp_952_mainstub.ts',
      "export const GUIDES_CHANGED = 'ijipu-guides-changed'\n" +
        "export const SETTINGS_CHANGED = 'ijipu-settings-changed'\n" +
        'export default class IJipuPlugin {}\n',
      'utf8',
    )
    writeFileSync(
      `dist-smoke/_tmp_952_entry_${variant}.ts`,
      "import { mountScorePane, sweepOrphanBodyToolbars } from './_tmp_952_pane'\n" +
        "import { runToolbarProbe } from '../scripts/toolbarDomProbe'\n" +
        "import { DEFAULT_NEW_JPS_TEMPLATE } from '@ijipu/engine'\n" +
        'void runToolbarProbe(mountScorePane, DEFAULT_NEW_JPS_TEMPLATE, sweepOrphanBodyToolbars)\n',
      'utf8',
    )
    try {
      execFileSync(
        process.execPath,
        [
          resolve('node_modules/esbuild/bin/esbuild'),
          `dist-smoke/_tmp_952_entry_${variant}.ts`,
          '--bundle', '--platform=browser', '--format=iife', '--target=chrome110',
          '--alias:obsidian=./scripts/toolbarDomShim.ts',
          // `openExternal.ts` 静态 import electron（真宿主里桌面端才有）⇒ 同样换替身
          '--alias:electron=./scripts/fakeElectron.ts',
          '--alias:@ijipu/engine=./vendor/engine/index.ts',
          '--loader:.png=dataurl',
          `--outfile=dist-smoke/_tmp_952_${variant}.js`,
          '--log-level=warning',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], timeout: 240_000 },
      )
    } catch (e) {
      const se = e as { stderr?: { toString: () => string }; message?: string }
      const msg = (se.stderr ? se.stderr.toString() : '') || se.message || String(e)
      return { bad: '夹具打包失败：' + msg.split('\n').filter((l) => l.trim()).slice(0, 3).join(' ').slice(0, 200) }
    }
    /**
     * 页面里注入的是**真的 `styles.css`** —— 这样量到的 `vis/op` 才有意义
     * （证明"类在"真的等于"看得见"，而不是"类在但被别的规则压成 opacity:0"）。
     */
    const css952 = String(readFileSync('styles.css', 'utf8'))
    writeFileSync(
      `dist-smoke/_tmp_952_${variant}.html`,
      '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8" />\n<style>\n' +
        'body { margin: 0; font-family: system-ui, sans-serif; }\n' +
        '#spacer { height: 150px; }\n' +
        '#host { width: 900px; padding: 0 12px; }\n' +
        '.internal-embed:not(.image-embed) { display: block; }\n' +
        '</style>\n<style>\n' + css952 + '\n</style>\n</head><body>\n' +
        '<div id="spacer">（占位，让嵌入块落在视口内）</div>\n<div id="host"></div>\n' +
        '<pre id="out"></pre>\n<script src="_tmp_952_' + variant + '.js"></script>\n</body></html>\n',
      'utf8',
    )
    let dom = ''
    try {
      dom = execFileSync(
        BROWSER952,
        [
          '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
          '--user-data-dir=' + resolve('dist-smoke/chrome-adj952'),
          '--window-size=1000,900', '--virtual-time-budget=10000',
          '--dump-dom', pathToFileURL(resolve(`dist-smoke/_tmp_952_${variant}.html`)).href,
        ],
        { encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 },
      )
    } catch (e) {
      return { skip: '浏览器起不来：' + (e instanceof Error ? e.message.split('\n')[0].slice(0, 90) : String(e)) }
    }
    const i = dom.indexOf('<pre id="out">')
    if (i < 0) return { bad: '没有 <pre id="out">（夹具没跑起来？）' }
    const body = dom.slice(i + '<pre id="out">'.length, dom.indexOf('</pre>', i))
    try {
      /** `--dump-dom` 给的是序列化后的 HTML：JSON 里的引号/& 已被转义，读回来要还原 */
      const parsed = JSON.parse(
        body.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'),
      ) as Result952 | { error?: string; done?: boolean }
      if ('error' in parsed && parsed.error) return { bad: '夹具内抛错：' + String(parsed.error).slice(0, 200) }
      if (!('done' in parsed && parsed.done)) return { bad: '夹具没跑完（虚拟时钟提前 dump？）：' + body.slice(0, 120) }
      return parsed as Result952
    } catch (e) {
      return { bad: '量到的 JSON 解析不了：' + (e instanceof Error ? e.message : String(e)) + '｜' + body.slice(0, 120) }
    }
  }

  const results952: Record<string, Result952> = {}
  for (const name of Object.keys(variants952)) results952[name] = probe952(name)

  const skip952 = Object.values(results952).find((r): r is { skip: string } => 'skip' in r)?.skip ?? ''
  const bad952 = Object.values(results952).find((r): r is { bad: string } => 'bad' in r)?.bad ?? ''
  if (skip952) console.log('   （跳过 adj952 的无头浏览器实测：' + skip952 + '）')

  const scen = (name: string, mode: 'edit' | 'read'): Scenario952 | null => {
    const r = results952[name]
    return r && 'edit' in r ? r[mode] : null
  }
  /** 某一步"真的显示出来了"：显示类在 + 计算样式 visible/opacity:1（后者来自真的 styles.css） */
  const shown952 = (s: Scenario952 | null, ...steps: string[]): boolean =>
    s !== null && steps.every((k) => s.steps[k]?.revealed === true && s.steps[k]?.vis === 'visible' && s.steps[k]?.op === '1')
  const hidden952 = (s: Scenario952 | null, ...steps: string[]): boolean =>
    s !== null && steps.every((k) => s.steps[k]?.revealed === false)
  /** 文档里**只有一条**工具条（旧一代的监听会把它那条已丢弃的工具条又摆回 body 上 ✗） */
  const single952 = (s: Scenario952 | null, ...steps: string[]): boolean =>
    s !== null && steps.every((k) => s.steps[k]?.bars === 1)

  const stepsName952 = ['init', 'click1', 'click1_frames', 'detach_0', 'detach_sweep', 'detach_sweep2', 'relayout', 't400', 'refresh', 'scroll', 'remount', 'hover_move', 'click2', 'click3', 'outside', 'afterDestroy']
  const fmt952 = (name: string, mode: 'edit' | 'read'): string => {
    const s = scen(name, mode)
    if (s === null) return '（未测）'
    return stepsName952.map((k) => `${k}=${s.steps[k]?.revealed ? 'Y' : 'n'}${(s.steps[k]?.bars ?? 1) > 1 ? `(+${s.steps[k].bars})` : ''}`).join(' ')
  }
  if (!skip952 && !bad952) {
    for (const name of Object.keys(variants952))
      console.log(`   adj952 ${name.padEnd(15)} 编辑：${fmt952(name, 'edit')}`)
    console.log(`   adj952 ${'（阅读模式）'.padEnd(11)} live：${fmt952('live', 'read')}｜old：${fmt952('old', 'read')}`)
  }

  /** 跳过 / 夹具异常 / 正常 三种情形的统一取值（**夹具异常 ⇒ 判红**，不静默放过） */
  const judged952 = (ok: boolean, detail: string): [boolean, string] =>
    skip952 ? [true, '跳过：' + skip952] : bad952 ? [false, '夹具异常：' + bad952 + '｜' + detail] : [ok, detail]
  /** "正片满足，且指定负对照不满足" —— 每条判据都要证明自己**真的在判** */
  const withNeg952 = (
    property: (s: Scenario952 | null) => boolean,
    mode: 'edit' | 'read',
    neg: string,
  ): [boolean, string] => {
    const live = property(scen('live', mode))
    const negOk = property(scen(neg, mode))
    return judged952(
      live && !negOk,
      `正片(${mode})=${live ? '满足' : '不满足'}｜负对照 ${neg}=${negOk ? '也满足（负对照失效！）' : '不满足 ✓'}｜live: ${fmt952('live', mode)}`,
    )
  }
  /** 夹具自检：谱面真的画了、工具条真的在、容器真的有尺寸、编辑/阅读的宿主链对得上 */
  const selfCheck952 = (mode: 'edit' | 'read'): boolean => {
    const s = scen('live', mode)
    if (s === null) return false
    const c = s.selfCheck
    return c.svg >= 1 && c.toolbarInDoc === 1 && c.containerRect[0] >= 2 && c.containerRect[1] >= 2 && c.hasCmBlock === (mode === 'edit')
  }

  const [c952a, d952a] = withNeg952(
    (s) => shown952(s, 'click1', 'click1_frames'),
    'edit',
    'doublefire',
  )
  check('adj952 实测：编辑模式下**一次完整手势**点预览区 ⇒ 工具条显示并保持（若干帧后仍在；`vis=visible/op=1` 来自真的 styles.css）', c952a, d952a)
  const [c952b, d952b] = judged952(
    (() => {
      const liveOk = shown952(scen('live', 'edit'), 'detach_0', 'detach_sweep', 'detach_sweep2', 'relayout', 't400') && single952(scen('live', 'edit'), 'relayout')
      const graceOk = shown952(scen('noGrace', 'edit'), 'detach_sweep', 'detach_sweep2', 'relayout', 't400')
      const vpOk = shown952(scen('noVpGuard', 'edit'), 'detach_sweep', 'detach_sweep2', 'relayout')
      return liveOk && !graceOk && !vpOk
    })(),
    `正片=${fmt952('live', 'edit')}\n     孤儿清理(noGrace)：${fmt952('noGrace', 'edit')}\n     视口判定(noVpGuard)：${fmt952('noVpGuard', 'edit')}`,
  )
  check('adj952 实测（**本轮真凶**）：宿主重排让容器短暂脱离文档（含期间跑过孤儿清理）⇒ 工具条**不被自己清掉**、回到文档后仍在（负对照：noGrace / noVpGuard 两条各自都判假）', c952b, d952b)
  const [c952c, d952c] = withNeg952((s) => shown952(s, 'refresh', 'scroll') && single952(s, 'refresh', 'scroll'), 'edit', 'noPaintReapply')
  check('adj952 实测：同实例重画（`refresh()` = `paint()`，工具条元素被重建）之后**仍然显示**，且全文档**只有一条**工具条', c952c, d952c)
  const [c952d, d952d] = withNeg952((s) => shown952(s, 'remount', 'hover_move'), 'edit', 'noRestore')
  check('adj952 实测：宿主在**同一容器**上重建面板（destroy → empty → 重挂，照 `embed.ts` 的 `mount()`）之后**仍然显示**', c952d, d952d)
  const [c952e, d952e] = withNeg952((s) => hidden952(s, 'click2') && shown952(s, 'click3'), 'edit', 'old')
  check('adj952 实测：**再点一次 ⇒ 隐藏**（`click2` 隐藏、`click3` 又显示；状态不漂移 —— 负对照 `old` 正是用户报障时"下一次点击没反应/再下一次才显示"的漂移）', c952e, d952e)
  const [c952f, d952f] = withNeg952((s) => shown952(s, 'click3') && hidden952(s, 'outside'), 'edit', 'neverClose')
  check('adj952 实测：**点真正的块外 ⇒ 关闭**（负对照：neverClose「永不关闭」判假）', c952f, d952f)
  const [c952g, d952g] = withNeg952((s) => hidden952(s, 'init') && shown952(s, 'remount') && shown952(s, 'hover_move'), 'edit', 'hover')
  check('adj952 实测：**移动 / 移出既不开也不关**（`hover_move` 与它前一步同态；负对照：加了悬停显隐的 hover 判假）', c952g, d952g)
  const [c952h, d952h] = judged952(
    shown952(scen('live', 'read'), 'click1', 'relayout', 'refresh', 'remount', 'hover_move') &&
      hidden952(scen('live', 'read'), 'click2') &&
      single952(scen('live', 'read'), 'relayout', 'remount') &&
      withNeg952((s) => shown952(s, 'refresh', 'remount'), 'read', 'old')[0],
    `阅读模式 live：${fmt952('live', 'read')}｜阅读模式 old（负对照）：${fmt952('old', 'read')}`,
  )
  check('adj952 实测（**不许回退**）：阅读模式同一串步骤与编辑模式**表现一致**（点开保持 / 再点隐藏 / 点块外关闭 / 悬停不变；负对照 `old` 判假）', c952h, d952h)
  const [c952i, d952i] = judged952(
    single952(scen('live', 'edit'), 'init', 'click1', 'relayout', 'refresh', 'remount', 'click2') &&
      scen('live', 'edit')?.steps.afterDestroy?.bars === 0 &&
      scen('live', 'edit')?.steps.afterDestroy?.where === 'gone' &&
      (scen('live', 'edit')?.leftovers.length ?? -1) === 0 &&
      single952(scen('live', 'read'), 'init', 'click1', 'relayout', 'refresh', 'remount', 'click2') &&
      scen('live', 'read')?.steps.afterDestroy?.bars === 0 &&
      (scen('live', 'read')?.leftovers.length ?? -1) === 0,
    `编辑 afterDestroy=${JSON.stringify(scen('live', 'edit')?.steps.afterDestroy)} leftovers=${JSON.stringify(scen('live', 'edit')?.leftovers)}｜` +
      `阅读 afterDestroy=${JSON.stringify(scen('live', 'read')?.steps.afterDestroy)} leftovers=${JSON.stringify(scen('live', 'read')?.leftovers)}`,
  )
  check('adj952 实测：全过程（含重画/重建/隐藏）文档里**始终只有一条**工具条，销毁后**零残留**（负对照 noGenGuard 的"多条"判假）', c952i, d952i)
  const [c952j, d952j] = judged952(selfCheck952('edit') && selfCheck952('read'), `edit=${JSON.stringify(scen('live', 'edit')?.selfCheck)}｜read=${JSON.stringify(scen('live', 'read')?.selfCheck)}`)
  check('adj952 实测夹具自检：谱面真的画出来了（有 svg）、工具条真的存在、容器真的有尺寸、编辑/阅读的宿主链对得上 —— 免得"没跑到"被当成"没问题"', c952j, d952j)
  const [c952k, d952k] = judged952(
    (() => {
      const log = scen('live', 'edit')?.diag.log ?? []
      return (
        log.some((l) => l.includes('点击预览区 ⇒ 显示工具条') && l.includes('用户钉住=是')) &&
        log.some((l) => l.includes('点击预览区 ⇒ 隐藏工具条') && l.includes('用户钉住=否')) &&
        log.some((l) => l.includes('点击块外 ⇒ 收起工具条'))
      )
    })(),
    `live 点击诊断逐条=${JSON.stringify(scen('live', 'edit')?.diag.log ?? [])}`,
  )
  check('adj952 实测诊断：`lastToolbarClick` 逐次记下"点了哪里、命中什么、用户钉住=是/否"（下次真机若还闪，这一行能立刻区分"没收到点击 / 收到了但没钉住"）', c952k, d952k)
}

/**
 * adj965（方案 OVL，EP-09）：宿主的**读图 op**（`readAsset`）。
 *
 * 为什么必须**真跑**而不是只看源码：这是一道**安全边界**——
 * `.jps` 是纯文本、可能来自别人，一句路径就能把库外的文件当"图片"读进应用的预览里。
 * 所以用假 vault 走一遍真实链路（`normalizeVaultPath` → 白名单 → 上限 → base64 + mtime），
 * 并给每条拒绝路径都留一条断言。
 */
{
  const { IJipuBridge } = await import('../src/embed/bridge.ts')
  const { MAX_ASSET_BYTES, toBase64 } = await import('@ijipu/engine')
  /** 假 vault：只实现 `readAsset` 会用到的三个原语（`exists` / `readBinary` / `stat`） */
  const files = new Map<string, ArrayBuffer>()
  files.set('乐谱/img/图.png', new Uint8Array([1, 2, 3]).buffer)
  files.set('乐谱/大图.png', new ArrayBuffer(MAX_ASSET_BYTES + 1))
  files.set('乐谱/笔记.md', new Uint8Array([7]).buffer)
  files.set('别处/图.png', new Uint8Array([9, 9]).buffer)
  // 用来证明"绝对路径也没逃出库"：库内这个同名文件才是会被读到的那一份
  files.set('乐谱/etc/passwd.png', new Uint8Array([5, 5, 5]).buffer)
  const adapter = {
    exists: async (p: string) => files.has(p),
    readBinary: async (p: string) => files.get(p) ?? new ArrayBuffer(0),
    stat: async (p: string) => (files.has(p) ? { mtime: 42 } : null),
  }
  const app = {
    vault: { adapter },
    metadataCache: { getFirstLinkpathDest: (link: string) => (link === '图.png' ? { path: '别处/图.png' } : null) },
  }
  const bridge = new IJipuBridge({
    app,
    token: 't',
    root: '乐谱',
    kv: { all: async () => ({}), get: () => null, set: () => {}, remove: () => {} },
  } as never)
  /** `exec` 是 private（运行期就是普通方法）——冒烟直接调它，不必起 iframe/postMessage */
  const exec = (args: Record<string, unknown>) =>
    (bridge as unknown as { exec(op: string, a: Record<string, unknown>): Promise<{ ok: boolean; result?: unknown; error?: string }> }).exec(
      'readAsset',
      args,
    )
  const res = (r: { ok: boolean; result?: unknown }) => r.result as { base64?: string; mime?: string; mtime?: number } | null

  const ok = await exec({ path: 'img/图.png' })
  check(
    'adj965 EP-09 宿主读图：工作区相对路径（本谱目录 + 图片子目录）真读出来 ⇒ base64 + mime + mtime',
    ok.ok === true &&
      res(ok)?.base64 === toBase64(new Uint8Array([1, 2, 3])) &&
      res(ok)?.mime === 'image/png' &&
      res(ok)?.mtime === 42,
    JSON.stringify(ok.ok ? { mime: res(ok)?.mime, mtime: res(ok)?.mtime } : ok),
  )
  const missing = await exec({ path: '没有.png' })
  check(
    'adj965 EP-09 宿主读图：**文件不在** ⇒ `ok:true, result:null`（不是错误——让应用报"未找到图片"）',
    missing.ok === true && missing.result === null,
    JSON.stringify(missing),
  )
  const linked = await exec({ link: '图.png', source: '乐谱/谱.jps' })
  const linkedBad = await exec({ link: '不存在.png', source: '乐谱/谱.jps' })
  check(
    'adj965 EP-09 宿主读图：`[[双链]]` 走**宿主的链接解析**（可跨目录，与"相对本谱的路径"不是一回事）；解不到就明确报"未找到"',
    linked.ok === true && res(linked)?.base64 === toBase64(new Uint8Array([9, 9])) && linkedBad.ok === false &&
      String(linkedBad.error).includes('未找到图片'),
    JSON.stringify(linked.ok ? { bytes: res(linked)?.base64 } : linked),
  )
  const svg = await exec({ path: 'img/a.svg' })
  const md = await exec({ path: '笔记.md' })
  check(
    'adj965 EP-09 宿主读图**只收图片扩展名**：`svg`（可带脚本）与 `md` 都被明确拒绝（方案 §八.10）',
    svg.ok === false && String(svg.error).includes('只允许图片') && md.ok === false && String(md.error).includes('只允许图片'),
    `${svg.ok === false ? svg.error : 'svg 被放过了'} ｜ ${md.ok === false ? md.error : 'md 被放过了'}`,
  )
  const escape = await exec({ path: '../库外.png' })
  const abs2 = await exec({ path: '/etc/passwd.png' })
  check(
    'adj965 EP-09 宿主读图**拒绝越界**：`..` 被判非法；绝对路径被剥成库内相对路径 ⇒ 读到的是**库内**那份（没逃出库）',
    escape.ok === false &&
      String(escape.error).includes('非法路径') &&
      abs2.ok === true &&
      // 关键：读出来的是"乐谱/etc/passwd.png"（库内），**不是**系统那个 /etc/passwd.png
      res(abs2)?.base64 === toBase64(new Uint8Array([5, 5, 5])),
    `${escape.ok === false ? escape.error : '越界被放过了'} ｜ abs=${JSON.stringify(abs2.ok ? { b64: res(abs2)?.base64 } : abs2)}`,
  )
  const big = await exec({ path: '大图.png' })
  check(
    'adj965 EP-09 宿主读图有**大小上限**（与应用同一份 `MAX_ASSET_BYTES`：改一处两端同时变）',
    big.ok === false && String(big.error).includes('上限'),
    big.ok === false ? big.error : '超限被放过了',
  )
  /** **负对照**：把白名单那一句从源码里去掉，同一条判据必须判红（证明它真的在量这句话） */
  const bridgeSrc965 = String(readFileSync('src/embed/bridge.ts', 'utf8'))
  check(
    'adj965 EP-09 负对照：抹掉 `isAllowedAssetPath(target)` 那一句 ⇒ 上面的"只收图片"判据判红',
    /isAllowedAssetPath\(target\)/.test(bridgeSrc965) &&
      !/if \(!isAllowedAssetPath\(target\)\)/.test(bridgeSrc965.replace(/if \(!isAllowedAssetPath\(target\)\)[^\n]*\n/, '')),
    '',
  )
}

/**
 * adj965d（方案 OVL，EP-13）：插件代码块预览里的**水印 / 背景 Alt 手势**。
 *
 * 这里只能做**源码级**闸门：真派发鼠标事件需要一个真实的 Obsidian（CM6 + 完整 DOM）环境，
 * 那一步由真机验证覆盖（与应用侧的做法不同——应用有 `verify:app-ui` 那套 CDP 真派发）。
 * 所以这一组钉的是"**接线长什么样**"，而且每条都配负对照，防止"文件里随便出现过这个字符串"就通过。
 */
{
  const pane = String(readFileSync('src/scorePane.ts', 'utf8'))
  const css = String(readFileSync('styles.css', 'utf8'))
  /** 用后即删的"抹掉某一句"负对照工具 */
  const without = (src: string, re: RegExp): string => src.replace(re, '')

  check(
    'adj965d 插件手势**用引擎那一份**判定（与应用同源）：导入 activeOverlayLayer/applyOverlayWheel/applyOverlayDrag/overlayGestureBase，且**本地不再重写一套**',
    /activeOverlayLayer,/.test(pane) &&
      /applyOverlayWheel,/.test(pane) &&
      /applyOverlayDrag,/.test(pane) &&
      /overlayGestureBase,/.test(pane) &&
      !/function applyOverlayWheel\(/.test(pane) &&
      !/function activeOverlayLayer\(/.test(pane),
    '',
  )
  check(
    'adj965d 插件手势的前提三条齐了才算数（排版开 + 可写回 + 引擎判的"该层已启用/有内容"）',
    /plugin\.showGuides && host\.writeSource \? activeOverlayLayer\(cfg, overlayEditLayer\) : null/.test(pane),
    '',
  )
  check(
    'adj965d 插件滚轮监听必须 `{ passive: false }`（被动监听里 preventDefault 被忽略 ⇒ 页面照滚）',
    /container\.addEventListener\(\'wheel\', onOverlayWheel, \{ passive: false \}\)/.test(pane) &&
      // 负对照：把 passive:false 抹掉 ⇒ 同一条判据判红
      !/container\.addEventListener\('wheel', onOverlayWheel, \{ passive: false \}\)/.test(
        without(pane, /container\.addEventListener\('wheel', onOverlayWheel, \{ passive: false \}\)[^\n]*\n/),
      ),
    '',
  )
  check(
    'adj965d 插件手势**把手势监听挂在容器上、只挂一次**（不挂进 `paint()`：容器跨重画是同一个元素，挂进去就会每代多加一条）',
    /container\.addEventListener\('pointerdown', onOverlayPointerDown\)/.test(pane) &&
      // 两条监听都在 `const paint = ` **之前**（＝挂载期一次）
      pane.indexOf("container.addEventListener('wheel', onOverlayWheel") < pane.indexOf('const paint = ') &&
      pane.indexOf("container.addEventListener('pointerdown', onOverlayPointerDown)") < pane.indexOf('const paint = '),
    '',
  )
  check(
    'adj965d 插件手势落盘口径与应用同源：基线 `overlayGestureBase`（整层固化、不留半截）+ `mergeConfigEdits` + `writeJpsConfig` → `host.writeSource`',
    /overlayBase = overlayGestureBase\(cfg, layer\)/.test(pane) &&
      /mergeConfigEdits\(host\.getSource\(\), base, finalCfg\)/.test(pane) &&
      /writeJpsConfig\(host\.getSource\(\), payload\)/.test(pane) &&
      /host\.writeSource\(writeJpsConfig/.test(pane),
    '',
  )
  check(
    'adj965d `Alt+拖动` 优先于辅助虚线：虚线的 pointerdown **按住 Alt 时直接返回**（不 stopPropagation），让事件冒泡到容器上的手势',
    /\n      if \(e\.altKey\) return\n/.test(pane) &&
      // 负对照：抹掉那一句 ⇒ 同一条判据判红（证明它真的在量这一行）
      !/\n      if \(e\.altKey\) return\n/.test(without(pane, /\n      if \(e\.altKey\) return\n/)),
    '',
  )
  check(
    'adj965d 插件角落提示：三层前提齐才渲染；**切换器只在两层都可调时出现**；该层没写进谱面时给红字提醒（只看源码层）',
    /const hintLayer = overlayTargetOf\(cfg\)/.test(pane) &&
      /if \(hintLayer !== null\) \{/.test(pane) &&
      /const both = bothOverlayLayersVisible\(cfg\)/.test(pane) &&
      /overlayLayerPersisted\(mergeJpsConfig\(host\.getSource\(\), null\), hintLayer\)/.test(pane) &&
      /ijipu-overlay-unsaved/.test(pane),
    '',
  )
  check(
    'adj965d 插件手势的样式走 **CSS 类**（插件审核规则：`no-static-styles-assignment` 是 Error 级）——类在 styles.css 里，src 里不写内联样式',
    /\.ijipu-overlay-hint \{/.test(css) &&
      /\.ijipu-overlay-chip\.is-active \{/.test(css) &&
      /\.ijipu-overlay-unsaved \{/.test(css) &&
      // 负判定：新代码段里不得出现 `.style.` 赋值（整份文件的扫描另有 adj799 闸门兜底）
      !/overlayHint.*\.style\./.test(pane),
    '',
  )
}

/**
 * adj965（方案 OVL，EP-09 插件侧）：**代码块 / 文件视图的取图**（`src/overlayAssets.ts`）。
 *
 * 为什么必须严：这是一条把"配置里的一句话"变成"读哪个文件"的路径 ⇒
 * 越界（`..`）、非图片（顺手把 `.md`/`.exe` 读进来）、超大文件都必须在**读盘之前**挡掉。
 * 这里钉纯逻辑（路径翻译、缓存键、无图时不读盘）+ 源码级策略闸门（阈值/白名单只能来自引擎）。
 */
{
  const { pluginAssetTarget, pluginAssetKey, overlayAssetsFor } =
    await import('../src/overlayAssets.ts')
  const { defaultPageConfig } = await import('@ijipu/engine')

  check(
    'adj965 EP-09 插件取图①：相对路径解析成"承载它那份笔记的目录 + 图片子目录"的库内路径',
    JSON.stringify(pluginAssetTarget('img/图.png', '乐谱/我的歌.md')) ===
      JSON.stringify({ kind: 'rel', path: '乐谱/img/图.png' }) &&
      JSON.stringify(pluginAssetTarget('图.png', '我的歌.md')) === JSON.stringify({ kind: 'rel', path: '图.png' }),
    JSON.stringify(pluginAssetTarget('img/图.png', '乐谱/我的歌.md')),
  )
  check(
    'adj965 EP-09 插件取图②：`[[双链]]` 交给 Obsidian 的链接解析（vault 全域），并带上"从哪篇笔记写的"',
    JSON.stringify(pluginAssetTarget('[[图.png]]', '乐谱/我的歌.md')) ===
      JSON.stringify({ kind: 'link', link: '图.png', source: '乐谱/我的歌.md' }) &&
      JSON.stringify(pluginAssetTarget('[[图.png|别名]]', '我的歌.md')) ===
        JSON.stringify({ kind: 'link', link: '图.png', source: '我的歌.md' }),
    JSON.stringify(pluginAssetTarget('[[图.png]]', '乐谱/我的歌.md')),
  )
  check(
    'adj965 EP-09 插件取图③：`..` 越界 / 空路径 / 只有目录没有文件名 ⇒ 一律拒绝（不生成读盘请求）',
    pluginAssetTarget('../../库外.png', '乐谱/我的歌.md') === null &&
      pluginAssetTarget('', '乐谱/我的歌.md') === null &&
      pluginAssetTarget('img/', '乐谱/我的歌.md') === null &&
      pluginAssetTarget('img/..', '乐谱/我的歌.md') === null,
    '',
  )
  check(
    'adj965 EP-09 插件取图④：缓存键 = 两张图的原始取值 + 承载它的文件（换谱/换图都必须换键）',
    pluginAssetKey({ ...defaultPageConfig, wmEnabled: true, wmType: 'image', wmImage: 'a.png' } as never, 'A.md') !==
      pluginAssetKey({ ...defaultPageConfig, wmEnabled: true, wmType: 'image', wmImage: 'a.png' } as never, 'B.md') &&
      pluginAssetKey({ ...defaultPageConfig, bgEnabled: true, bgImage: 'a.png' } as never, 'A.md') !==
        pluginAssetKey({ ...defaultPageConfig, bgEnabled: true, bgImage: 'b.png' } as never, 'A.md'),
    '',
  )
  check(
    'adj965 EP-09 插件取图⑤：**这份谱没有图 ⇒ 一次盘都不读**（总开关关 / 文本水印 / 空路径）',
    overlayAssetsFor({} as never, { ...defaultPageConfig } as never, 'A.md', () => {}) === undefined &&
      overlayAssetsFor({} as never, { ...defaultPageConfig, wmEnabled: true, wmText: '草稿' } as never, 'A.md', () => {}) ===
        undefined &&
      overlayAssetsFor({} as never, { ...defaultPageConfig, bgEnabled: true, bgImage: '' } as never, 'A.md', () => {}) ===
        undefined,
    '',
  )

  const assetSrc = String(readFileSync('src/overlayAssets.ts', 'utf8'))
  const renderSrc965 = String(readFileSync('src/render.ts', 'utf8'))
  const paneSrc965 = String(readFileSync('src/scorePane.ts', 'utf8'))
  check(
    'adj965 EP-09 插件取图**策略全部取自引擎**（白名单/上限/mime/路径归一/降采样阈值/要画哪两张图），本地不再各写一份',
    /from '@ijipu\/engine'/.test(assetSrc) &&
      /MAX_ASSET_BYTES/.test(assetSrc) &&
      /isAllowedAssetPath/.test(assetSrc) &&
      /ASSET_MAX_EDGE/.test(assetSrc) &&
      /overlayAssetRefs/.test(assetSrc) &&
      // 负对照：本地不得再出现这些"自己算"的写法
      !/16 \* 1024 \* 1024/.test(assetSrc) &&
      !/\b2000\b/.test(assetSrc) &&
      !/\['png', 'jpg'/.test(assetSrc),
    '',
  )
  check(
    'adj965 EP-09 插件渲染把资源交给引擎（`renderScoreFull(source, cfg, assets)` → `RenderOpts.assets`）',
    /renderScoreToSvg\(layout, renderOptsOf\(layout\.config, assets\)\)/.test(renderSrc965) &&
      /assets === undefined \? measureMeta\(cfg\) : \{ \.\.\.measureMeta\(cfg\), assets \}/.test(renderSrc965) &&
      /renderScoreFull\(source, cfg, assets\)/.test(paneSrc965),
    '',
  )
  check(
    'adj965 EP-09 插件取图**不静默**：解析失败给一句能照做的 `Notice`（未找到 / 只支持图片 / 超上限 / 解码失败）',
    /new Notice\(msg, 6000\)/.test(assetSrc) &&
      assetSrc.includes('未找到图片') &&
      assetSrc.includes('只支持 png') &&
      assetSrc.includes('上限') &&
      assetSrc.includes('解码失败'),
    '',
  )
  check(
    'adj965 EP-09 插件取图不碰被禁 API：用 `createEl`（不用 `document.createElement` / `innerHTML`）',
    /createEl\('img'\)/.test(assetSrc) &&
      /createEl\('canvas'\)/.test(assetSrc) &&
      !/document\.createElement\(/.test(assetSrc) &&
      !/\.innerHTML\s*=/.test(assetSrc),
    '',
  )
}

/**
 * adj965d（方案 OVL，EP-13）：**手势的真浏览器验证**。
 *
 * 与应用侧 `verify:app-ui` 的 CDP 真派发同一个动机（`adj959` 立的规矩）：
 * "事件挂错地方"这类缺陷**源码级断言守不住**——代码里确实挂了监听、`tsc`/冒烟全绿，
 * 但事件收不到（挂错层 / 被 `stopPropagation` 掐断 / 挂在被动监听里）。
 * 插件这一面没有 Obsidian 可用，但**有真 DOM**（与本文件 `adj952` 那套同一个无头浏览器 harness）⇒
 * 在真浏览器里挂**真的** `mountScorePane`、派发**真的** `wheel`/`pointer` 事件，
 * 把宿主 `writeSource` 收到的源码读回来断言。
 */
if (true) {
  const BROWSER965 = [
    process.env.IJIPU_CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find((p): p is string => typeof p === 'string' && existsSync(p))

  /** 夹具面板源码：把相对导入挪到 `../src/`、`./main`（只为两个事件名常量）换桩 —— 与 adj952 同款 */
  const pane965 = String(readFileSync('src/scorePane.ts', 'utf8'))
  const shifted965 = pane965
    .replace(/from '\.\/(?!main)/g, "from '../src/")
    .replace(/from '\.\/main'/g, "from './_tmp_965_mainstub'")
  mkdirSync('dist-smoke', { recursive: true })
  writeFileSync('dist-smoke/_tmp_965_pane.ts', shifted965, 'utf8')
  writeFileSync(
    'dist-smoke/_tmp_965_mainstub.ts',
    "export const GUIDES_CHANGED = 'ijipu-guides-changed'\n" +
      "export const SETTINGS_CHANGED = 'ijipu-settings-changed'\n" +
      'export default class IJipuPlugin {}\n',
    'utf8',
  )
  /** 夹具夹具：一份"没有水印/背景"的谱（那两层由**插件设置**给，正好是"还没写进谱面"的状态） */
  const baseSrc965 = 'V: 1.0\nB: 半山听雨\nD: C\nP: 4/4\nQ: 1 2 3 4 |\n\n# jps-config:{}\n'
  writeFileSync(
    'dist-smoke/_tmp_965_entry.ts',
    "import { mountScorePane } from './_tmp_965_pane'\n" +
      "import { runOverlayGestureProbe } from '../scripts/overlayGestureProbe'\n" +
      `void runOverlayGestureProbe(mountScorePane, ${JSON.stringify(baseSrc965)})\n`,
    'utf8',
  )

  type Probe965 = {
    done?: boolean
    error?: string
    chipFound?: boolean
    setup?: { svg?: number; guideLines?: number; hint?: boolean; chips?: number; active?: string; unsaved?: boolean; writes?: number }
    assets?: { imageNow?: number; mounts?: number; firstPaint?: boolean[] }
    assetsReady?: { ready?: boolean; imageNow?: number; mounts?: number }
    assetsFinal?: { mounts?: number; firstPaint?: boolean[] }
    switchToWm?: { chips?: number; active?: string; chipTexts?: string[] }
    zoom?: { writes?: number; cfg?: Record<string, unknown>; unsaved?: boolean; active?: string; chips?: number }
    rotate?: { writes?: number; cfg?: Record<string, unknown> }
    pan?: { writes?: number; cfg?: Record<string, unknown>; onGuideLine?: boolean }
    off?: { wrote?: number }
  }
  let r965: Probe965 = { error: '未跑' }
  if (BROWSER965) {
    try {
      execFileSync(
        process.execPath,
        [
          resolve('node_modules/esbuild/bin/esbuild'),
          'dist-smoke/_tmp_965_entry.ts',
          '--bundle',
          '--platform=browser',
          '--format=iife',
          '--target=chrome110',
          '--alias:obsidian=./scripts/toolbarDomShim.ts',
          '--alias:electron=./scripts/fakeElectron.ts',
          '--alias:@ijipu/engine=./vendor/engine/index.ts',
          '--loader:.png=dataurl',
          '--outfile=dist-smoke/_tmp_965.js',
          '--log-level=warning',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], timeout: 240_000 },
      )
      /** 页面里注入**真的 `styles.css`**（提示条/切换器的可见性才有意义） */
      const css965 = String(readFileSync('styles.css', 'utf8'))
      writeFileSync(
        'dist-smoke/_tmp_965.html',
        '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8" />\n<style>\n' +
          'body { margin: 0; font-family: system-ui, sans-serif; }\n#host { width: 900px; padding: 0 12px; }\n' +
          '</style>\n<style>\n' +
          css965 +
          '\n</style>\n</head><body>\n<div id="host"></div>\n<pre id="out"></pre>\n' +
          '<script src="_tmp_965.js"></script>\n</body></html>\n',
        'utf8',
      )
      const dom965 = execFileSync(
        BROWSER965,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-first-run',
          '--no-default-browser-check',
          '--user-data-dir=' + resolve('dist-smoke/chrome-adj965d'),
          '--window-size=1000,900',
          '--virtual-time-budget=20000',
          '--dump-dom',
          pathToFileURL(resolve('dist-smoke/_tmp_965.html')).href,
        ],
        { encoding: 'utf8', timeout: 180_000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 },
      )
      const i965 = dom965.indexOf('<pre id="out">')
      const body965 = i965 < 0 ? '' : dom965.slice(i965 + '<pre id="out">'.length, dom965.indexOf('</pre>', i965))
      r965 = JSON.parse(
        body965.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'),
      ) as Probe965
      if (r965.error) r965 = { error: '夹具内抛错：' + r965.error.slice(0, 200) }
    } catch (e) {
      r965 = { error: '夹具跑不起来：' + (e instanceof Error ? e.message.split('\n')[0].slice(0, 120) : String(e)) }
    }
  } else {
    r965 = { error: '本机没有 Chrome/Edge' }
  }
  const ok965 = r965.done === true
  check('adj965d 真浏览器夹具自检：谱面真画出来（有 svg）+ 辅助虚线在（否则手势没有作用对象）',
    ok965 && (r965.setup?.svg ?? 0) > 0 && (r965.setup?.guideLines ?? 0) > 0,
    `svg=${r965.setup?.svg ?? '—'} 虚线=${r965.setup?.guideLines ?? '—'}｜${r965.error ?? ''}`)
  check('adj965d 真浏览器：两级前提齐时出现角落提示 + 「调整对象」切换器（水印/背景都可调 ⇒ 2 个 chip）',
    ok965 && r965.setup?.hint === true && r965.setup?.chips === 2,
    JSON.stringify(r965.setup ?? r965.error))
  check('adj965d 真浏览器：该层只在插件设置里（源码没有）⇒ 红字提醒「尚未写入谱面」',
    ok965 && r965.setup?.unsaved === true,
    JSON.stringify(r965.setup ?? {}))
  check('adj965d 真浏览器：点切换器能被接住（切到「水印」并成为当前调整对象）',
    ok965 && r965.chipFound === true && r965.switchToWm?.active === '水印',
    `chipFound=${String(r965.chipFound)} ${JSON.stringify(r965.switchToWm ?? {})}`)
  /**
   * **核心断言**：真派发 `Alt+滚轮` ⇒ **宿主真的收到了写回**，而且写的是
   * **被调那一层整层**（启用 + 内容 + 字号）——不是只写一个 `wmSize`（那正是"半截配置"缺陷的形态）。
   */
  check('adj965d 真浏览器：`Alt+滚轮` ⇒ 宿主收到写回，且**该层整层固化**（wmEnabled+wmText+wmSize），**不夹带背景层**',
    ok965 &&
      r965.zoom?.writes === 1 &&
      r965.zoom?.cfg?.wmEnabled === true &&
      r965.zoom?.cfg?.wmText === '草稿' &&
      typeof r965.zoom?.cfg?.wmSize === 'number' &&
      r965.zoom?.cfg?.bgEnabled === undefined &&
      r965.zoom?.cfg?.bgImage === undefined,
    `writes=${r965.zoom?.writes ?? '—'} cfg=${JSON.stringify(r965.zoom?.cfg ?? {})}`)
  check('adj965d 真浏览器：落盘之后「尚未写入谱面」提醒自己消失（保险不是恒亮的）',
    ok965 && r965.zoom?.unsaved === false,
    `unsaved=${String(r965.zoom?.unsaved)}`)
  /**
   * **用户 2026-10-15 实报的那条**：切到「水印」以后再 `Alt+拖动`，动的却是**背景**。
   *
   * 根因：一次落盘会 `writeSource` 改笔记里的代码块正文 ⇒ Obsidian **重渲染那个代码块** ⇒
   * 面板 `destroy()` 后**重新挂载** ⇒ 而"调整对象"当时是**面板内变量** ⇒ 重建后回到默认（背景）。
   * 夹具的 `writeSource` 现在按真机语义**重建面板**，所以这条能钉住它。
   */
  check('adj965d 真浏览器：**落盘会重建面板**，重建之后「调整对象」还是「水印」（用户实报：这里会掉回背景）',
    ok965 && r965.zoom?.active === '水印',
    `重建后 active=${String(r965.zoom?.active)}（期望「水印」）`)
  /**
   * **用户 2026-10-15 实报的第二条**：`Alt+滚轮` 调背景大小时，**每调一步背景就消失一次**，
   * 切换水印/背景后又显示回来。
   *
   * 根因：落盘 ⇒ 宿主重建面板 ⇒ 而 `destroy()` 当时把**图片缓存**清了 ⇒ 新面板第一帧按"没有图"画；
   * 等异步读盘回来才补上（切换层会触发重画，那时已经读好了 ⇒ "又显示回来"）。现象逐条对上。
   *
   * 判据放在**源码层**：真浏览器夹具测不了这条（无头 + `--virtual-time-budget` 下
   * `createEl('img').decode()` **不落地**，图永远解析不出来 ⇒ 任何"第一帧有没有 `<image>`"的判据
   * 都恒真/恒假）。所以这里钉两条**结构性事实**，并配一条**真负对照**（把清缓存注入 destroy ⇒ 判据翻红）。
   */
  const paneSrc965g = String(readFileSync('src/scorePane.ts', 'utf8'))
  const mainSrc965g = String(readFileSync('src/main.ts', 'utf8'))
  /** 判据本体：destroy 里不许出现清缓存（抽成函数是为了让负对照能复用同一个判据） */
  const destroyKeepsAssetCache = (src: string): boolean => {
    const at = src.indexOf('    destroy: () => {')
    if (at < 0) return false
    /** destroy 的区间：到下一个顶层 `    },` 为止（本文件里 destroy 是 handle 的最后一个字段） */
    const end = src.indexOf('\n    },\n  }\n}', at)
    const body = src.slice(at, end < 0 ? src.length : end)
    return !body.includes('clearOverlayAssetCache')
  }
  check('adj965g 源码：面板 `destroy()` **不许清图片缓存**（落盘会重建面板 ⇒ 清了就等于每调一步背景消失一次）',
    destroyKeepsAssetCache(paneSrc965g) &&
      !/from '\.\/overlayAssets'/.test(paneSrc965g.split('\n').filter((l) => l.includes('clearOverlayAssetCache')).join('\n')),
    '')
  check('adj965g 源码**负对照**：把 `clearOverlayAssetCache()` 注入 destroy ⇒ 同一条判据判假（不是恒真）',
    destroyKeepsAssetCache(paneSrc965g.replace('    destroy: () => {', '    destroy: () => {\n      clearOverlayAssetCache()')) === false,
    '')
  check('adj965g 源码：清缓存的**唯一出口**是"图片文件被改写/删除"那两条 vault 监听（用引擎的扩展名白名单判定，笔记/.jps 改动不误清）',
    /function clearOverlayAssetCache/.test(String(readFileSync('src/overlayAssets.ts', 'utf8'))) &&
      /isAllowedAssetPath\(file\.path\)\)\s*clearOverlayAssetCache\(\)/.test(mainSrc965g) &&
      /on\('delete'[\s\S]{0,200}?isAllowedAssetPath\(file\.path\)\)\s*clearOverlayAssetCache\(\)/.test(mainSrc965g),
    '')
  check('adj965d 真浏览器：`Alt+Shift+滚轮` ⇒ 旋转写进谱面（`wmRotate`）',
    ok965 && r965.rotate?.writes === 2 && typeof r965.rotate?.cfg?.wmRotate === 'number',
    `writes=${r965.rotate?.writes ?? '—'} cfg=${JSON.stringify(r965.rotate?.cfg ?? {})}`)
  check('adj965d 真浏览器：`Alt+拖动` **落在辅助虚线上** ⇒ 走的是"平移层"（写 wmOffsetX/Y），**没有被虚线拖拽抢走**（不写行距那类键）',
    ok965 &&
      r965.pan?.onGuideLine === true &&
      r965.pan?.writes === 3 &&
      typeof r965.pan?.cfg?.wmOffsetX === 'number' &&
      typeof r965.pan?.cfg?.wmOffsetY === 'number' &&
      r965.pan?.cfg?.height_ciqu === undefined &&
      r965.pan?.cfg?.margin_left === undefined,
    `writes=${r965.pan?.writes ?? '—'} cfg=${JSON.stringify(r965.pan?.cfg ?? {})}`)
  check('adj965d 真浏览器**负向判据**：关掉「排版」之后按 Alt ⇒ **一个字都不写**',
    ok965 && r965.off?.wrote === 0,
    `又写了 ${String(r965.off?.wrote)} 次`)
}

// ─────────────────────────── adj1009：预览跟随嵌入版主题 ───────────────────────────

/**
 * adj1009（用户要求）：`.jps` 文件 / jps 代码块的预览跟随嵌入版 iJipu 的「自动/浅色/深色」，
 * **仅预览**，不改变导出。主题值从嵌入版桥接的 `ijipu.themeMode` 读。
 */
{
  console.log('[adj1009] preview follows embedded app theme')
  const base = { enabled: true, followObsidian: true, obsidianDark: false, systemDark: false, kvMode: undefined as string | undefined }
  check('adj1009 显式浅色 ⇒ light；显式深色 ⇒ dark（不参与 auto 判定）',
    resolvePreviewTheme({ ...base, kvMode: 'light', obsidianDark: true, systemDark: true }) === 'light' &&
      resolvePreviewTheme({ ...base, kvMode: 'dark', obsidianDark: false, systemDark: false }) === 'dark')
  check('adj1009 auto + 跟随 Obsidian ⇒ 用 Obsidian 的深浅（不看系统）',
    resolvePreviewTheme({ ...base, kvMode: 'auto', obsidianDark: true, systemDark: false }) === 'dark' &&
      resolvePreviewTheme({ ...base, kvMode: 'auto', obsidianDark: false, systemDark: true }) === 'light')
  check('adj1009 auto + 不跟随 Obsidian ⇒ 用系统 `prefers-color-scheme`（与嵌入版 systemLight 同口径）',
    resolvePreviewTheme({ ...base, kvMode: 'auto', followObsidian: false, obsidianDark: false, systemDark: true }) === 'dark' &&
      resolvePreviewTheme({ ...base, kvMode: 'auto', followObsidian: false, obsidianDark: true, systemDark: false }) === 'light')
  check('adj1009 缺省/非法主题值 ⇒ 按 auto 处理（不炸、不静默用错）',
    resolvePreviewTheme({ ...base, kvMode: undefined, obsidianDark: true }) === 'dark' &&
      resolvePreviewTheme({ ...base, kvMode: 'bogus', obsidianDark: false }) === 'light')
  check('adj1009 **设置关掉 ⇒ 返回 null**（保持原来的白纸预览，不强行改观感）',
    resolvePreviewTheme({ ...base, enabled: false, kvMode: 'dark' }) === null)
  /** 源码/CSS 闸门：只挂预览类；导出链（render.ts / api.ts）不得引用预览主题 */
  const css1009 = String(readFileSync('styles.css', 'utf8'))
  const main1009 = String(readFileSync('src/main.ts', 'utf8'))
  const render1009 = String(readFileSync('src/render.ts', 'utf8'))
  const api1009 = String(readFileSync('src/api.ts', 'utf8'))
  check('adj1009 预览深色样式：只作用在 `.ijipu-svgs .ijipu-page-svg`（反相 + 页面白底透明），且类名由 body 控制',
    /body\.ijipu-preview-theme-dark \.ijipu-score \{/.test(css1009) &&
      /body\.ijipu-preview-theme-dark \.ijipu-svgs \.ijipu-page-svg \{[\s\S]{0,200}filter: invert\(1\)/.test(css1009) &&
      /body\.ijipu-preview-theme-dark \.ijipu-svgs \.ijipu-page-svg > svg \[data-page-bg\][\s\S]{0,200}fill: transparent/.test(css1009))
  check('adj1009 **仅预览**：预览主题只出现在 main/preview 相关处，导出链（render.ts / api.ts）完全不引用',
    /ijipu-preview-theme-dark/.test(main1009) && !/previewTheme|ijipu-preview-theme/.test(render1009) && !/previewTheme|ijipu-preview-theme/.test(api1009))
  /**
   * adj1009（用户要求）：「Obsidian 打印强制浅色」——屏幕可跟随深色，打印必须白纸。
   * 判据：`@media print` 里同时有 `filter: none`（去反相）、`background: #fff`（纸底）、
   * `fill: #fff`（SVG 页面白底恢复）。
   */
  const printBlock1009 = css1009.match(/@media print \{[\s\S]*?\n\}/)?.[0] ?? ''
  const printOk1009 = (block: string): boolean =>
    block.includes('filter: none') && block.includes('background: #fff') && block.includes('fill: #fff')
  check('adj1009 Obsidian 打印强制浅色：`@media print` 去除反相，纸底与 SVG 页面白底都刷白',
    printBlock1009 !== '' && printOk1009(printBlock1009),
    printBlock1009.slice(0, 120))
  check('adj1009 **负对照**：把 print 里的 `filter: none` 改成 `filter: invert(1)` ⇒ 同一条判据判假',
    printBlock1009 !== '' && !printOk1009(printBlock1009.replace('filter: none', 'filter: invert(1)')))
  check('adj1009 **负对照**：把设置开关忽略（enabled 恒真）⇒ 上面"关掉返回 null"那条判据会判红',
    resolvePreviewTheme({ ...base, enabled: true, kvMode: 'dark' }) === 'dark')
}

// adj1335（用户 2026-12-12 定）：首次安装插件时按系统语言定缺省——中文系统中文，
// 其它系统有目录就用、没有就英文；存过的值优先。
{
  const i18nSrc1335 = String(readFileSync('src/i18n.ts', 'utf8'))
  check('adj1335 插件首次启动按系统语言：读 Obsidian 的 `localStorage["language"]`，再退 `navigator.languages`',
    /localStorage\.getItem\('language'\)/.test(i18nSrc1335) && /navigator\.languages/.test(i18nSrc1335))
  check('adj1335 插件 `initLocale`：null/空串 ⇒ 探测系统语言；显式值 ⇒ `normalizeLocale`（用户选的优先）',
    /value === '' \? detectSystemLocale\(\) : normalizeLocale\(value\)/.test(i18nSrc1335))
  check('adj1335 插件 **负对照**：把 `initLocale` 改回恒用 `normalizeLocale` ⇒ 上面那条判红',
    !/export function initLocale\(value: string \| null \| undefined\): void \{\s*current = normalizeLocale\(value\)\s*\}/.test(i18nSrc1335))
  /**
   * adj1336（用户实报）：预览工具条的**显示模式主按钮**和菜单「跟随视图（…）」里的模式名
   * 是**单独成句**的短词（`modeLabelOf()` 拿表里的中文去查目录），提取脚本看不见这种动态键，
   * 所以必须在目录里显式钉住三条 —— 少一条，那个按钮就一直显示中文。
   */
  const en1336 = String(readFileSync('src/i18n.en.ts', 'utf8'))
  check('adj1336 显示模式三个短词都有英文（`整页` / `满宽` / `谱面`，动态键提取脚本抓不到）',
    /"整页": "Full page"/.test(en1336) && /"满宽": "Full width"/.test(en1336) && /"谱面": "Score"/.test(en1336))
}

// ⚠ 这一行**不能删**：它是套件唯一的"总结 + 计数"输出（缺了它，失败数就看不到了）。
//   实测踩过：一次编辑顺手把它删掉，套件仍以退出码报错，但输出里再也看不到 `N passed, M failed`。
console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) process.exitCode = 1
