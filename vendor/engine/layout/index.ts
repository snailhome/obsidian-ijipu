/**
 * engine/layout/index.ts — 排版引擎
 *
 * 排版原则（细节调整批次 adj1）：
 *  - 时值等宽：音符水平宽度与其拍数成正比（1// 与 1/ 与 1 宽 = 拍数 × 每拍宽）
 *  - 小节均分：一行内所有小节水平等宽（行宽 / 小节数）
 *  - 两端对齐：非最后一行铺满整行；整份谱的最后一行按自然宽左对齐
 *  - 小节内音符按时值（拍数）排布，perBeat = (小节宽 - 边距) / 小节拍数
 *
 * M7a：多声部块（Q1/Q2 纵向堆叠、块内小节等宽、声部括弧信息）。
 */
import { PAPER_SIZE } from '../types'
import { tokenDuration } from '../duration'
import { noteFontFamily } from '../fonts'
import type {
  BarlineMark,
  BarlineType,
  LayoutId,
  LyricChar,
  LyricLine,
  MusicGroup,
  MusicToken,
  NoteToken,
  PageConfig,
  ParseResult,
  PlacedLyric,
  PlacedToken,
  ScoreLayout,
  ScorePage,
  ScorePageMeta,
  VoiceBlock,
} from '../types'
import { DIGIT_HEIGHT_RATIO, TEXT_INK_RASTER_SAFETY, LAYER_GAP, SLUR_W, octaveTopY, octaveDotY, INK_GAP, INK_GAP_DEFAULT, setInkGap, noteScaleOf, VOLTA_BAR_GAP, VOLTA_RAISE, DYN_HALF_H, barlinePad, barlineTotalW, DOT_AFTER_DIGIT_GAP, DOT_R, DOT_R_DOT, SEGMENT_ROW_GAP_DEFAULT, SEGMENT_LAYER_YSCALE, SEGMENT_LAYER_CLEARANCE, SEGMENT_BRACE_ASPECT, SEGMENT_BRACE_MIN_W, NOTE_BASELINE_RATIO, digitBottomY, beamBottomY, lowDotY, TP_BRACKET_GAP, slurApexY, VOLTA_INK_GAP, digitInkW, barNumberGapNeed, lyricCommentFontSize, lyricCommentWidth, LYRIC_COMMENT_GAP, markReserveRatio, type AccidentalInkMetrics, BAR_NUMBER_BOTTOM_GAP, barNumberBoxH, barNumberBoxW, barDownMarkInk, barDownMarkSpan, hasBarDownMark } from './spacing'
// adj1323：按小节切分与“真实小节数”的唯一口径（解析期归一化 / 排版 / 播放共用）
import { splitBars, countMeasures, type BarSeg } from '../parser/bars'
// adj284：空间优先布局的度量（本体宽 / 时值拆分 / 非时值元素间距）
import { splitNoteDur, noteBodyW, augBodyW, dotBodyW, accidentalBodyW, accidentalGeometry, accidentalGlyphOf, markBodyW, digitSlotW, hxBodyW, graceAtTail, graceSlotLayout, nonDurGap, slideExtraW, braceInkRightOffset, BRACE_LINE_DX } from './spaceLayout'
import { hairpinEvents, resolveHairpins, type DynEvent, type NoteAnchors } from './hairpins'
import { noteInkRightX, noteTailInkRightX, noteHasInkTail } from './ink'
import { fontDigitBody, inkDigitLead, rhythmOverhangOf, makeInkMetrics, setInkMetrics, getInkMetrics, type TextInkMeasure, type TextInkRatio } from './fontInk'
export type { InkMetrics, TextInkMeasure, TextInkRatio } from './fontInk'
// adj1361：行宽统一预算（真实墨迹宽 + 最小间隙；断行/放置/末行对齐共用）
import { inkGap, inkItemMin, planInkRow } from './budget'
// adj303：乐器名标注需要用 parseInstrumentRef / 库名（@乐器名 / @@ 后下一个音符）
// adj908：`voiceDefaultInstrumentRef` = "某声部没写 `Y:` 时用哪个音色"的**唯一**口径
// （播放端 `buildPlaySequence` 与这里的 `showInstrument` 标注共用，避免两边各算一套）
import { parseInstrumentRef, INSTRUMENT_LIB_NAMES, voiceDefaultInstrumentRef } from '../playback/instruments'
// adj427：临时段（{bz … } / {dsb … }）叠加层的拍位包络与主旋律跨度（纯函数）
import {
  computeSegments,
  mainSpans,
  mainSpansInRange, // adj675：替谱段"替换掉哪几个主旋律音"用它算（拍跨度 → 槽位区间）
  isDurational,
  segmentNoteIndexBase,
  segmentBarIndexBase,
  tpNoteIndexBase, // adj629d：替谱段用源码可推导的 id 命名空间
  SEG_TP_NOTE_ID_BASE,
  SEG_ID_OPEN_STRIDE, // adj675：按 id 区间收集"某一个 {tp} 段内"的音（见 tpNoteIndexBase）
  SEG_BAR_ID_BASE,
  type DurationalToken, // adj629b：段内音符（连音线配对/墨迹宽用）
  type SegmentInfo, // adj629e：替谱层几何
  segmentRowExtra, // adj668：段层给"所在视觉行"的纵向余量
  segmentMinGap, // adj670：段层两层"放得下"所需的最小间距
} from './segments'

// ============================================================
// 音高映射：简谱音级 → 音名（如 C4 / F#5）
// ============================================================

const KEY_SEMITONE: Record<string, number> = {
  C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11,
}
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

/** 解析调式字符串（如 "C"、"#F"、"F#"、"$B"、"B$"、"bE"、"Eb"；adj174/175 升降号
 *  可在字母前或后，降号支持 $ 与 b 两种写法）→ 根音半音偏移（C=0） */
export function parseKey(key: string | undefined): number {
  if (!key) return 0
  const m = /^([#$b]?)([A-G])([#$b]?)$/.exec(key.trim())
  if (!m) return 0
  const semis = KEY_SEMITONE[m[2]]
  const acc = m[1] || m[3]
  return semis + (acc === '#' ? 1 : acc === '$' || acc === 'b' ? -1 : 0)
}

/** 中音 1 的 MIDI 编号（简谱中音 1 = C4 = MIDI 60） */
const BASE_MIDI = 60

/**
 * adj627：半音偏移 → 调名（用于**临时转调记号的显示文本**，如 `转1=D`）。
 * 用本项目的习惯写法：升号 `#`、降号 `$`（`D: $B` 那种），只在常见降号位用 `$`（bE / bB）。
 */
const KEY_NAMES = ['C', '#C', 'D', '$E', 'E', 'F', '#F', 'G', '#G', 'A', '$B', 'B']
const keyNameOf = (semitone: number): string => KEY_NAMES[((Math.round(semitone) % 12) + 12) % 12]

/**
 * adj723aa（用户口径，2026-10）：**未封闭跳房子（`|]/`）的末尾线**判据。
 *
 * 用户原话：「未封闭房子末尾线（`|]/`）**不是**跳房子是末尾，而是其**后面最近的一个 `:|`
 * 或 `:|:` 或 `&dc` 或 `&ds` 或 `&fine`**」；随后进一步限定 `&fine`：
 * 「**`&fine` 有个前提：应该是经过 `&ds` 或 `&dc` 再进入的跳房子才以 `&fine` 作为末尾，
 * 否则选再后面的反复或跳跃**」。
 *
 * 于是判据分两种：
 *  · `allowFine = true`（该房子**之前**已出现过 `&ds`/`&dc`）⇒ 末尾线含 `&fine`；
 *  · `allowFine = false` ⇒ **`&fine` 不算末尾线**，要继续往后找**反复线（`:|`/`:|:`）
 *    或跳跃线（`&dc`/`&ds`）**。
 * **两种都不含** `||`/`||/`。
 *
 * 为什么不再与"转调复原"共用：**用户 2026-10 修正了转调规则**——
 * 「转调遇到反复、跳跃等**不恢复调号**，除非有明确的再转调 `"d:X"` 或恢复调号 `"d:"`」。
 * 于是调号只由小节线自己的 `keyChange` 决定（`layout` 的 `effectiveKeysOf` 与走查里的 `curKey`
 * 都已是这个口径，两处同源），**不再需要在"跳跃/结束线"处做任何调号复原** ⇒
 * 原先为两者共用的 `isJumpOrEndBarline`（且含 `||`/`||/`）已无必要，删除。
 */
export function isVoltaCloserBarline(
  bar: { type: BarlineType; marks?: BarlineMark[] },
  allowFine = true,
): boolean {
  const m = bar.marks ?? []
  return (
    bar.type === ':|' ||
    bar.type === ':|:' ||
    m.includes('dc') ||
    m.includes('ds') ||
    (allowFine && m.includes('fine'))
  )
}

/**
 * adj627/adj665：**一组"每小节生效调号"**——按源码顺序走一遍该组的小节线，遇到 `"d:<key>"` 就换调、
 * `"d:"` 就恢复描述头调号。
 *
 * 为什么可以这样摊平：转调是**绝对赋值**（`d:F#` 即 F#、`d:` 即描述头调号），所以
 * "任意位置的生效调号只取决于源码前缀" ⇒ 下标 = `barIndex` 的数组足够，反复/跳转都无需重算。
 * 单声部（`placeMusicRow*`）、多声部块（`placeVoiceBlock`）、临时段叠加层（`placeSegmentOverlays`）
 * 三处共用这一份口径。
 *
 * adj665（用户口径，E-2026-350）：「转调后，即使有反复或跳跃，还是应该随转调的调号，除非再有转调
 * 或恢复调号」——所以**调号随演奏过程保持**：跳跃/终结线（`:|` `:|:` `||` `||/`、带 `&dc`/`&ds`/`&fine`）
 * 处**不再**自动回描述头调号。旧写法在这里 `cur = baseKey`，导致"第一次反复是调号 A，
 * 某处转调后第二次反复同一处却变成调号 B"（用户报的正是这个）。
 */
function effectiveKeysOf(segs: BarSeg[], baseKey: number, headerKey = baseKey): number[] {
  const out: number[] = []
  let cur = baseKey
  for (const s of segs) {
    out.push(cur) // 本小节的音用"进入本小节时"的调号
    const kc = s.bar?.keyChange
    if (kc) cur = kc.clear ? headerKey : kc.targetKey ?? cur // 该线之后换调
  }
  return out
}

/** `d:` 恢复的是**描述头调号**（不是本单元起始调号）；`d:X` 是绝对赋值 */
function keyAfter(cur: number, kc: { targetKey?: number; clear?: boolean } | undefined, headerKey: number): number {
  if (!kc) return cur
  return kc.clear ? headerKey : kc.targetKey ?? cur
}

/** 大调音阶级数 → 半音偏移（1→根音, 2→大二度, ... 7→大七度） */
const DEGREE_SEMITONES = [0, 2, 4, 5, 7, 9, 11]

/** 音级 + 八度 + 变音 → MIDI → 音名（null = 无音高） */
export function pitchToName(
  pitch: NoteToken['pitch'],
  octaveShift: number,
  accidental: NoteToken['accidental'],
  keySemitone: number,
): string | null {
  const accSemis = accidental === '#' ? 1 : accidental === '$' ? -1 : 0
  const degree = DEGREE_SEMITONES[pitch - 1]
  const midi = BASE_MIDI + keySemitone + degree + octaveShift * 12 + accSemis
  const name = NOTE_NAMES[((midi % 12) + 12) % 12]
  const octave = Math.floor(midi / 12) - 1
  return `${name}${octave}`
}

// ============================================================
// 拍号 / 时值等宽参数
// ============================================================

/** 每拍自然宽（px，最后一行/断行预估用） */
const BPW_NATURAL = 14
/**
 * 音符最小占宽（随字号缩放）：数字槽宽 0.62×noteSize + 墨迹间隙 INK_GAP（adj1361 起唯一可调常量）。
 * 槽宽 ≥ 真实数字墨迹；加上 INK_GAP 后保证相邻元素墨迹至少留出该间隙（富余再均分）。
 */
// adj1361：坐标最终落 0.1px 网格（r1）；预算必须同口径向上取整。
// 硬下限 = true 槽宽（`digitSlotW`，≥ `fontDigitBody`，不随间隙缩到墨迹以下）+ 最小间隙 + 0.1 取整余量；
// 旧式只写 `+ INK_GAP` 在 gap=2 时算出 10.1，实际墨迹 9.06 ⇒ 净距只剩 1.94（成片 0.06 违例）。
// adj1361 批 7：槽体宽改读 `fontDigitBody`（有字体实测时 = max(0.62em, maxLeft+maxRight)），
// 需求宽、断行与放置同源；无实测时仍是 0.62em，与旧值一致。
// 2027-01-01：槽体宽只含数字真实墨迹（安全余量只归色块边界；节奏音 X 的右伸按 rhythmOverhang 单独占宽）。
// 2026-12-31 用户曾把默认改为 0.2px（2027-01-01 当日又改回默认 1px），原式 `0.62em + 2×INK_GAP − 1` 会算到
// 0.62em−0.6 以下（小于数字墨迹）⇒ 每拍需求不足、替谱 16 分重叠；改为「槽宽 + INK_GAP」，间隙 ≤1 时槽宽保持槽体宽。
const minNoteW = (noteSize: number, extra = 0) => gridCeil10(Math.max(fontDigitBody(noteSize), digitSlotW(noteSize)) + INK_GAP + 0.1 + extra)
/** 数字槽半宽（0.31×noteSize，歌词/高低音点对齐基准） */
const halfDigitW = (noteSize: number) => noteSize * 0.31
/**
 * 倚音组占宽（adj98：倚音计入音符占位宽度，前倚音向左、后倚音向右扩展）。
 * 倚音字号 = 主音符 × 0.5（adj105），每音占宽 0.62×0.5×noteSize；
 * 多音符（≥2）数字间距缩小为 0.5×0.5×noteSize（adj103，与渲染一致）；
 * 组内 n 个倚音线性叠加 + 左右各 2px 间距（共 4px）。
 * adj632：槽位几何（含倚音自身修饰符 `&shy`/`&xhy` 向右伸出的墨迹）收敛到
 * `spaceLayout.graceSlotLayout`——渲染端按同一份几何摆放，避免"图形压到主音符/后一个倚音"。
 */
function graceGroupW(t: Extract<MusicToken, { kind: 'note' }> | undefined, noteSize: number): number {
  if (!t || t.kind !== 'note' || !t.gracenotes || t.gracenotes.notes.length === 0) return 0
  return graceSlotLayout(t.gracenotes.notes, noteSize).width + 4 // 组总宽 + 4px 间距（左右各 2px）
}
/**
 * 紧贴数字的倚音占位宽（前倚音，以及无增时线/附点的后倚音）。
 * adj396：带增时线/附点的后倚音改排到时值尾部（见 graceTailW），此处为 0。
 */
function graceInlineW(t: Extract<MusicToken, { kind: 'note' }> | undefined, noteSize: number): number {
  return graceAtTail(t) ? 0 : graceGroupW(t, noteSize)
}
/**
 * 排在音符时值尾部（**增时线/附点之后**）的倚音占位宽（adj396）。
 * `3-[h5/]` 的倚音画在 `-` 右侧，占位也必须排在增时线元素之后，否则会与 `-` 重叠。
 */
function graceTailW(t: Extract<MusicToken, { kind: 'note' }> | undefined, noteSize: number): number {
  return graceAtTail(t) ? graceGroupW(t, noteSize) : 0
}
/**
 * 音符最小额外占宽（adj287：时值优先也计入，防变音角标/前倚音与相邻元素重叠）
 * = 倚音组宽 graceGroupW（前倚音向左、后倚音向右）+ 变音角标左扩展 accidentalBodyW。
 * 空间优先路径已分别用 grW/accW 单独处理，不引用本函数。
 * adj396：这里只关心**总宽**（行宽/拍宽的最小需求），inline/tail 拆分不影响合计。
 */
function noteExtraW(
  t: MusicToken | undefined,
  noteSize: number,
  ink?: AccidentalInkMetrics,
): number {
  // adj1361：滑音（&shy/&xhy）墨迹右伸量也是本体占宽，最小需求必须含它（此前只算倚音+变音）
  // 2027-01-01：节奏音 X（kind === 'rhythm'）的墨迹右伸超出数字槽体宽，只给它单独占宽；
  // 不进所有数字的槽体宽（否则默认字体下每个数字被撑宽而折行，见 fontInk.ts 文件头）。
  if (t && t.kind === 'rhythm') return rhythmOverhangOf(noteSize)
  return (
    (t && t.kind === 'note' ? graceGroupW(t, noteSize) : 0) +
    (t && t.kind === 'note' && t.accidental ? accidentalBodyW(noteSize, t.accidental, ink) : 0) +
    (t && t.kind === 'note' ? slideWOf(t, noteSize) : 0)
  )
}
/**
 * 时值优先路径的最小额外占宽：除 noteExtraW 外，附点音符还要为附点圆点留出
 * 「数字右缘 → 附点」的固定间隙 + 附点本体宽。
 * 时值优先下附点画在主时值段末端；若拍宽只按一个数字槽分配，数字与附点就会相压
 * （带前倚音的 `3.[2/]` 更明显：数字被左伸墨迹右推，附点仍停在原处）。
 * 空间优先路径自己按 dotBodyW 记账，不走这个函数，避免重复计宽。
 */
function durationNoteExtraW(
  t: MusicToken | undefined,
  noteSize: number,
  ink?: AccidentalInkMetrics,
): number {
  return noteExtraW(t, noteSize, ink)
}
/** 小节内左右留白（px） */
const BAR_PAD = 6
/** 拍与拍之间间距（px，adj41：原 8 调为 4） */
const NOTE_GAP = 4
/**
 * 小节线最小占位空间（px）：单线宽 1（adj391）+ 两侧与音符各 4px = 9。
 * 小节线空间 = max(bar_gap, 线组总宽 + 8)，保证线与两侧音符至少 4px 间距；
 * 各类型线组宽度不同（adj391 起由 `spacing.ts` 的 `barlineTotalW` 统一给出：细 1、粗 2、点径 2.4），
 * 占位与渲染共用同一份几何定义（此前两处各写一份，adj104 缩线宽时占位表未同步）。
 * |/ 隐藏小节线1：不显示也不占位（空间 0）。
 * adj86：临时节拍（|"P:2/4" / |"p:2/4"）在小节线右侧画分数 → 占位含
 * 分数半宽 + 2px 间距，保证分数不压到下一小节音符。
 */
const MIN_BARLINE_SPACE = 9
/** 临时节拍分数半宽（与 render 中一致：字号 = 音符字号，数字 0.32em/位 + 1.5×s 留空） */
function meterCommentHalfW(comment: string, noteSize: number): number | null {
  const pm = /^p:\s*(\d+)\s*\/\s*(\d+)$/i.exec(comment)
  if (!pm) return null
  const s = noteScaleOf(noteSize)
  const size = noteSize // adj356：字号与音符一致
  return Math.max(pm[1].length, pm[2].length) * size * 0.32 + 1.5 * s
}
const barlineSpace = (gap: number, type: BarlineType = '|', comment?: string, noteSize = 18) => {
  if (type === '|/') return 0
  const base = Math.max(gap, MIN_BARLINE_SPACE, barlineTotalW(type) + 8)
  // adj86：临时节拍占位 = 分数半宽 + 2px 间距（分数从线右缘起画，再留 2px 与下一音符隔开）
  if (comment) {
    const halfW = meterCommentHalfW(comment, noteSize)
    if (halfW !== null) return Math.max(base, barlineTotalW(type) / 2 + halfW + 2)
  }
  return base
}

/**
 * adj398：临时节拍分数（`|"p:2/4"`）在小节线**右侧**的净占位宽——
 * 分数整宽（2×半宽）+ 起始 2×s + 右侧末距 2px。分数画在线右缘之后，与下一小节音符之间需要这段空白。
 * **预算与放置必须同源**：`placeMusicRowSpace` 的 `nonDurPad`（行可分配宽 W 的扣除项）与
 * 放置处的 `gapR` 曾是两套算法（预算按 barlinePad×2，放置按分数宽），差出的 `分数宽 − barlinePad`
 * 无人买单 → 行内容整体右溢（用户谱 `… |"p:2/4" 0 5 |"p:4/4" 6-- …` 右溢 19.2px，E-2026-138）。
 */
export function meterGapRight(comment: string | undefined, noteSize: number): number | null {
  const halfW = comment ? meterCommentHalfW(comment, noteSize) : null
  // adj1361：临时节拍分数与右侧紧邻的小节线/括号/音符之间再留 0.25×字号（默认约 4.5px），避免贴线
  return halfW === null ? null : 2 * noteScaleOf(noteSize) + 2 * halfW + 2 + noteSize * 0.25
}

/** adj1324：拍号后紧接 `&zkh` 时，额外让出左括号宽度（普通音符不额外留） */
function zkhExtraAfterBar(segs: BarSeg[], barIdx: number, noteSize: number): number {
  const first = segs[barIdx + 1]?.notes[0]
  return first?.kind === 'bracket' && first.code === 'zkh' && first.dir === 'open' ? markBodyW('zkh', noteSize) + 4 : 0
}

/**
 * adj1361：时值优先一行的**小节线占位宽**（预算与放置共用同一份）。
 * 带临时节拍分数（`|"p:4/4"`）时，分数画在小节线右侧、下一小节内容之前；
 * 只按 `barlineSpace` 推进会让下一音符/括号压到分数上（旧 `fixMeterZkhSpacing` 事后把
 * 整行内容右移造成右溢）。这里把「线右缘 + 分数占位 + 下一项起点」直接计入推进量。
 */
function durationBarSpace(segs: BarSeg[], barIdx: number, noteSize: number, barGap: number): number {
  const bar = segs[barIdx].bar
  if (!bar) return 0
  const space = barlineSpace(barGap, bar.type, bar.comment, noteSize)
  const meterGap = meterGapRight(bar.comment, noteSize)
  if (meterGap === null) return space
  const halfW = bar.type === '|/' ? 0 : barlineTotalW(bar.type) / 2
  // 下一段第一个记号若是 &zkh，它本身占 `markBodyW + 2*INK_GAP`：括号左缘 = 拍基 x + BAR_PAD + INK_GAP
  const offset = zkhExtraAfterBar(segs, barIdx, noteSize) > 0 ? BAR_PAD + INK_GAP : BAR_PAD
  return space + Math.max(0, BAR_PAD + halfW + meterGap - space / 2 - offset)
}

/** 小节内每拍信息（adj106：倚音占位按拍记录，不再整小节最大 extra 应用到所有拍——会高估行宽导致早断行） */
function segBeatMap(seg: BarSeg, noteSize = 18, ink?: AccidentalInkMetrics): Map<number, { minDur: number; extra: number }> {
  const byBeat = new Map<number, { minDur: number; extra: number }>()
  let beat = 0
  for (const t of seg.notes) {
    if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
      const dur = tokenDuration(t)
      // adj217/218：近整数归整（浮点累加 4.9999… 归并拍边界）
      const nearInt0 = Math.abs(beat - Math.round(beat)) < 1e-3
      const b0 = nearInt0 ? Math.round(beat) : Math.floor(beat + 1e-9)
      const extra = t.kind === 'note' || t.kind === 'rhythm' ? durationNoteExtraW(t, noteSize, ink) : 0
      // adj1361：长音按拍拆成多段，每拍只记本拍那一小段的时长（与 placeMusicRow 的
      // beatsInfo 逐拍拆分同口径）。此前长音只在起始拍记一次 `{minDur: 4}` ⇒ 4 拍长音
      // 的 need 只算 1 拍（14px），断行严重低估整行宽度，把 5~9 小节塞进一行后整行右溢。
      let pos = beat
      let rem = dur
      while (rem > 1e-9) {
        const nearInt = Math.abs(pos - Math.round(pos)) < 1e-3
        const p = nearInt ? Math.round(pos) : Math.floor(pos + 1e-9)
        const piece = Math.min(rem, p + 1 - pos)
        const e = byBeat.get(p) ?? { minDur: Infinity, extra: 0 }
        e.minDur = Math.min(e.minDur, piece)
        if (p === b0) e.extra = Math.max(e.extra, extra)
        byBeat.set(p, e)
        pos += piece
        rem -= piece
      }
      beat += dur
    }
  }
  return byBeat
}

/** 小节自然宽（adj35）：逐拍累加每拍 need（密集拍多占、正常拍 14），断行与拍级挤占一致；adj106 拍级倚音占位 */
function segNeedW(seg: BarSeg, noteSize = 18, ink?: AccidentalInkMetrics): number {
  const byBeat = segBeatMap(seg, noteSize, ink)
  let w = 0
  for (const e of byBeat.values()) {
    w += e.minDur > 0 ? Math.max(BPW_NATURAL, minNoteW(noteSize, e.extra) / e.minDur) : BPW_NATURAL
  }
  return w
}

/**
 * adj1324：一个小节的**固定部分宽**（重排用）——音符本体/附点/增时线/倚音/变音墨迹
 * + 小节线 + 固定侧距。不含行宽分配出来的可拉伸留白。
 *
 * 重排按这个宽判断「固定部分占可用宽 > 80%」，与排版自然宽同一口径，不另算一套。
 */
export function measureFixedWidth(seg: BarSeg, noteSize = 18, ink?: AccidentalInkMetrics): number {
  return segNeedW(seg, noteSize, ink) + barlineTotalW(seg.bar?.type ?? '|') + barlinePad(noteSize)
}

/**
 * 拍级每拍宽分配（adj35 音符间距原则）：
 *  ① 平均分布：正常拍 perBeat = 剩余宽 / 正常拍总时值；
 *  ② 最小间距 1px：每拍 need = max(自然宽 14, 12.16 / 拍内最小时值)；
 *  ③ 超拍挤占：拍宽不足以按最小间距容纳时，该拍固定为 need（宽 = 拍时值 × need），
 *     其余正常拍平均分享剩余宽度（迭代收敛）。
 * 返回每拍 perBeat；stretch=true 时总宽 ≈ avail（两端对齐撑满）；
 * adj1361：各拍 `need`（自然宽：max(14, 墨迹+间隙/最小时值)）之和超过 avail 时，
 * 不再等比压到墨迹硬下限以下：先取每拍压缩硬下限 `floor = minNoteW(minDur 对应的墨迹+间隙)/minDur`
 * （不含自然宽下限 BPW_NATURAL），把 avail 在 floor 之上按 need 权重做水位分配；
 * Σfloor ≥ avail 时才保 floor（宁可右溢也不压进墨迹间隙；根因是断行仍按自然宽，记为待拍板项）。
 * stretch=false 时按自然宽排布（行尾留白，adj198：≤3 小节的行不分散对齐）。
 */
function allocatePerBeats(
  beats: { dur: number; minDur: number; extra?: number }[],
  avail: number,
  noteSize = 18,
  stretch = true,
): number[] {
  const n = beats.length
  if (n === 0) return []
  const need = beats.map((b) =>
    b.minDur > 0 ? Math.max(BPW_NATURAL, minNoteW(noteSize, b.extra ?? 0) / b.minDur) : BPW_NATURAL,
  )
  const fixed = new Array<boolean>(n).fill(false)
  let pb = avail / Math.max(1e-6, beats.reduce((a, b) => a + b.dur, 0))
  for (let iter = 0; iter <= n; iter++) {
    let fixedW = 0
    let normalDur = 0
    for (let p = 0; p < n; p++) {
      if (fixed[p]) fixedW += beats[p].dur * need[p]
      else normalDur += beats[p].dur
    }
    const pbNew = (avail - fixedW) / Math.max(1e-6, normalDur)
    let changed = false
    for (let p = 0; p < n; p++) {
      if (!fixed[p] && need[p] > pbNew) {
        fixed[p] = true
        changed = true
      }
    }
    pb = pbNew
    if (!changed) break
  }
  const total = beats.reduce((a, bb, p) => a + bb.dur * (fixed[p] ? need[p] : pb), 0)
  if (total > avail && total > 0) {
    // adj1361：压缩硬下限 = 每拍 `minNoteW(extra)/minDur`（真实墨迹 + INK_GAP，不含 BPW_NATURAL）。
    // 说明：默认字号下数字墨迹 = 8.06px，`minNoteW` = 10.06px（含 2px 间隙），
    // 所以「每拍 11.82px」并不低于下限（相邻数字净距 3.76px ≥ 2px）；真正会被等比缩放
    // 压破下限的是十六分等密拍（minDur=0.25 时 floor=40.24px/拍）。水位法在 floor 之上
    // 按 need 权重分配剩余宽度，保证任何拍都不低于 floor。
    const floor = beats.map((b) => (b.minDur > 0 ? minNoteW(noteSize, b.extra ?? 0) / b.minDur : 0))
    const floorTotal = beats.reduce((a, bb, p) => a + bb.dur * floor[p], 0)
    if (floorTotal >= avail) return floor
    const w = floor.slice()
    let rem = avail - floorTotal
    for (let iter = 0; iter < n && rem > 1e-9; iter++) {
      const active: number[] = []
      for (let p = 0; p < n; p++) if (need[p] > w[p] + 1e-9) active.push(p)
      if (active.length === 0) break
      const weight = active.reduce((a, p) => a + beats[p].dur * need[p], 0)
      if (weight <= 1e-9) break
      let used = 0
      for (const p of active) {
        const room = (need[p] - w[p]) * beats[p].dur
        const give = Math.min(room, (rem * beats[p].dur * need[p]) / weight)
        w[p] += give / beats[p].dur
        used += give
      }
      rem -= used
      if (used <= 1e-9) break
    }
    return w
  }
  // adj198：不撑满模式——按自然宽排布（每拍 = need，行尾留白）
  if (!stretch) {
    return beats.map((_bb, p) => need[p])
  }
  // adj85：总宽不足 avail（密集拍 need 大、正常拍均分后仍有富余）时等比放大，
  // 保证行内容撑满整行（两端对齐），避免行尾留白
  if (total < avail && total > 0) {
    const scale = avail / total
    return beats.map((_bb, p) => (fixed[p] ? need[p] * scale : pb * scale))
  }
  return beats.map((_bb, p) => (fixed[p] ? need[p] : pb))
}

/**
 * adj253：单声部每拍宽规则（用户法则）：
 *   ① 每拍最小宽 baseW[i] = max(BPW_NATURAL, minNoteW/minDur)（该拍最小时值单元决定）；
 *   ② 撑满（stretch）：Σ baseW < avail → 多出部分给各拍均摊；≥ avail → 等比压缩到 avail；
 *   ③ 自然对齐（≤3 小节、stretch=false）：avgW = max(baseW)/2，小于 avgW 的拍以 avgW 显示。
 *   （各拍在自己宽度内按拍内浮点位置平均分布各音符，见 placeMusicRow 段定位。）
 */
function singleRulePerBeats(
  beats: { dur: number; minDur: number; extra?: number }[],
  avail: number,
  noteSize = 18,
  stretch = true,
): number[] {
  const n = beats.length
  if (n === 0) return []
  const baseW = beats.map((b) =>
    b.minDur > 0 ? Math.max(BPW_NATURAL, minNoteW(noteSize, b.extra ?? 0) / b.minDur) : BPW_NATURAL,
  )
  const sum = baseW.reduce((a, b) => a + b, 0)
  if (stretch) {
    if (sum < avail) {
      const extra = (avail - sum) / n
      return baseW.map((bw) => bw + extra)
    }
    // Σ≥avail：复用 allocatePerBeats（固定高 need 拍、压缩其余）——
    // 避免所有拍等比压缩使密集拍（如 16 分音符）被压薄而重叠
    return allocatePerBeats(beats, avail, noteSize, true)
  }
  // 自然对齐：avgW = max/2；小于 avgW 的拍以 avgW 显示
  const avgW = Math.max(...baseW) / 2
  return baseW.map((bw) => (bw < avgW ? avgW : bw))
}

// ============================================================
// 布局参数（由页面配置派生）
// ============================================================

interface LayoutMetrics {
  noteSize: number
  noteGap: number
  barlineWidth: number
  /** 第 1 页正文起始 y（描述头区域 descAreaH + 正文上间距） */
  titleAreaH: number
  /** 后续页正文起始 y（不占描述头区域，descAreaH 释放给曲部词部） */
  bodyTopH: number
}

function metrics(config: PageConfig): LayoutMetrics {
  const noteSize = config.note_size
  return {
    noteSize,
    noteGap: noteSize * 0.22,
    barlineWidth: noteSize * 0.32,
    titleAreaH: config.margin_top + config.descAreaH + config.body_margin_top,
    bodyTopH: config.margin_top + config.body_margin_top,
  }
}

/** 行距配置（支持按页覆盖：config.heights['a'+page] = [quci, cici, ciqu, shengbu, ciquLyric?]） */
interface Spacing {
  quci: number // 曲下间距（曲部与词部）
  cici: number // 词下间距（词与词）
  ciqu: number // 曲上间距：曲部与曲部（本行无歌词时的行尾间距，adj79 拆分）
  ciquLyric: number // 曲部与上一行词部间距（本行有歌词时的行尾间距，adj79）
  shengbu: number // 声部行间距（adj72）
}

function spacingFor(config: PageConfig, page: number): Spacing {
  const h = config.heights?.['a' + page]
  return {
    quci: h?.[0] ?? config.height_quci,
    cici: h?.[1] ?? config.height_cici,
    ciqu: h?.[2] ?? config.height_ciqu,
    shengbu: h?.[3] ?? config.height_shengbu,
    ciquLyric: h?.[4] ?? config.height_ciqu_lyric,
  }
}

/**
 * 计算一行曲（含歌词行数）占用的总高度；
 *  无歌词时歌词部空间（曲下间距 quci + 歌词行高）为 0（adj33），减少两曲部间空白；
 *  行尾间距（adj79）：本行有歌词 → 曲部与上一行词部间距 ciquLyric；无歌词 → 曲部与曲部间距 ciqu。
 *  adj625c（用户要求）：**方框小节序号不参与这段高度计算**——它算在曲部行自己的空间里
 *  （画在小节线底缘下方、落在曲下间距/行尾间距的空隙内），于是"显示小节计数"的开关**不改变排版**。
 *  adj629（用户要求）：**替谱层 `{tp … }` 参与**——它是真实内容，画在所属歌词行上方，
 *  必须先把高度留出来（`tpExtra`），否则会压住下面的歌词。没写 `{tp}` 的谱面 `tpExtra = 0`，零影响。
 */
function lineHeightOf(config: PageConfig, m: LayoutMetrics, sp: Spacing, lyricRows: number, tpExtra = 0): number {
  return (
    m.noteSize * 1.7 +
    (lyricRows > 0 ? sp.ciquLyric : sp.ciqu) +
    (lyricRows > 0 ? sp.quci + lyricRows * (config.geci_size + 4 + sp.cici) : 0) +
    tpExtra
  )
}

// ============================================================
// adj629（用户要求）：歌词行「替谱段」`{tp … }` 的纵向空间与定位
// ============================================================

/**
 * adj629e（用户要求）：**替谱层的纵向几何**——由"本视觉行内的替谱段"推出
 * ① 每条歌词行为它上方替谱层腾出的额外高度 `extras[]`；② 每个替谱层的基线 y（按 `openIndex` 索引）。
 *
 * 口径（用户明确，三条虚线各管一段）：
 *  · 歌词行 1 的虚线 = **歌词区与上方曲部的间距**（`height_quci`）；
 *  · 歌词行 2 及以后的虚线 = **歌词行之间的间距**（`height_cici`，记作 A）；
 *  · 替谱行虚线 = **替谱行与其下方那条歌词行的间距**（`segmentRowGap.tp`）。
 *
 * 由此推出两条几何规则：
 *  · 替谱层**挂在其下方那条歌词行之上**：`层基线 = 该歌词行基线 − tp`
 *    ⇒ **拖替谱虚线动的是替谱层自己**（下方歌词行不动；tp 越大层越高）；
 *  · 替谱层只额外占**它自己的高度** B：该行歌词被整体推下去 B
 *    ⇒ **有替谱时歌词行间距 = A + B**，没有替谱时 = A。
 */
function tpGeometry(
  tpSegs: SegmentInfo[],
  config: PageConfig,
  noteSize: number,
  sp: Spacing,
  lyricCount: number,
  rowYTop: number,
): { extras: number[]; ys: Map<number, number> } {
  const k = SEGMENT_LAYER_YSCALE
  const up = noteSize * 0.6 * k // 层内音符在基线上方占的高度（已压扁）
  const down = noteSize * 0.4 * k // 基线下方（减时线/低八度点）
  const pad = 2 // 层上下各留的净距
  const band = up + down + 2 * pad // B：替谱层自己占的高度
  const tpRaw = config.segmentRowGap?.tp ?? SEGMENT_ROW_GAP_DEFAULT.tp
  // 下限：层的墨迹底（down）+ 净距 + **下方歌词文字的高度**（ascent ≈ 0.85×歌词字号）+ 净距
  // ——否则"层基线 − 歌词基线"太小，层会直接压在歌词字上（实测默认 7px 就会压字）
  const tpMin = down + pad + config.geci_size * 0.85 + pad
  const tp = Math.max(tpRaw, tpMin)
  const extras: number[] = new Array(Math.max(0, lyricCount)).fill(0)
  const ys = new Map<number, number>()
  if (tpSegs.length === 0 || lyricCount <= 0) return { extras, ys }
  const rowY = (r: number) => rowYTop + noteSize * 1.7 + sp.quci + r * (config.geci_size + 4 + sp.cici)
  const shiftThrough = (r: number): number => {
    let s = 0
    for (let j = 0; j <= r && j < extras.length; j++) s += extras[j]
    return s
  }
  /**
   * adj655（用户要求）：「当同一行歌词里有多个替谱段 `{tp}` 时，应该在**同一条水平线**上显示，
   * 通常谱不会重叠」。
   *
   * 所以先按**水平区间（拍位）分层**，而不是"一个段占一层"：
   *  · **不重叠**的段共用一层 ⇒ 并排画在同一条线上，整行只多留**一个** B；
   *  · 真的重叠（例如连写两个 `{tp}`、锚点落在同一拍）才往上叠一层。
   *
   * 为什么用**拍位**判而不是 x：这里还没排版（行高要先定下来），而同一歌词行的几个段共享
   * **同一套主旋律拍位**（段包络本身不占拍位 ⇒ `startBeat` 可直接比较）。
   */
  const layerOf = new Map<number, number>()
  const byLine = new Map<number, SegmentInfo[]>()
  for (const s of tpSegs) {
    const r = Math.max(0, Math.min(lyricCount - 1, s.tpLine ?? 0))
    const list = byLine.get(r) ?? []
    list.push(s)
    byLine.set(r, list)
  }
  for (const [r, list] of byLine) {
    // 贪心分层：从左到右放，能塞进已有层就塞（= 同一条线），塞不下才新开一层
    const lineEnds: number[] = []
    for (const s of [...list].sort((a, b) => a.startBeat - b.startBeat || a.openIndex - b.openIndex)) {
      let li = lineEnds.findIndex((end) => s.startBeat >= end - 1e-9)
      if (li < 0) {
        li = lineEnds.length
        lineEnds.push(0)
      }
      lineEnds[li] = s.startBeat + s.beats
      layerOf.set(s.openIndex, li)
    }
    extras[r] = lineEnds.length * band
  }
  // 定位：层基线 = 其下方歌词行基线 − tp（**同层的多个段 y 完全相同**）
  for (let r = 0; r < lyricCount; r++) {
    const lyricY = rowY(r) + shiftThrough(r)
    for (const s of byLine.get(r) ?? []) {
      ys.set(s.openIndex, r1(lyricY - tp - (layerOf.get(s.openIndex) ?? 0) * band))
    }
  }
  return { extras, ys }
}

/** 第 `lyricRow` 条歌词行**及其上方全部替谱层**累计占用的高度（该行与其后各行都要下移这么多） */
function tpShiftBefore(extras: number[], lyricRow: number): number {
  let s = 0
  for (let j = 0; j <= lyricRow && j < extras.length; j++) s += extras[j]
  return s
}

/** 替谱层预留高度总计（供 `lineHeightOf`） */
function tpExtrasTotal(extras: number[]): number {
  return extras.reduce((a, b) => a + b, 0)
}

/**
 * adj629：第 `lyricRow` 条歌词行的基线 y（= 该行歌词文字的放置 y）。
 *
 * **替谱层定位与歌词放置共用本函数**（层画在 `该基线 − segmentRowGap.tp`）：两处若各写一份公式，
 * 早晚会出现"层画在一处、歌词在另一处"的错位。
 */
function lyricRowY(
  rowYTop: number,
  noteSize: number,
  sp: Spacing,
  geciSize: number,
  lyricRow: number,
  tpExtras: number[],
): number {
  return (
    rowYTop + noteSize * 1.7 + sp.quci + lyricRow * (geciSize + 4 + sp.cici) + tpShiftBefore(tpExtras, lyricRow)
  )
}

/** 判断 token 是否产生可播放音符（注：隐藏休止符 8 不可发声） */
function toPlayable(t: MusicToken): t is NoteToken {
  return t.kind === 'note'
}

/** 四舍五入到 0.1（消除浮点噪声） */
const r1 = (v: number) => Math.round(v * 10) / 10
/**
 * adj1361：坐标落在 0.1px 网格上 ⇒ 两个元素的实际间距可能被舍入掉 0.1px。
 * 给「本体宽 + 最小间隙」向上取到 0.1 的整数倍：起点在网格上时，终点间距必 ≥ 要求值。
 */
const gridCeil10 = (v: number) => Math.ceil(v * 10 - 1e-6) / 10

/**
 * adj629k：**拍位**专用去抖（1e-6 级，不能像坐标那样圆到 0.1）。
 *
 * 拍位参与播放时间与"替谱覆盖区间"的区间比较：圆到 0.1 会让十六分/附点音的拍位整体漂移
 * （`0.75→0.8`、`1.25→1.3`），累计后越过真实边界、把相邻的主旋律音误判成"被替谱覆盖"而静音。
 */
const rb6 = (v: number) => Math.round(v * 1e6) / 1e6

/**
 * adj629b：一个音符块的**墨迹宽**（数字 + 附点 + 增时线本体；不含行内分配留白）。
 *
 * 用途：替谱层的圆括号要**紧贴内容**——`lastPlayedRightX`（拍位映射的区间右端）对
 * 长音（附点/增时线）会落在很远处，括号就会飘到小节线附近（用户截图："右括号离音符太远"）。
 * 用墨迹右缘定括号位置，左右各留 `nonDurGap` 即可。
 */
function inkWOf(t: DurationalToken, noteSize: number): number {
  const sp = splitNoteDur(t)
  // adj1361：附点与数字之间有固定间隙（DOT_AFTER_DIGIT_GAP），它属于附点墨迹的一部分；
  // 漏掉它会让 tp 右括号按“数字+附点”算时少算一个间隙，括号压到附点上（adj657 实测 -0.6px）。
  return digitSlotW(noteSize) + (sp.dotDur > 0 ? DOT_AFTER_DIGIT_GAP(noteSize) + dotBodyW(noteSize) : 0) + sp.augCount * augBodyW(noteSize)
}

/** 按小节切分见 `parser/bars.ts`（adj1323：与解析期归一化、播放小节号共用一份口径） */

/** 小节实际拍数（音符时值总和） */
function segBeats(seg: BarSeg): number {
  return seg.notes.reduce(
    (a, t) => a + (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm' ? tokenDuration(t) : 0),
    0,
  )
}

/** 音符间总间距：n 个拍 (n-1) 个 NOTE_GAP 间隙（adj38/63：拍间距） */
function noteGapOf(n: number): number {
  return Math.max(0, n - 1) * NOTE_GAP
}

// ============================================================
// adj479：无时值「占宽元素」在多声部块内的插位模型
// ============================================================

/**
 * 一个独立标记（`&zkh` / `&ykh` / `&hx`）在**多声部块**内的插位。
 * 此前多声部块只把标记宽算进拍宽、**从不绘制**（`page.brackets` 里没有它们）——
 * 表现为「写了 `&hx`/`&zkh` 却什么都不显示」，而预留的空位又白白撑宽了那一拍。
 *
 * 为什么需要插位模型：多声部块内**音符锚定在拍起点**（adj314：同拍纵向对齐），
 * 因此标记只能在「拍内元素之外」的地方落脚——要么是该拍的**拍首空位**（前置占位：该拍内容
 * 整体右移标记宽），要么是**拍中标记**（按拍内时值比例落在前后元素之间）。
 */
interface MarkSlot {
  /** 记号本体宽 */
  w: number
  /** 块内绝对拍序号（= 小节起始拍 + 小节内拍序号） */
  beat: number
  /** 拍内时值偏移（0 = 拍首；>0 = 拍中，按比例落在拍内） */
  frac: number
  /** 拍首（前置占位）：该拍内容整体右移，记号画在空出的位置上 */
  lead: boolean
  /**
   * adj596（用户反馈：第二组末尾的 `&ykh` 与末小节线/附点重叠）：记号落在**小节内容的末尾**。
   *
   * 为什么单列一个判据：多声部块里小节线是**以"小节内容右端"为中心**画的
   * （`lineX0 = 内容右端`，行末那根还会被钳到页边距），其墨迹会**向左伸**
   * `barlineTotalW/2`（`:|` 这类反复线更宽）——末尾记号若紧贴内容右端，
   * 就正好压在小节线上（用户截图）。所以末尾记号要为自己留出「小节线半宽 + 一点净距」。
   */
  atBarEnd: boolean
}

/**
 * 收集**一个声部一个小节**内所有独立标记的插位（源码顺序）。
 * 判定与既有 `beatAcc` 口径一致：标记归属「其前面所有带时值元素累计时值」所在的拍。
 */
function collectMarkSlots(seg: BarSeg, barStartB: number, barBeats: number, noteSize: number): { token: MusicToken; slot: MarkSlot }[] {
  const out: { token: MusicToken; slot: MarkSlot }[] = []
  let beatAcc = 0
  for (const t of seg.notes) {
    if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
      beatAcc += tokenDuration(t)
      continue
    }
    if (t.kind !== 'bracket') continue
    // 末拍之外（标记写在末拍之后）钳到末拍，避免越界
    const k = Math.min(barBeats - 1, Math.max(0, Math.floor(beatAcc + 1e-9)))
    const frac = Math.max(0, Math.min(1, beatAcc - k))
    out.push({
      token: t,
      slot: { w: markBodyW(t.code, noteSize), beat: barStartB + k, frac, lead: frac < 1e-6, atBarEnd: frac >= 1 - 1e-6 },
    })
  }
  return out
}

/**
 * adj596：小节内容末尾要留给「最后那根小节线」的净空 = 线的半宽 + 1px 净距。
 * 末尾记号（`&ykh`/`&hx`）靠它避开小节线墨迹（用户截图：括号压在小节线与附点上）。
 */
function barEndPadOf(type: BarlineType | undefined): number {
  return barlineTotalW(type ?? '|') / 2 + barlinePad(0) + 2
}

/**
 * adj479：音符的**滑音图形右侧额外占宽**（`&shy`/`&xhy`）——无时值但有墨迹的元素。
 * 单声部路径不参与（空间优先留白充裕，改它会重排既有谱面）；多声部块内必须计入本体宽，
 * 否则每拍紧密排布时图形压到后一个数字（用户报「与音符重叠」）。
 */
function slideWOf(t: MusicToken, noteSize: number): number {
  if (t.kind !== 'note') return 0
  for (const sym of t.symbols) {
    if (sym === 'shy' || sym === 'xhy') return slideExtraW(sym, noteSize)
  }
  return 0
}

/**
 * adj1361：附点从**数字右缘**起算的真实墨迹外扩宽。
 *
 * 预算的 `headW` 曾只算 `dotBodyW`（一个圆点直径），而 `placeNoteAt` 实际把附点圆心放在
 * `数字右 + DOT_AFTER_DIGIT_GAP + 附点宽/2`，墨迹右缘再向外一个圆半径（双附点还要加
 * `(dots-1)·2r`）。预算比真实墨迹窄 2~5px，附点就压到后一个音符（r593 实测 0.84px）。
 * 这里把「占位（displayW 用的 DOT_R）」和「实测墨迹（DOT_R_DOT×缩放）」取大者，
 * 与 `noteInkRightX` / `placeNoteAt` 的附点几何同源。
 */
function dotRightExtW(noteSize: number, dots: number): number {
  if (dots <= 0) return 0
  const gap = DOT_AFTER_DIGIT_GAP(noteSize)
  const body = dotBodyW(noteSize)
  const rInk = DOT_R_DOT * noteScaleOf(noteSize)
  const asDisplay = gap + body / 2 + DOT_R + (dots - 1) * 2 * DOT_R
  const asInk = gap + body / 2 + rInk + (dots - 1) * 2 * rInk
  return Math.max(body, asDisplay, asInk)
}

/**
 * adj643：音符**画在数字左侧**的墨迹总量 —— 数字相对所在时值段起点要右移的"左伸让位量"。
 *
 * = 变音角标 `accidentalBodyW` + **前**倚音组 `graceInlineW` + 滑音记号 `slideWOf`。
 * （后倚音画在数字右上角，不算左伸；单声部空间优先一直按这个口径算
 *  `digitLeft = blockX + accW + leftExt`。）
 *
 * 为什么抽成函数：**拍宽**与**数字落位**必须用同一份口径。adj640 只把它算进了拍宽、
 * 却按"整拍所有音符统一右移同一个块级让位量"落位 —— 同拍内有**多个音符起步**时
 * （密集的八分/十六分），每个音符都白拿一份让位量，而拍内游标只按各自本体宽推进，
 * 后一个音符的角标就压到前一个音符的数字上（E-2026-330，用户报"音符较密时与前一音符重叠"）。
 * 与 adj458/adj479/adj632b 同一条纪律：一份几何两处消费。
 */
function noteLeftInk(t: MusicToken | undefined, noteSize: number, ink?: AccidentalInkMetrics): number {
  if (!t || t.kind !== 'note') return 0
  const gn = t.gracenotes
  const grBefore = gn && !gn.after ? graceInlineW(t, noteSize) : 0
  return (t.accidental ? accidentalBodyW(noteSize, t.accidental, ink) : 0) + grBefore + slideWOf(t, noteSize)
}

/** 排版行：完整小节行（均分撑满）或小节碎片行（超长小节按拍数拆分） */
type LayoutRow =
  | { kind: 'bars'; start: number; end: number }
  | { kind: 'frag'; segIdx: number; noteStart: number; noteEnd: number }

/**
 * adj1361：行尾小节线需要的额外尾部预留。
 *
 * 旧预算只按 `BAR_PAD*2` 给行尾留 6px，但放置时线位 = 内容末端 + `BAR_PAD` + `barSpace/2`，
 * 且允许的线位上限是 `右内容界 − halfW`；`barSpace/2 + halfW` 常大于 6（`|:` 是 7.8+3.8），
 * 于是线被 `Math.min` 夹回右边距，把末音墨迹与线的净距吃掉（`飞雪玉花` 0.56px）。
 * 这里把差额补进同一份预算，让线位不用夹紧就落在右内容界内。
 */
function barTrailPad(segs: BarSeg[], start: number, end: number, noteSize: number, barGap: number): number {
  if (end <= start) return 0
  const lastBar = segs[end - 1]?.bar
  if (!lastBar) return 0
  const space = barlineSpace(barGap, lastBar.type, lastBar.comment, noteSize)
  const halfW = barlineTotalW(lastBar.type) / 2
  return Math.max(0, space / 2 + halfW + NOTE_GAP - BAR_PAD)
}

/**
 * adj1361：行末小节线带临时节拍分数时，线位被右钳制在
 * `右内容界 − halfW − meterGapRight`；这段右占位必须和行宽预算同源，
 * 否则音符仍按到右内容界的拍宽铺开，末音会画到线后面。
 * 只补“线右分数占位”，线组自身的半宽/尾巴已由 `barTrailPad` 计入。
 */
function rowTrailMeterGap(segs: BarSeg[], start: number, end: number, noteSize: number): number {
  if (end <= start) return 0
  const lastBar = segs[end - 1]?.bar
  const meterGap = lastBar?.comment !== undefined ? meterGapRight(lastBar.comment, noteSize) : null
  return meterGap ?? 0
}

/**
 * adj1361：一行的**硬下界宽**——每拍墨迹下限 `minNoteW/minDur` 之和 + 固定项
 * （行首/行尾小节线占位、小节线间距、行拍间距、括号占位）。
 * 与 `placeMusicRow` 里 `pads/barGaps/noteGap/bracketPad/Σfloor` 同一份口径；
 * 断行时只要它超过 `availW` 就必须换行 —— 否则 `allocatePerBeats` 只能保 floor，
 * 整行会画出页面右内容界（旧「按自然宽断行」的估算不含固定项且长音只计 1 拍）。
 */
function rowFloorW(
  segs: BarSeg[],
  start: number,
  end: number,
  noteSize: number,
  ink: AccidentalInkMetrics | undefined,
  barGap: number,
  segNeeds?: Map<number, { minDur: number; extra: number }>,
): number {
  const leadingEmpty = start < end && segs[start].notes.length === 0 ? 1 : 0
  const leadVoltaBar =
    start > 0 && !leadingEmpty && segs[start - 1].bar?.voltaStart ? segs[start - 1].bar : null
  const leadBar = leadingEmpty === 1 ? segs[start].bar : leadVoltaBar
  const leadAnnotationW =
    leadBar?.comment !== undefined ? (meterGapRight(leadBar.comment, noteSize) ?? 0) : 0
  const leadPad =
    (leadBar && !leadBar.voltaOnly && leadBar.type !== '|' && leadBar.type !== '|/'
      ? barlineTotalW(leadBar.type) + 4
      : 0) + leadAnnotationW
  let barGaps = 0
  let prevBar = -1
  for (let b = start; b < end; b++) {
    if (leadingEmpty === 1 && b === start) continue
    if (prevBar >= 0) {
      barGaps += durationBarSpace(segs, prevBar, noteSize, barGap)
    }
    prevBar = b
  }
  let floorTotal = 0
  let totalBeats = 0
  let bracketPad = 0
  // adj1361：段层（bz/dsb/tp）与主旋律共用拍格——同一拍取更密的一层（与 placeMusicRow 的
  // beatsInfo 同口径）。此前硬下界只看主旋律，追光者 4 小节行的 tp 16 分拍被漏算，
  // 断行放行后放置按 tp 密度撑开，整行右溢。
  let rowBeatBase = 0
  for (let b = 0; b < start; b++) {
    for (const t of segs[b].notes) {
      if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') rowBeatBase += tokenDuration(t)
    }
  }
  let absBeatBase = rowBeatBase
  for (let b = start; b < end; b++) {
    const seg = segs[b]
    if (leadingEmpty === 1 && b === start) continue
    const byBeat = segBeatMap(seg, noteSize, ink)
    // 本小节每拍的总时值（一拍里可能有两枚八分）
    const durOf = new Map<number, number>()
    let pos = 0
    let barBeats = 0
    for (const t of seg.notes) {
      if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
        const dur = tokenDuration(t)
        let rem = dur
        while (rem > 1e-9) {
          const nearInt = Math.abs(pos - Math.round(pos)) < 1e-3
          const p = nearInt ? Math.round(pos) : Math.floor(pos + 1e-9)
          const piece = Math.min(rem, p + 1 - pos)
          durOf.set(p, (durOf.get(p) ?? 0) + piece)
          pos += piece
          rem -= piece
        }
        totalBeats += dur
        barBeats += dur
      }
      // adj1361：夹在两项之间的括号要占「自身墨迹 + 左右两侧最小间隙」，与放置处同口径
      if (t.kind === 'bracket') bracketPad += markBodyW(t.code, noteSize) + 2 * INK_GAP
    }
    for (const [p, e] of byBeat) {
      const d = durOf.get(p) ?? 1
      const segNeed = segNeeds?.get(absBeatBase + p)
      const minDur = segNeed ? Math.min(e.minDur, segNeed.minDur) : e.minDur
      const extra = segNeed ? Math.max(e.extra, segNeed.extra) : e.extra
      if (minDur > 0 && Number.isFinite(minDur)) floorTotal += (minNoteW(noteSize, extra) / minDur) * d
    }
    absBeatBase += barBeats
  }
  const noteGap = noteGapOf(Math.max(1, Math.round(totalBeats)))
  return (
    floorTotal +
    BAR_PAD * 2 +
    barGaps +
    leadPad +
    noteGap +
    bracketPad +
    barTrailPad(segs, start, end, noteSize, barGap) +
    rowTrailMeterGap(segs, start, end, noteSize)
  )
}

/** 断行：正常小节按逐拍 need 自然宽断行（adj35：密集拍多占、正常拍 14，与拍级挤占一致）；
 *  超长小节（拍数超行上限）拆为碎片行。
 *  adj1361：除自然宽外，再用 `rowFloorW` 比较硬下界——硬下界超 `availW` 的组合同样断行，
 *  避免把「按自然宽估得下、按下界放不下」的整行塞进一行后右溢（断行与放置同一份预算口径）。 */
function breakRows(
  segs: BarSeg[],
  availW: number,
  noteSize = 18,
  ink?: AccidentalInkMetrics,
  barGap = 8,
  segNeeds?: Map<number, { minDur: number; extra: number }>,
): LayoutRow[] {
  const rows: LayoutRow[] = []
  let start = 0
  let w = 0 // 当前行逐拍 need 宽累积
  for (let i = 0; i < segs.length; i++) {
    const sb = segBeats(segs[i])
    // adj106：小节整体超宽判定改用「拍级 need 总和」（原来按最密拍 need 高估，拆得过碎）
    const segW = segNeedW(segs[i], noteSize, ink) + noteGapOf(Math.ceil(sb))
    if (segW > availW - BAR_PAD * 2) {
      // 超长小节：flush 当前行，再按音符拍数拆碎片行（按拍级 need 累计，adj106）
      if (i > start) rows.push({ kind: 'bars', start, end: i })
      const byBeat = segBeatMap(segs[i], noteSize, ink)
      const needOf = new Map<number, number>()
      for (const [p, e] of byBeat) needOf.set(p, Math.max(BPW_NATURAL, minNoteW(noteSize, e.extra) / e.minDur))
      let accNeed = 0
      let accBeats = 0
      let noteStart = 0
      let lastP = -1
      const notes = segs[i].notes
      for (let j = 0; j < notes.length; j++) {
        const t = notes[j]
        const dur =
          t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm' ? tokenDuration(t) : 0
        const p = Math.floor(accBeats)
        if (p !== lastP) {
          // 进入新拍：计入该拍 need + 与前拍的间隙（行首拍无间隙）
          const add = (needOf.get(p) ?? BPW_NATURAL) + (lastP >= 0 ? NOTE_GAP : 0)
          if (accNeed + add > availW - BAR_PAD * 2 && j > noteStart) {
            rows.push({ kind: 'frag', segIdx: i, noteStart, noteEnd: j })
            noteStart = j
            accNeed = 0
          }
          accNeed += add
          lastP = p
        }
        accBeats += dur
      }
      rows.push({ kind: 'frag', segIdx: i, noteStart, noteEnd: notes.length })
      start = i + 1
      w = 0
    } else {
      // adj38/63：小节宽含拍间距（每拍 NOTE_GAP，n 拍 n-1 个间隙）；
      // 此前误按音符数算间隙（16 分音符小节被高估 48px）→ 断行过保守、单小节行被铺满间距虚大
      // adj64：另含非时值元素（&zkh/&ykh 括号）占位宽，先扣除再分摊；adj294：括号为独立 token 计数
      let bp = 0
      for (const t of segs[i].notes) {
        // adj375：独立标记（&zkh/&ykh 括号、&hx 呼吸记号）按各自本体宽占位
        if (t.kind === 'bracket') bp += markBodyW(t.code, noteSize)
      }
      const nw = segW + bp
      const hardOver = i > start && rowFloorW(segs, start, i + 1, noteSize, ink, barGap, segNeeds) > availW
      const trailMeter = rowTrailMeterGap(segs, start, i + 1, noteSize)
      if (i > start && (w + nw + trailMeter > availW || hardOver)) {
        rows.push({ kind: 'bars', start, end: i })
        start = i
        w = nw
      } else {
        w += nw
      }
    }
  }
  if (start < segs.length) rows.push({ kind: 'bars', start, end: segs.length })
  return rows
}

/**
 * adj1324：空间优先模式下**一个小节的固定需求宽**——与 `breakRowsSpace()` 同一口径，
 * 供重排（`reflow`）使用。此前重排借用了时值优先的 `segNeedW`，对“空间优先”的谱
 * 会把 4 小节估得过宽，导致重排行数比原谱更多。
 */
export function measureSpaceWidth(seg: BarSeg, noteSize = 18, ink?: AccidentalInkMetrics): number {
  let durSum = 0
  let itemCount = 0
  for (const t of seg.notes) {
    if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
      const s = splitNoteDur(t)
      const accW = t.kind === 'note' && t.accidental ? accidentalBodyW(noteSize, t.accidental, ink) : 0
      const grW = t.kind === 'note' ? graceInlineW(t, noteSize) : 0
      const grTailW = t.kind === 'note' ? graceTailW(t, noteSize) : 0
      // adj1361：滑音右伸墨迹同样占宽（此前 measureSpaceWidth 漏算 ⇒ 断行/重排低估小节宽）
      const slideW = t.kind === 'note' ? slideWOf(t, noteSize) : 0
      durSum += noteBodyW(noteSize, grW) + accW + (t.dots > 0 ? dotBodyW(noteSize) : 0) + s.augCount * augBodyW(noteSize) + grTailW + slideW
      if (t.symbols.includes('hx')) durSum += hxBodyW(noteSize)
      itemCount++
    }
  }
  for (const t of seg.notes) {
    if (t.kind === 'bracket') {
      durSum += markBodyW(t.code, noteSize)
      itemCount++
    }
  }
  // adj1361：相邻项（同小节内）之间留最小墨迹间隙；本小节最后一项之后交给小节线自身的 bp
  if (itemCount > 1) durSum += (itemCount - 1) * inkGap()
  if (seg.bar) durSum += barlineSpace(0, seg.bar.type, seg.bar.comment, noteSize) + digitSlotW(noteSize)
  return durSum
}

/**
 * adj1361（批 6）：从一组 token 算段层（`{bz}`/`{dsb}`/`{tp}`）的逐拍最小需求。
 * 布局 `segBeatNeedsOf` 与重排 `planStartsForParts` 共用同一份口径——
 * 重排断行必须拿到与 `breakRowsSpace` 一样的段层缺口，否则「估得下、放置时缺口 > 富余」。
 */
export function segBeatNeedsOfTokens(
  tokens: MusicToken[],
  noteSize: number,
  ink?: AccidentalInkMetrics,
): Map<number, { minDur: number; extra: number; sumMin?: number; sumAll?: number }> {
  const out = new Map<number, { minDur: number; extra: number; sumMin?: number; sumAll?: number }>()
  /** adj1361：只有“附点长音后还接同拍短音”的拍才按各音最小占宽之和定宽；
   *  纯密拍（如 `1/ 2// 3//` 的 2:1:1）仍沿用时长比例口径，避免破坏段层子拍比例。 */
  const mixDottedBeats = new Set<number>()
  for (const s of computeSegments(tokens)) {
    /**
     * adj629m（用户要求）：「临时伴奏 / 临时多声部 / 替谱**相应的曲部**，都要参考**多声部**的规则
     * 做占宽计算与对齐」——三种段层**一律**参与行宽分配（原先 `{tp}` 被排除在外）。
     *
     * 口径与多声部块一致：**同一拍取各层里更密的那一层**（`minNoteW/minDur` 更大者）。
     * 于是替谱层比主旋律密的拍（例：主旋律该拍是 `6,/ 1/`，替谱是 `6,// 1/.`）也能拿到足够宽度，
     * 段内 16 分音符不再被挤成 7px；替谱层的"逐拍同位"因此是**同一套拍宽**下的对齐，
     * 而不是"借主旋律的拍宽再用比例插值"。
     */
    let beat = 0
    for (const t of s.tokens) {
      if (t.kind !== 'note' && t.kind !== 'rest' && t.kind !== 'rhythm') continue
      const d = tokenDuration(t)
      /**
       * adj702（用户选方案 B：「临时多声部内的宽度分配要与主音符的宽度分布**综合考虑**，
       * 避免一个松一个紧」）：`{dsb}` 的拍位必须用**绝对拍位**（`s.startBeat + beat`），
       * 与主旋律的 `spans[].startBeat` 同一坐标系，两边才能合并成"同一拍取更密需求"。
       *
       * 旧写法把相对拍位**四舍五入到整拍**：`{dsb … (3// 2// 1//) …}` 首音落在 `4.5` 拍时
       * 会算成第 `5` 拍 ⇒ 与主旋律第 4~/5 拍的需求**错位**，段层更密的拍拿不到额外宽度，
       * 只能把自己的音符挤成最小占宽（实测末几个音只剩 2px）。
       *
       * `bz` / `tp` 保留旧的"贴到整拍"口径：`bz` 是正上方叠层、`tp` 是另起一遍，
       * 两者与主旋律不是"同一拍位上下叠"的关系，改基准会牵动既有全部几何。
       */
      const b = s.type === 'dsb' ? s.startBeat + beat : s.startBeat + (Math.abs(beat - Math.round(beat)) < 1e-3 ? Math.round(beat) : Math.floor(beat + 1e-9))
      const e = out.get(b) ?? { minDur: Infinity, extra: 0, sumAll: 0 }
      e.minDur = Math.min(e.minDur, d)
      if (t.kind === 'note' || t.kind === 'rhythm') e.extra = Math.max(e.extra, noteExtraW(t, noteSize, ink))
      /**
       * adj1361（用户拍板 B）：`bz` 的拍宽不再按"最密音的速率 × 整拍"放大，
       * 改成**这一拍实际各音最小占宽之和**（`3/. 2//` 这类附点+短音混合拍因此不再虚高）。
       * 附点占宽 = 数字右缘到附点的固定间隙 + 附点本体；休止符同样要算。
       */
      const dotCount = t.kind === 'note' || t.kind === 'rest' ? (t.dots ?? 0) : 0
      if (s.type === 'bz') {
        const dotNeed = dotCount > 0 ? DOT_AFTER_DIGIT_GAP(noteSize) + dotBodyW(noteSize) * dotCount : 0
        e.sumAll = (e.sumAll ?? 0) + minNoteW(noteSize, t.kind === 'note' || t.kind === 'rhythm' ? noteExtraW(t, noteSize, ink) : 0) + dotNeed
        // 附点音在本拍内结束（后面还有同拍音）才触发“按最小宽顺序重排”
        // 注意用段内本地拍位（`beat`）的小数部分；`b` 是含 `s.startBeat` 的全局拍号，
        // 拿 `beat - b` 会把小数部分算成负数、把所有附点拍都误判成混合拍。
        const localBeat = beat - Math.floor(beat + 1e-9)
        if (dotCount > 0 && localBeat + d < 1 - 1e-9) mixDottedBeats.add(b)
      }
      out.set(b, e)
      beat += d
    }
  }
  for (const [b, e] of out) if (mixDottedBeats.has(b)) e.sumMin = e.sumAll
  return out
}

/**
 * adj288：空间优先模式的断行——按「带时值元素本体宽 + 非时值元素占位」的最小需求宽
 * 累计，超过页面有效宽则断行（对应「可分配宽 < 0 一定换行」）。
 * 不再用时值优先的拍级 need（会高估小节宽，导致过早断行）。超长小节首版不拆 frag。
 *
 * adj1361：`{dsb}/{bz}/{tp}` 段层在同拍比主旋律更密时，放置阶段还要从富余里拿出
 * `segAddOfNote` 的缺口（见 placeGroup）。断行若只按主旋律自然宽估，就会出现
 * 「估得下、放置时缺口 > 富余」⇒ 行右溢（W1 用户原行实测越过末线 12.2px）。
 * 这里按与 `segAddOfNote` 同一算式预估每小节的段层缺口，一起计入断行需求。
 */
export function inkBaseNeed(
  segs: BarSeg[],
  start: number,
  end: number,
  noteSize: number,
  ink?: AccidentalInkMetrics,
  config?: PageConfig,
): number {
  if (!config) {
    let s = 0
    for (let i = start; i < end; i++) s += measureSpaceWidth(segs[i], noteSize, ink)
    return s
  }
  const leadingEmpty = start < end && segs[start].notes.length === 0 ? 1 : 0
  let dur = 0
  let itemGap = 0
  for (let b = start; b < end; b++) {
    const seg = segs[b]
    const skip = leadingEmpty === 1 && b === start
    let cnt = 0
    if (!skip) {
      for (const t of seg.notes) {
        if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
          const s = splitNoteDur(t)
          const accW = t.kind === 'note' && t.accidental ? accidentalBodyW(noteSize, t.accidental, ink) : 0
          const grW = t.kind === 'note' ? graceInlineW(t, noteSize) : 0
          const grTailW = t.kind === 'note' ? graceTailW(t, noteSize) : 0
          const slideW = t.kind === 'note' ? slideWOf(t, noteSize) : 0
          dur += noteBodyW(noteSize, grW) + accW + slideW + (t.dots > 0 ? dotBodyW(noteSize) * t.dots : 0) + s.augCount * augBodyW(noteSize) + grTailW
          if (t.symbols.includes('hx')) dur += hxBodyW(noteSize)
          cnt++
        } else if (t.kind === 'bracket') {
          // adj1361：右括号放置时整体右移 0.25 字号（见 placeGroup 的 bracketShift），断行预算同口径计入。
          dur += markBodyW(t.code, noteSize) + (t.dir === 'close' ? noteSize * 0.25 : 0)
          cnt++
        }
        if (t.kind === 'segment' && t.children) {
          for (const ct of t.children) if (ct.kind === 'bracket') dur += markBodyW(ct.code, noteSize)
        }
      }
      if (cnt > 1) itemGap += (cnt - 1) * inkGap()
    }
  }
  let fixed = 0
  const bp = barlinePad(noteSize)
  for (let b = start; b < end; b++) {
    const bk = segs[b].bar
    if (!bk) continue
    if (leadingEmpty === 1 && b === start) {
      // adj1361：行首“只有拍号注释的空段”仍会画线并占右侧间距（见 placeGroup 的 isLeadAnnoBar），
      // 旧式直接 continue 把这段 26px 少算进 B，久别 `|/"p:2/4"` 行尾越出右界 15px。
      const zeroBar = bk.voltaOnly === true || bk.type === '|/'
      const barW = zeroBar ? 0 : barlineTotalW(bk.type)
      const meterGap = meterGapRight(bk.comment, noteSize)
      const zkhExtra = zkhExtraAfterBar(segs, b, noteSize)
      const isLeadAnnoBar = zeroBar && (bk.comment !== undefined || bk.keyChange !== undefined)
      let gapR = zeroBar ? 0 : bp
      if (meterGap !== null && !isLeadAnnoBar) gapR = Math.max(gapR, meterGap + zkhExtra)
      if (isLeadAnnoBar) {
        gapR = Math.max(gapR, (meterGap ?? 0) + zkhExtra, bk.comment !== undefined ? Math.round(noteSize * 2) : 0)
      }
      fixed += barW + gapR
      continue
    }
    const lineW = barlineTotalW(bk.type)
    const meterGap = meterGapRight(bk.comment, noteSize)
    const zkhExtra = zkhExtraAfterBar(segs, b, noteSize)
    fixed += lineW + bp + Math.max(bp, (meterGap ?? bp) + zkhExtra)
  }
  // 段边界额外间距（与 placeGroup 同一算法，tp 不占主旋律行）
  const rowTokens: MusicToken[] = []
  for (let b = start; b < end; b++) rowTokens.push(...segs[b].notes)
  const rowSegs = computeSegments(rowTokens)
  if (rowSegs.length > 0) {
    const barEndBeat: number[] = []
    let acc = 0
    for (let b = start; b < end; b++) {
      for (const t of segs[b].notes) if (isDurational(t)) acc += tokenDuration(t)
      barEndBeat.push(acc)
    }
    const SEG_BOUNDARY_PAD = noteSize * 0.8
    for (const sg of rowSegs) {
      if (sg.type === 'tp') continue
      if (barEndBeat.some((v) => Math.abs(v - sg.startBeat) < 1e-6)) fixed += SEG_BOUNDARY_PAD
      if (barEndBeat.some((v) => Math.abs(v - (sg.startBeat + sg.beats)) < 1e-6)) fixed += SEG_BOUNDARY_PAD
    }
    // 段括号预留
    for (const pad of segmentBracePads(rowTokens, config).values()) fixed += pad.lead + pad.tail
    // 替谱段在行末收尾的右括号预留
    const segFont = noteSize * (2 / 3)
    let total = 0
    let tpEnds: number[] = []
    let batch = 0
    for (const t of rowTokens) {
      if (t.kind === 'segment') {
        if (t.type !== 'tp') continue
        let beats = 0
        for (const c of t.children ?? []) if (c.kind === 'note' || c.kind === 'rest' || c.kind === 'rhythm') beats += tokenDuration(c)
        tpEnds.push(batch + beats)
        continue
      }
      if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
        batch += tokenDuration(t)
        total = batch
      }
    }
    if (total > 0 && tpEnds.some((e) => e >= total - 1e-6)) {
      fixed += TP_BRACKET_GAP(segFont) + markBodyW('ykh', segFont) + 1
    }
  }
  return dur + itemGap + fixed
}

/**
 * adj1361（批 6）：把「断行需要多宽」收敛成一个纯函数（布局断行、重排规划、冒烟同源）。
 * 返回区间 [start,end) 的行需求宽 = inkBaseNeed（逐项本体 + 项间隙 + 固定项）
 * + spaceSegDeficitByBar 的区间累加（段层同拍更密时的额外缺口，与 placeGroup 同一算式）。
 */
export function makeInkRowNeed(
  segs: BarSeg[],
  noteSize: number,
  ink?: AccidentalInkMetrics,
  segNeeds?: Map<number, { minDur: number; extra: number }>,
  config?: PageConfig,
): (start: number, end: number) => number {
  const deficit = segNeeds ? spaceSegDeficitByBar(segs, segNeeds, noteSize, ink) : []
  const pref = new Array<number>(segs.length + 1).fill(0)
  for (let i = 0; i < segs.length; i++) pref[i + 1] = pref[i] + (deficit[i] ?? 0)
  return (start, end) => {
    const a = Math.max(0, Math.min(segs.length, start))
    const b = Math.max(a, Math.min(segs.length, end))
    return inkBaseNeed(segs, a, b, noteSize, ink, config) + pref[b] - pref[a]
  }
}

/** adj1361：区间 [start,end) 的最小行需求宽（墨迹口径）——断行与重排共用的唯一入口。 */
export function measureInkWidth(
  segs: BarSeg[],
  start: number,
  end: number,
  noteSize: number,
  ink?: AccidentalInkMetrics,
  segNeeds?: Map<number, { minDur: number; extra: number }>,
  config?: PageConfig,
): number {
  return makeInkRowNeed(segs, noteSize, ink, segNeeds, config)(start, end)
}

/**
 * adj1361（批 6）：段层某拍的「目标每拍宽」唯一口径——布局放置 `computeAdds` 的 `targetOf`
 * 与行宽需求 `spaceSegDeficitByBar` 必须同一算式，否则需求少算、断行估得下而放置溢出。
 */
export function segBeatTargetOf(
  need: { minDur: number; extra: number; sumMin?: number } | undefined,
  noteSize: number,
): number {
  if (!need || !(need.minDur > 0)) return 0
  // adj1361（用户拍板 B）：`bz` 按这一拍各音最小占宽之和定目标；dsb/tp 沿用原速率口径。
  if (need.sumMin !== undefined && need.sumMin > 0) return Math.max(BPW_NATURAL, need.sumMin)
  return Math.max(BPW_NATURAL, minNoteW(noteSize, need.extra) / need.minDur)
}

/**
 * adj1361（批 6）：每小节的段层缺口之和——与布局放置 `computeAdds` 同一拍元拆分、同一目标口径。
 * 旧实现只按 `floor(起始拍)` 记一条、且不含增时线的拍元，导致 `6---` 的 beat 1..3 段层缺口
 * 在断行需求里完全漏算（望月 space 实测：「估得下、放置溢出」右溢 44.7px、压到小节线）。
 */
export function spaceSegDeficitByBar(
  segs: BarSeg[],
  segNeeds: Map<number, { minDur: number; extra: number; sumMin?: number }>,
  noteSize: number,
  ink?: AccidentalInkMetrics,
): number[] {
  const out = new Array(segs.length).fill(0)
  if (segNeeds.size === 0) return out
  let barBase = 0
  for (let b = 0; b < segs.length; b++) {
    let cumBeat = 0
    for (const t of segs[b]?.notes ?? []) {
      if (t.kind !== 'note' && t.kind !== 'rest' && t.kind !== 'rhythm') continue
      const s = splitNoteDur(t)
      const accW = t.kind === 'note' && t.accidental ? accidentalBodyW(noteSize, t.accidental, ink) : 0
      const grW = t.kind === 'note' ? graceInlineW(t, noteSize) : 0
      const slideW = t.kind === 'note' ? slideWOf(t, noteSize) : 0
      const elDur = s.noteDur + s.dotDur
      const elW = noteBodyW(noteSize, grW) + accW + slideW + (t.dots > 0 ? dotBodyW(noteSize) * t.dots : 0)
      // 音符本体拍元（与 `computeAdds` 的 `gbNote` 同式）
      const t0 = segBeatTargetOf(segNeeds.get(barBase + Math.floor(cumBeat + 1e-9)), noteSize)
      if (t0 > 0 && elDur > 0) out[b] += Math.max(0, t0 * elDur - elW)
      // 增时线拍元（与 `computeAdds` 的 `gbAug` 同式：beatPos + noteDur + a*augDur）
      for (let a = 0; a < s.augCount; a++) {
        const ta = segBeatTargetOf(segNeeds.get(barBase + Math.floor(cumBeat + s.noteDur + a * s.augDur + 1e-9)), noteSize)
        if (ta > 0 && s.augDur > 0) out[b] += Math.max(0, ta * s.augDur - augBodyW(noteSize))
      }
      cumBeat += tokenDuration(t)
    }
    barBase += cumBeat
  }
  return out
}

function breakRowsSpace(
  segs: BarSeg[],
  availW: number,
  noteSize: number,
  ink?: AccidentalInkMetrics,
  segNeeds?: Map<number, { minDur: number; extra: number }>,
  config?: PageConfig,
): LayoutRow[] {
  /**
   * adj1361（批 6）：行需求宽改由模块级 `makeInkRowNeed` 统一产出（布局断行、重排规划、冒烟同一份）。
   * 原先此处的 `baseNeed` 与 `spaceSegDeficitByBar` 两个闭包已提为模块级
   * `inkBaseNeed` / `makeInkRowNeed` / `measureInkWidth`，行为逐字不变。
   */
  const needOf = makeInkRowNeed(segs, noteSize, ink, segNeeds, config)
  // 段（tp/bz/dsb）跨越的切点不能断行，否则段层跨行（tp 实测会整段不画）
  const cutBlocked = (cutIdx: number): boolean => {
    if (cutIdx <= 0 || cutIdx >= segs.length) return false
    const allTokens: MusicToken[] = []
    for (const s of segs) allTokens.push(...s.notes)
    const sgs = computeSegments(allTokens)
    let cut = 0
    for (let i = 0; i < cutIdx; i++) for (const t of segs[i].notes) if (isDurational(t)) cut += tokenDuration(t)
    return sgs.some((sg) => cut > sg.startBeat + 1e-6 && cut < sg.startBeat + sg.beats - 1e-6)
  }
  const rows: LayoutRow[] = []
  let start = 0
  for (let i = 0; i < segs.length; i++) {
    if (i === start) continue
    // adj1361（批 6）：B + D 合并成同一个 `needOf` 区间需求宽；`rowW > availW` 与旧的
    // `slack < 0 || D > slack` 数学等价（B + D > availW），断行行为不变。
    const rowW = needOf(start, i + 1)
    const hardOver = rowW > availW + 1e-6
    if (i > start && hardOver && !cutBlocked(i)) {
      rows.push({ kind: 'bars', start, end: i })
      start = i
    }
  }
  if (start < segs.length) rows.push({ kind: 'bars', start, end: segs.length })
  return rows
}

// ============================================================
// 排版单元：单声部组 / 多声部块
// ============================================================

interface UnitGroup {
  groupIndex: number
  group: MusicGroup
}

interface Unit {
  groups: UnitGroup[]
  multi: boolean
}

// ============================================================
// 主排版函数
// ============================================================

/**
 * adj647：`layoutScore` 的**字体度量入参**（宿主实测，可选）。
 *
 * 引擎零 DOM、拿不到字形度量；而 `shuzi_font` 是用户可配的 ⇒ 变音角标的墨迹宽/左偏只能由宿主量。
 * 宿主一次性实测三个字形（`canvas.measureText` + `actualBoundingBoxLeft/Right`）后传进来，
 * 布局据此算角标**占宽**（并把解析结果写进 `PlacedToken.accidentalGeo` 供渲染直接消费）；
 * 不传 / 传得不合理 ⇒ 退回内置常量表（默认字体栈实测基准）。
 */
export interface LayoutFontMeta {
  /** 变音角标 `#`/`b`/`♮` 的墨迹度量（比值：px ÷ 实测时用的字号） */
  accidentalInk?: AccidentalInkMetrics
  /**
   * adj1358：数字/倚音文本的实测墨迹（相对笔位、除以字号）。
   * 宿主用 canvas 的 `actualBoundingBoxLeft/Right` 量好后传入；引擎据此收紧
   * `PlacedToken.inkLeftX/inkRightX`，保证换字体后播放色块不会盖到相邻音符墨迹。
   */
  textInk?: TextInkMeasure
}

/**
 * adj1358 + adj1361 批 7：把实测字形墨迹写回布局，供播放色块夹住左右边界。
 * 无测量（`getInkMetrics()` 为空；Node/CLI/语料/旧调用）时完全不动旧数据；
 * 有测量时：纯数字右缘按真实字形（`x + right×字号`）算，不再拿占宽槽右端冒充墨迹
 * （槽体宽已由 `fontDigitBody` 在布局阶段加宽，文字与邻居仍有间隙）；附点/增时线仍取几何右缘；
 * 左侧沿用旧结构（自身变音/滑音/前倚音的保守留量取小，再统一加栅格安全余量）。
 */
function refineNoteInkByFont(pages: ScorePage[], config: PageConfig): void {
  const metrics = getInkMetrics()
  if (!metrics) return
  const size = config.note_size
  const s = noteScaleOf(size)
  const inkOf = (text: string, weight: 'normal' | 'bold'): TextInkRatio | undefined => metrics.lookup(text, weight)
  for (const page of pages) {
    for (const note of page.notes) {
      const t = note.token
      const glyph =
        t.kind === 'note'
          ? String(t.pitch)
          : t.kind === 'rest'
            ? t.hidden
              ? null
              : '0'
            : t.kind === 'rhythm'
              ? 'X'
              : null
      if (glyph === null) continue
      const mainInk = inkOf(glyph, 'bold')
      if (!mainInk) continue
      const oldLeft = note.inkLeftX ?? note.x
      // adj1361 批 7：纯数字右缘按本字体实测字形（`x + right×字号`），槽体宽已在布局阶段加宽；
      // 尾部墨迹（附点圆/末条增时线）仍取 layout/ink.ts 的几何右缘（不含纯数字槽），两者取大。
      // 不能再拿占宽槽右端冒充纯数字墨迹，否则实测字体下会把色块扩进与右邻的间隙。
      const oldRight = noteInkRightX(note, size)
      // adj1361 批 7：数字锚点 x 已含实测左伸（`x = 槽左缘 + digitLead`）——布局写下的 inkLeftX
      // 是「含安全余量」的墨迹左缘；下面统一在末尾减一次安全余量，所以这里先把旧左缘统一换算成
      // 「不含安全余量」的口径（`+ safety`），实测公式 `x − left×字号` 才与它同基，
      // 前倚音分支（不含安全余量）也保持原样：最终取 min 后再统一 `− safety`。
      let left = Math.min(oldLeft + TEXT_INK_RASTER_SAFETY, note.x - mainInk.left * size)
      const digitRight = note.x + mainInk.right * size
      const tailRight = noteHasInkTail(note) ? noteTailInkRightX(note, size) : undefined
      // adj1361 批 7（宽字体回灌）：栅格安全余量只加在**实测字形**右缘（数字/后倚音）上；
      // 附点圆 / 末条增时线的几何右缘（`noteTailInkRightX`）本就是渲染画线的公式值，
      // 再叠一次 safety 会让实际墨迹右界越过布局槽右缘，宽字体下把尾部推进下一音符。
      const right0 = tailRight === undefined ? digitRight + TEXT_INK_RASTER_SAFETY : Math.max(digitRight + TEXT_INK_RASTER_SAFETY, tailRight)
      let right = right0
      if (t.kind === 'note' && t.gracenotes && t.gracenotes.notes.length > 0) {
        const gn = t.gracenotes
        const gs = graceSlotLayout(gn.notes, size)
        if (gn.after) {
          // 后倚音的右缘：只把「实际字形超出槽宽」的那一段补上，避免把整组宽再叠加一次。
          const last = gn.notes.length - 1
          const gm = inkOf(String(gn.notes[last].pitch), 'bold')
          const slotRight = gs.width - gs.offs[last]
          // adj1361 批 7：后倚音字形也是实测墨迹，右伸同样加一次栅格安全余量（与数字同一口径）
          if (gm) right = Math.max(right, oldRight + gm.right * gs.gSize - slotRight + TEXT_INK_RASTER_SAFETY)
        } else {
          // 前倚音的绘制锚点与渲染端同源（render/index.ts 的 gx0）；oldLeft 已含滑音/变音的
          // 占宽，这里只把自己的字形实测左缘代入，不能再在 oldLeft 上重复减一遍倚音宽。
          const accLead =
            t.accidental && note.accidentalGeo?.leadW !== undefined
              ? note.accidentalGeo.leadW
              : t.accidental
                ? accidentalBodyW(size, t.accidental)
                : 0
          const gx0 = note.x - (accLead > 0 ? accLead : s) - gs.width
          /**
           * adj1361 批 7：色块左缘 = 本音墨迹左缘（INK-LAYOUT-PLAN §七.7）。
           * 布局槽左 `oldLeft`（blockX）含前倚音预留的余量，比实测倚音字形左缘更靠左；
           * 一旦 textInk 测到了倚音字形，就不能再拿它当 min 的下限，否则色块会向左扩进空档
           * （adj1358「前倚音按实测字形收紧」就是按实测值断言）。只有 textInk 测不到的左伸
           * （主音变音角标、滑音）或一个倚音字形都没测到时，才保留 oldLeft 兜底。
           */
          const hasUnmeasuredLead = !!t.accidental || slideWOf(t, size) > 0
          const graceLefts: number[] = []
          for (let i = 0; i < gn.notes.length; i++) {
            const g = gn.notes[i]
            const gx = gx0 + gs.offs[i]
            const gm = inkOf(String(g.pitch), 'bold')
            if (gm) graceLefts.push(gx - gm.left * gs.gSize)
            if (g.accidental) {
              const glyphAcc = accidentalGlyphOf(g.accidental)
              const am = glyphAcc ? inkOf(glyphAcc, 'normal') : undefined
              // 倚音变音画在倚音数字左 3.5s 处、字号 8s（见 render/index.ts）。
              if (am) graceLefts.push(gx - 3.5 * s - am.left * 8 * s)
            }
          }
          if (graceLefts.length > 0 && !hasUnmeasuredLead) {
            // 实测字形优先：主音实测左缘与前倚音实测左缘取最小（不含安全余量，末尾统一再减一次）
            left = Math.min(note.x - mainInk.left * size, ...graceLefts)
          } else {
            for (const l of graceLefts) left = Math.min(left, l)
          }
        }
      }
      note.inkLeftX = r1(left - TEXT_INK_RASTER_SAFETY)
      // adj1361 批 7：`right` 已按「实测字形右伸 + safety / 尾部几何右缘不加 safety」算好（见 right0）
      note.inkRightX = r1(right)
    }
  }
}

export function layoutScore(
  result: ParseResult,
  config: PageConfig,
  defaultInstrumentRef?: string,
  fontMeta?: LayoutFontMeta,
  /**
   * adj908：调用方的「启用音色列表」整份（与 `buildPlaySequence` 的同名参数同源）——
   * `showInstrument` 标注 `@@` 默认乐器名时，未写 `Y:` 的声部要按它顺延取音色，
   * 才能与**实际演奏的音色**一致（两处共用 `voiceDefaultInstrumentRef`）。
   */
  enabledInstrumentRefs?: string[],
): ScoreLayout {
  // adj1361：谱面设置里的「最小墨迹间隙」在排版入口统一生效（越界钳制在 setInkGap 内）
  setInkGap(config.minInkGap ?? INK_GAP_DEFAULT)
  // adj1361 批 7：真字体墨迹回灌——入口按本次字体族建实测度量（同族只量一次），
  // 布局的槽体宽（digitSlotW/minNoteW）与末尾 refine 共用这一份；无 textInk 时为 undefined（常量口径）。
  setInkMetrics(makeInkMetrics(fontMeta?.textInk, noteFontFamily(config.shuzi_font)))
  const accInk = fontMeta?.accidentalInk
  const paper = PAPER_SIZE[config.page]
  const m = metrics(config)
  const keySemitone = parseKey(result.header.key)
  const availW = paper.width - config.margin_left - config.margin_right
  const bottomLimit = paper.height - config.margin_bottom

  /**
   * adj627（用户要求，与 `"p:2/4"` 临时节拍同槽位）：**临时转调** `"d:<key>"` / **恢复原调** `"d:"`。
   *
   * 口径：
   *  · 转调指令写在**小节线的引号备注**里（`|"d:1=D"` / `|"d:D"` / `|"d:Eb"` / `|"d:F#"`），
   *    从**该小节线之后**的小节起生效（与该小节线之前的音无关）；
   *  · `"d:"` 单用 ⇒ 恢复描述头 `D:` 的全局调号；遇到**跳跃/终结标志**同样回原调（adj627b，用户要求）；
   *  · 显示文本 = `转1=<调名>`；调名**按用户写法显示**（adj627b：标 `Ab` 就显示 `Ab`，不折算成 `#G`），
   *    `clear` 时显示描述头调号的原文；
   *  · adj627c（用户要求）：调名**渲染成与描述头 `D:` 完全一样的效果**（字母 + 左上角 ♯/♭ 角标），
   *    所以这里除了拼好的 `keyChangeLabel` 还把**调名原文**单独给渲染端（`keyChangeName`）。
   *  · 调式解析与 `parseKey` 同一口径（升降号可在字母前/后，`#` 与 `$`/`b` 都认）。
   */
  const headerKeyText = (result.header.key ?? '').trim()
  const keyChangeFields = (kc: {
    targetKey?: number
    clear?: boolean
    keyText?: string
  }): { keyChangeLabel?: string; keyChangeName?: string } => {
    const name = kc.clear
      ? /^[#$b]?[A-G][#$b]?$/.test(headerKeyText)
        ? headerKeyText
        : keyNameOf(keySemitone)
      : kc.keyText ?? keyNameOf(kc.targetKey ?? keySemitone)
    return { keyChangeLabel: `转1=${name}`, keyChangeName: name }
  }

  /**
   * adj1323：**每组的“每小节生效调号”**——按排版单元统一算，在 events 建好后填。
   * 这里先声明，`placeGroup` / `placeVoiceBlock` 调用时已经填好。
   */
  const keysAtByGroup = new Map<number, number[]>()
  const effectiveKeysByGroup = (groupIndex: number, segs: BarSeg[]): number[] =>
    keysAtByGroup.get(groupIndex) ?? effectiveKeysOf(segs, keySemitone)

  /**
   * adj629（用户要求）：**当前正在排版的"视觉行"里，各歌词行上方的替谱层预留高度**
   * （下标 = 歌词行序，0 起；见 `tpLayerExtras`）。
   *
   * 单声部每换一行、多声部块每换一个声部都会重设；`placeNoteAt` / `placeNoteSpace`
   * 放歌词与行高计算共用它——这样"替谱层占多高、歌词往下让多少"永远同步。
   * 没写 `{tp … }` 的谱面它是空数组 ⇒ 一切照旧（零回归）。
   */
  let curTpExtras: number[] = []

  const meta: ScorePageMeta = {
    titles: result.header.titles,
    authors: result.header.authors,
    key: result.header.key ?? null,
    meter: result.header.meter ?? null,
    tempo: result.header.tempo ?? null,
    tempoNum: result.header.tempoNum ?? null,
    tempoText: result.header.tempoText ?? null,
    instruments: result.header.instruments,
    notes: result.header.notes,
  }

  const pages: ScorePage[] = []
  let noteCounter = 0
  let barCounter = 0

  const startPage = () => {
    const page: ScorePage = {
      index: pages.length,
      width: paper.width,
      height: paper.height,
      notes: [],
      lyrics: [],
      barlines: [],
      voiceBlocks: [],
      slurs: [],
      dynamics: [],
      brackets: [],
      barNumbers: [],
      meta,
    }
    pages.push(page)
    return page
  }
  startPage()

  let pageIndex = 0
  let y = m.titleAreaH // 当前行顶 y
  // adj355 → **adj940（用户裁定）**：上一行各小节的**小节线实位**（绝对 x，按行内相对小节下标；
  // 该小节没有小节线则为 `undefined`）。跨组、**跨页都不清空**——用户明确要求「新页第一行仍拿
  // 上一页最后一行的线位当基准」。为什么不是 adj355 的"内容宽"：见下面 `placeMusicRowSpace` 里
  // `adj940` 那一段（内容宽保证不了"线落在哪"，差的就是"内容右端 → 线中心"的偏移）。
  let prevRowLineX: (number | undefined)[] | undefined
  /**
   * adj967（**用户 2026-10-17 口径**）：**上一行的"行末小节线"**（x / 线底 y / 所在页）。
   *
   * 用途只有一个：某一行**行首**正好轮到方框序号时（`pushRowStartBarNumber`），把方框挂到
   * **上一行行末那条线上** —— 同一条小节边界、但那一侧**有线可依**（详见 `pushRowStartBarNumber` 的说明）。
   *
   * 维护方式：每个"行"的放置函数在**开始时**把上一行的值取下来、把自己的清空（`prevRowEndLine = null`），
   * **结束时**再写下自己的行末线。因此：
   *  · 碎片行（超长小节的续行）结束时**不写**（它的行尾在小节中间、不是小节线）⇒ 再下一行自动退回"行首"；
   *  · 跨组、跨页都不清空（用户明确要求「跨页也挪」）。
   *
   * adj970：多带 `marks`（这条线上有没有 `&fine`/`&dc`/`&ds` 那种**线下方**文本记号），
   * 供"行首序号挂过来时"给两个让位候选。adj1008 起不再存 `maxTop`——最终选上/下
   * 由 `layoutScore` 末尾按**实际歌词墨迹**判，跨页也能拿到真实的歌词框。
   */
  let prevRowEndLine: { x: number; y: number; page: number; marks?: readonly string[] } | null = null

  /**
   * adj970：这条 x 上的小节线的 `marks`（找不到就给 `undefined`）。
   *
   * 为什么要查而不是各处传：写 `prevRowEndLine` 的三处（duration / space / 多声部块）
   * 手上只有 x（行末线是从线位数组末端取的）⇒ 统一按 x 反查刚推进去的那根线，一处口径。
   */
  const barMarksAt = (x: number, pageIdx: number): readonly string[] | undefined =>
    pages[pageIdx].barlines.find((l) => Math.abs(l.x - x) < 0.6)?.marks


  /**
   * 放置一个音符并处理歌词对齐。
   * segStartX = 该音符时值段起点；数字居中于第 1 拍段（增时线占后续每拍）。
   * 返回推进后的拍数。
   */
  const placeNoteAt = (
    t: Extract<MusicToken, { kind: 'note' | 'rest' | 'rhythm' }>,
    segments: { x: number; perBeat: number; beats: number; el?: 'note' | 'aug' | 'dot' }[],
    yTop: number,
    pageIdx: number,
    groupIndex: number,
    voice: number,
    slotIndex: number,
    lyricMaps: Map<number, LyricChar>[],
    geciSize: number,
    sp: Spacing,
    beatPos: number,
    barIndex: number,
    /** adj1323：本组真实小节序号（`barIndex` 是 seg 下标，行首空 seg 会多 1） */
    measureIndex: number,
    // adj314：多声部空间优先用「音符块本体在时值段内水平居中」（参考单声部 placeNoteSpace）——
    // 提供 space 时按本体居中定位 note.x/width；时值优先路径不传，行为不变。
    // adj319：augW/hxW 含增时线/hx 显示占宽，noteRightX 累加避免色块按段宽算时漏掉
    // adj640/adj643：`leadInk` = 本音符**实际**左伸让位量（数字相对段起点右移多少）——
    // 由调用方算好（= max(本音符左伸, 该拍块级让位量[仅本拍第一个起步的音符])，见 placeVoiceBlock）；
    // 不传则退回本音符自己的左伸量（单声部口径）
    space?: {
      noteBodyW: number
      dotBodyW: number
      accW: number
      leftExt: number
      hasDot: boolean
      augW: number
      hxW: number
      leadInk?: number
    },
    /** adj627：本音**当下生效的调号**（临时转调 `"d:..."` 之后会变；缺省 = 描述头调号） */
    keyAt: number = keySemitone,
  ) => {
    const dur = tokenDuration(t)
    const first = segments[0] ?? { x: 0, perBeat: BPW_NATURAL, beats: dur }
    const w = Math.max(4, segments.reduce((a, s) => a + s.beats * s.perBeat, 0))
    // 数字中心（adj44）：
    //  增时线/附点音符锚定第 1 拍段中点（"-" 各占一拍、附点在其后）；
    //  其余音符（跨拍纯音符/连音组音符）居中于整个时值段（避免跨拍段偏移）
    const centerOnFirst = t.augmentCount > 0 || t.dots > 0
    // adj314：多声部空间优先——数字锚定**段起点**（严格同拍对齐），不做本体居中。
    //  诊断：段起点(segStart)在各声部同一拍已对齐；若按本体居中在各自时值段内偏移，
    //  则各声部同拍时值段长短不同 → 数字视觉错位。故多声部统一数字=段起点，保证纵向对齐。
    let nx: number
    let noteW: number
    let noteRightX: number
    /**
     * adj732：本音符**最左墨迹**（= 数字左缘 − 左伸量）。两条布局路径各自算：
     *  · 空间优先：`ownLead`（`space.accW + space.leftExt + 滑音宽`）；
     *  · 时值优先：`leftInkTime`（变音角标 + 前倚音组 + 滑音）。
     * 播放色块右界要用它夹住"前一个音的色块"，见 `types.ts` 的 `inkLeftX`。
     */
    let noteInkLeftX: number | undefined
    if (space) {
      /**
       * adj640/adj643（用户报"多声部 + 空间优先：升降符没占宽，压到相邻音符"，截图 `2 3# 4`）：
       * 数字要**右移让开左伸墨迹**，与单声部空间优先同一口径（`digitLeft = blockX + accW + leftExt`）：
       *   · 变音角标 `accW`（画在数字**左侧**，见 render 的 `x − 7s`）；
       *   · 前倚音组 `leftExt`（`[5/]` 向数字左侧排）；
       *   · 滑音记号（`&shy/&xhy`，adj636b 起也画在数字左侧）。
       * 此前这里把数字**直接钉在段起点**（`nx = first.x`）——段宽（`headW`）里虽然含这些左伸量，
       * 但墨迹全在数字左边 ⇒ 溢出到**前一个时值段**，压住相邻音符。
       *
       * 右移量 = `leadInk`（adj643 起由调用方逐音符给出）：本音符左伸量，且当它是**本拍第一个
       * 起步的音符**时取"本拍各声部左伸量的最大值"——多声部同拍必须纵向对齐（adj314），
       * 各声部各挪各的会让"带角标的那一声部"单独右移一小段。
       */
      const ownLead = space.accW + space.leftExt + slideWOf(t, m.noteSize)
      const leadInk = space.leadInk ?? ownLead
      /**
       * adj1361 批 7（宽字体墨迹回灌）：数字锚点 x = 槽起点 + leadInk + 实测左伸 inkDigitLead。
       * 无实测 = 旧位置零变化；有实测时数字墨迹左缘（x − 左伸）落回槽起点 first.x + leadInk，
       * 槽宽 noteBodyW 不变，墨迹不再溢出槽左缘压前一个元素。
       */
      const spaceLead = inkDigitLead(m.noteSize)
      nx = first.x + leadInk + spaceLead
      // adj732：本音最左墨迹 = 数字左缘 − **自己的**左伸量 − 实测左伸（借来的让位量不算，那些位置是空的）
      if (ownLead > 0 || spaceLead > 0) noteInkLeftX = nx - ownLead - spaceLead
      // ★ adj319：noteRightX 累加附点+增时线+hx 显示占宽（照搬单声部 actualW/rightX 计算，
      // 此前多声部 rightX 只含本体宽 → 色块按段滑动时末段 width 用本体宽，且 dot段 x1
      // 小于 dot.x 时附点色块消失）。附点右缘 = 附点圆心 + 圆半径（确保 endX ≥ 附点圆右缘）。
      let displayW = space.noteBodyW
      if (space.hasDot) {
        const dotGapE = DOT_AFTER_DIGIT_GAP(m.noteSize)
        // 附点右缘 = 数字右 + 间隙 + 第一个附点圆心 + 半径；双附点第 i 个圆心在 dotX0 + (i)·2·rDot，
        // 需覆盖最后一个附点圆右 → 加 (t.dots − 1)·2·DOT_R（adj320：双附点作为一个时值元素）
        displayW = Math.max(displayW, space.noteBodyW + dotGapE + space.dotBodyW / 2 + DOT_R + (t.dots - 1) * 2 * DOT_R)
      }
      if (space.augW) displayW += space.augW
      if (space.hxW) displayW += space.hxW
      noteW = displayW
      /**
       * adj643：本体右缘必须把**借来的让位量**（`leadInk − ownLead`，本拍其他声部/其他音符
       * 带来的块级让位）算进去 —— 数字按 `leadInk` 右移了，右缘却仍按段起点起算，
       * 就会短一个"借来量"（`rightX` 偏小 ⇒ 播放色块宽度趋近 0、后一个音符的角标检测不到重叠）。
       * `ownLead` 自己的那份让位量本来就在 `displayW` 里（`space.noteBodyW` 含角标/倚音/滑音），
       * 故右缘 = 段起点 + 让位量 + displayW − 自己的让位量。
       */
      noteRightX = first.x + leadInk + displayW - ownLead
      // adj317：多声部 space 显式附点段位置（圆心 = 数字右缘 + 间隙 + 半附点宽），
      // 避免渲染回退公式 seg0.x + mainDur*perBeat 在 perBeat<本体宽时落在数字内
      if (space.hasDot) {
        const dotGap = DOT_AFTER_DIGIT_GAP(m.noteSize)
        segments.push({
          // adj1361：附点段必须跟着数字锚点（+ leadInk）走，否则同拍带左伸墨迹时附点落回段起点附近
          x: r1(first.x + leadInk + space.noteBodyW + dotGap + space.dotBodyW / 2),
          perBeat: r1(space.dotBodyW / 0.5),
          beats: 0.5,
          el: 'dot',
        })
      }
    } else {
      // adj640：时值优先路径把数字**居中**在自己的时值段里（美观），但左伸墨迹（变音角标 / 前倚音 /
      // 滑音）会让墨迹溢到段外压住前一个元素 ⇒ 居中位置不够靠右时**钳到"左伸量"处**（只在真会压时生效，
      // 无左伸墨迹的音符位置一字不变，既有谱面零影响）。
      const leftInkTime =
        t.kind === 'note'
          ? (t.accidental ? accidentalBodyW(m.noteSize, t.accidental, accInk) : 0) +
            graceInlineW(t, m.noteSize) +
            slideWOf(t, m.noteSize)
          : 0
      /**
       * adj1361 批 7：时值优先路径同一口径——数字锚点整体右移实测左伸 inkDigitLead（无实测=0），
       * 使墨迹左缘仍落回「max(居中位, 段起点+左伸)」这个旧位置；占宽块右界/宽度不变。
       */
      const timeLead = inkDigitLead(m.noteSize)
      nx =
        (Math.max(
          (centerOnFirst ? first.x + first.beats * (first.perBeat / 2) : first.x + w / 2) - 6,
          first.x + leftInkTime,
        ) || 0) + timeLead
      // adj732：本音最左墨迹（时值优先路径同一口径）
      if (leftInkTime > 0 || timeLead > 0) noteInkLeftX = nx - leftInkTime - timeLead
      noteW = w
      noteRightX = nx + w - timeLead
    }
    const id: LayoutId = { page: pageIdx, voice, group: groupIndex, index: noteCounter }
    pages[pageIdx].notes.push({
      id,
      token: t,
      x: r1(nx),
      y: r1(yTop + m.noteSize * 1.1),
      width: r1(noteW),
      rightX: r1(noteRightX),
      // adj732：有左伸墨迹（变音角标/前倚音/滑音）才记最左墨迹（无左伸时与 x 相同，不写）
      ...(noteInkLeftX !== undefined ? { inkLeftX: r1(noteInkLeftX) } : {}),
      duration: dur,
      beatPos,
      barIndex,
      measureIndex,
      segments,
      // adj647：变音角标的几何由**布局**解析并存下来（宿主实测优先）——渲染直接消费，
      // 避免"布局按实测、渲染按常量表"两套账
      ...(t.kind === 'note' && t.accidental
        ? { accidentalGeo: accidentalGeometry(m.noteSize, t.accidental, accInk) }
        : {}),
      audioPitch: toPlayable(t)
        ? pitchToName(t.pitch, t.octaveShift, t.accidental, keyAt)
        : null,
      playable: toPlayable(t),
    })
    lyricMaps.forEach((map, row) => {
      const ch = map.get(slotIndex)
      if (!ch) return
      // 歌词中心对齐音符数字（数字槽宽中心 = nx + NOTE_DIGIT_W/2，adj24）；
      // adj71：附带音符占位宽（歌词字宽 < 槽宽时横向放大自适应）
      // adj629：`lyricRowY` 里已含"上方替谱层"腾出的高度（`curTpExtras` = 当前视觉行）
      pages[pageIdx].lyrics.push({
        id,
        char: ch,
        x: r1(nx + halfDigitW(m.noteSize) - geciSize / 2),
        y: r1(lyricRowY(yTop, m.noteSize, sp, geciSize, row, curTpExtras)),
        line: row, // adj629g：歌词行序号（预览虚线据此选 quci / cici）
        slotW: r1(w),
      })
    })
    noteCounter++
    return dur
  }

  /** 排布一个曲行（bars：每拍宽按行总拍数平均、小节宽=拍数×每拍宽；frag：超长小节按拍数铺满）
   *  refPerBeat：前面曲部行的平均每拍宽（adj199：未撑满行前面有曲部时按小节线对齐，
   *  每小节宽与前面行一致，而非自然宽）；返回该行平均每拍宽（供后续行对齐）。 */
  /**
   * adj435：临时叠加段（`{bz … }` / `{dsb … }`）在**覆盖拍**上的密度需求（按曲行缓存）。
   *
   * 为什么需要：段层与主旋律在包络内**上下重叠**——本质就是一个"多声部块"。多声部块的
   * 占宽规则是**每拍取各声部的最密需求**（`segBeatMap` 的 `minDur`/`extra` →
   * `minNoteW/minDur`，见 `allocatePerBeats`/`singleRulePerBeats` 的 `baseW`）。
   * 此前段层只做"叠加"、不参与行宽分配：主旋律行按**自己的**密度给拍宽，于是段层比主旋律
   * 更密的拍（例 `{bz &zkh 1/ 2// 3// 2 3 4 …}` 第 1 拍有 3 个音，而主旋律同拍只有 1 个音
   * `5`）**拿不到额外宽度** ⇒ 段内 16 分音符被挤到 5px 互相重叠（用户报「音符挤在一起」）。
   * 这里算出段层的"每拍最小时值 + 倚音额外宽"，供主旋律行在拍级需求里取 `min/max` 合并。
   */
  const segBeatNeedsCache = new Map<number, Map<number, { minDur: number; extra: number; sumMin?: number; sumAll?: number }>>()
  const segBeatNeedsOf = (gi: number): Map<number, { minDur: number; extra: number; sumMin?: number; sumAll?: number }> => {
    const hit = segBeatNeedsCache.get(gi)
    if (hit) return hit
    // adj1361（批 6）：段层逐拍需求抽成模块级纯函数，重排断行读的是同一份。
    const grp = result.groups[gi]
    const out = segBeatNeedsOfTokens(grp ? grp.music.tokens : [], m.noteSize, accInk)
    segBeatNeedsCache.set(gi, out)
    return out
  }

  // ============================================================
  // adj625（用户要求）：**方框小节序号**（显示小节计数）
  // ============================================================
  /**
   * 「显示小节计数」打开时，每 `barCountInterval` 个小节，在该小节**左侧小节线下方**画一个
   * 带外框的序号（默认间隔 4 ⇒ 第 4、8、12、16 小节）。
   *
   * 位置口径（用户规范）：
   *  ① 序号在小节**左侧**那根小节线的**底下**，数字与方框都按「**倚音音符**字号 × 3/4」显示（见 `spacing.ts`）；
   *  ② 行首第一个小节通常**不画小节线**（隐藏小节线）⇒ 序号放在隐藏线的位置下（= 行首内容左缘 / 左边距）；
   *  ③ 多声部块：块首那个放在**大括号与音符之间**那条空隙里；行中间的仍画在那根小节线正下方；
   *  ④ 高度一律按**最上面声部**的小节线底缘算（多声部同理）。
   *
   * 编号**全曲连续**（多声部块内每小节只算一次，见下面事件遍历里的 `startBarOfGroup`）。
   * 关闭该选项时**不产生任何锚点**、也不占纵向空间 ⇒ 既有谱面零位移。
   */
  const barNoStep = ((): number => {
    const v = Math.round(config.barCountInterval)
    return Number.isFinite(v) && v >= 1 ? Math.min(v, 99) : 4
  })()
  const showBarNo = config.showBarCount === true
  /** 该小节序号是否要画（间隔为 1 时第 1 小节也画——它就落在全曲起点的隐藏小节线上） */
  const isNumberedBar = (n: number | null): boolean => showBarNo && n !== null && n % barNoStep === 0
  /**
   * adj967b（**用户 2026-10-17 口径**）：「**最后一条小节线的序号方块不显示的哦，后面又没有小节了，
   * 显示个嘛？**」
   *
   * 命中的是**幽灵末小节**：源码末尾多写了一个小节线（`… 4 | |`）或末尾留了一个空小节时，
   * 解析出来的**末尾那些 seg 是空的**（没有音符），却仍被 `barOrdinalsOf` 编上了小节号
   * （那里只把"组首空 seg"判为 `null`）⇒ 行末埋点会给它画一个方框，挂在最后那条线旁。
   * 那种"小节"没有任何内容、后面也没有小节 ⇒ **不画**。
   *
   * 判据写成"**从这一格起、到本组末尾全是空的**"（而不是"必须是最后一个 seg"）：
   * 末尾常见写法不止一种（`… |`、`… | |`、`… | || |`……），凡是"尾部的空段串"一律不算小节。
   * ⚠ 中间真的写了一个空小节（`| |` 夹在中间、后面还有音符）时，它仍是序列里的一格 ⇒ 照旧编号。
   */
  const isGhostTrailingSeg = (segs: BarSeg[], nc: number): boolean =>
    segs.length > 0 && segs.slice(nc).every((s) => s.notes.length === 0)
  /**
   * adj970/adj1008：**序号方框为"线下方文本记号"让位的候选量**。
   *
   * adj1008（**用户 2026-10-21 最终口径**）：「如果会压到歌词就放左边，否则放下边」。
   *
   * 这里**不再当场二选一**：同时给出两个候选 —— `yDrop`（下移让到记号墨迹之下）与
   * `xShift`（左移让开记号）。真正的选择放到 `layoutScore` 末尾的**歌词后处理**：
   * 拿**这一格下面实际的歌词墨迹**判，下移会压歌词才用左移，否则一律下移。
   *
   * 为什么不能在这里判：旧口径用的是"整行第一行歌词"的 y（`barNumberMaxTop`），
   * 行里**别处有歌词、这一格空着**时也会被判成"会压歌词"⇒ 用户截图那种"下面明明没有歌词
   * 却放到左边"就是这么来的。
   */
  const barNumberAvoid = (
    n: number,
    yBarBottom: number,
    marks: readonly string[] | undefined,
  ): { yDrop?: number; xShift?: number } => {
    if (!hasBarDownMark(marks)) return {}
    const ink = barDownMarkInk(yBarBottom, m.noteSize)
    const top = yBarBottom + BAR_NUMBER_BOTTOM_GAP
    const need = ink.bottom + LAYER_GAP - top
    if (need <= 0) return {}
    const shift = barDownMarkSpan(marks, m.noteSize) / 2 + barNumberBoxW(n, m.noteSize) / 2 + LAYER_GAP
    // 两个候选都产出；由 `layoutScore` 末尾按实际歌词二选一（见 `resolveBarNumberAvoid`）
    return { yDrop: r1(need), xShift: r1(shift) }
  }

  /**
   * 记一条序号锚点（渲染层据此画「数字 + 外框」）；`pageIdx` 缺省 = 当前页（adj967 起允许跨页）
   *
   * adj970：`avoid` = 为"线下方文本记号"让位的量（`yDrop` 往下 / `xShift` 往左；都没有就不产出）。
   * adj1008：两个量**同时**产出候选，`layoutScore` 末尾按实际歌词二选一（见 `resolveBarNumberAvoid`）。
   * ⚠ `yBarBottom` 仍是**线底缘**、`x` 仍是**线位**（口径都不变，`adj906`/`adj967` 那两条断言照旧成立）；
   * 让位量单独记，渲染端与 `inkBox` 各自加一次（同源）。
   */
  const pushBarNumber = (
    n: number,
    x: number,
    yBarBottom: number,
    voice: number,
    group: number,
    pageIdx = pageIndex,
    avoid: { yDrop?: number; xShift?: number } = {},
  ): void => {
    pages[pageIdx].barNumbers.push({
      n,
      x: r1(x),
      yBarBottom: r1(yBarBottom),
      voice,
      group,
      ...(avoid.yDrop !== undefined ? { yDrop: avoid.yDrop } : {}),
      ...(avoid.xShift !== undefined ? { xShift: avoid.xShift } : {}),
    })
  }
  /**
   * adj967（**用户 2026-10-17 口径**）：**序号落在行首时，把方框挪到上一行的"行末小节线"处**。
   *
   * 用户原话：「小节序号方块如果是在行首，是不是可以改放到上一行行末的小节线处，
   * 两处实际都指向同一个小节，且**行末固定有小节线**，会更直观」。
   *
   * 为什么对：断行只发生在**小节线**上 ⇒ 行首那条"隐藏小节线"（不画的）与上一行行末那条"真线"
   * 是**同一条**边界、同一个小节；挂在有线的那一侧可读得多（行首那一侧上面什么都没有，容易被读成
   * 上一行的行尾或页面装饰）。实测（夹具：4 小节/行、间隔 3）：`n=9` 原先挂在 `x=50`（= 左边距，
   * 无线），而它标注的小节左边界正是上一行那条画出来的线 `x=544.3`。
   *
   * 用户同时拍了两条边界（2026-10-17）：
   *  ① **跨页也挪**（"上一行"在上一页时，序号仍放到上一页那行的行末线下）⇒ 所以这里带 `page`；
   *  ② 上一行行末那条线即使是**纯跳房子起点**（`|[` 那种不画竖线的线）也**照旧挂在那里**（不特判）。
   * 兜底：**没有上一行**（整份谱的第一行）时仍挂行首（= 左边距），与旧行为一致。
   *
   * ⚠ **不要按 group 拦"跨曲部"**（我自己试过一版，量出来是错的）：本项目里**每条 `Q:` 行就是一个
   * group**，多行谱的每个 `Q:` 行都算"另一个 group" ⇒ 按 group 拦会把绝大多数谱（含示例 `茉莉花`）
   * 的主功能整个挡掉（实测 `n=9` 又回到行首）。行与行在纸面上是连着的，**"上一行"就是上一行**。
   */
  const pushRowStartBarNumber = (
    n: number,
    yBarBottom: number,
    voice: number,
    group: number,
    prevEnd: { x: number; y: number; page: number; marks?: readonly string[] } | null,
  ): void => {
    // adj970：挂到上一行行末线时，那根线上若有 `&ds` 一类记号，方框同样要错开
    // （`marks` 与"那一行允许的方框顶上限"都在锚点里带过来了，见 `prevRowEndLine`）
    if (prevEnd) pushBarNumber(n, prevEnd.x, prevEnd.y, voice, group, prevEnd.page, barNumberAvoid(n, prevEnd.y, prevEnd.marks))
    else pushBarNumber(n, config.margin_left, yBarBottom, voice, group)
  }
  /**
   * 组内每个 seg 的**全曲小节序号**（1 起）——`null` = 组首空 seg（那是**行首小节线**、不是小节）。
   * `splitBars` 把每小节的"收尾小节线"放在该 seg 的 `bar` 上，故 seg i 的**左侧小节线**
   * 就是 seg i−1 的 `bar`（行首那根则通常是隐藏的）。
   */
  const barOrdinalsOf = (segs: BarSeg[], startBar: number): (number | null)[] => {
    let n = startBar
    return segs.map((s, i) => (i === 0 && s.notes.length === 0 ? null : n++))
  }
  /** 本行第一个「算作小节」的 seg 下标（跳过组首空 seg；整行都不是小节时返回 `range.end`） */
  const firstCountedSeg = (ord: (number | null)[], range: { start: number; end: number }): number => {
    for (let b = range.start; b < range.end; b++) if (ord[b] !== null) return b
    return range.end
  }
  /** 从 seg b 往后第一个「算作小节」的 seg 下标（超出 row.end 视为不在本行） */
  const nextCountedSeg = (ord: (number | null)[], b: number, end: number): number => {
    for (let c = b + 1; c < end; c++) if (ord[c] !== null) return c
    return end
  }

  const placeMusicRow = (
    segs: BarSeg[],
    row: LayoutRow,
    groupIndex: number,
    voice: number,
    yTop: number,
    lyricMaps: Map<number, LyricChar>[],
    geciSize: number,
    sp: Spacing,
    slotStart: number,
    refPerBeat?: number,
    /**
     * adj940（用户裁定）：**上一行各小节的小节线实位**（绝对 x，按行内相对小节下标）——
     * 时值优先这一路原来只有"参考每拍宽"（`adj199`），小节数/拍数一不同就必然错开；
     * 现在与空间优先同一口径：有实位就按**小节序号**对齐（见下面 `adj940` 那一段）。
     */
    refLineX?: (number | undefined)[],
    /**
     * adj421：**整份谱只有一行**（本曲部只有这一行**且整份谱只有一个排版单元**）——
     * 小节数 < align_min_bars 时按槽预分整行占宽（`adj935` 收窄了它的含义，见 `placeGroup`）。
     */
    singleRowOfScore = false,
    /**
     * adj925（用户裁定）+ adj935（**收窄**）：本行是**整份谱的最后一行** —— 只有末行才看
     * `align_min_bars` 阈值，非末行一律两端对齐撑满（见下方 `stretch`）。
     */
    isLastRowOfScore = false,
    /** adj625：组内每个 seg 的全曲小节序号（见 `barOrdinalsOf`；不传 = 不画小节序号） */
    ord: (number | null)[] = [],
    /** adj1323：组内每个 seg 的**真实小节序号**（0 起；组首空 seg = -1） */
    measureIndexOfSeg: number[] = [],
  ): number | undefined => {
    const page = pages[pageIndex]
    // adj627：本组"每小节生效调号"（`"d:..."` 临时转调之后的小节用新调）
    const keysAt = effectiveKeysByGroup(groupIndex, segs)
    // 小节线高度（adj50/69）：与音符数字等高（墨迹高 ≈0.8em，上沿基线-0.8×字号、下沿基线+0.5×s）
    // 再向上延伸 4px×s、向下延伸 4px×s → 基线-18.4×s .. 基线+4.5×s（随曲部字号缩放）
    const barNoteY = yTop + m.noteSize * 1.1
    const bs = noteScaleOf(m.noteSize)
    const yTopBar = r1(barNoteY - 18.4 * bs)
    const yBottomBar = r1(barNoteY + 4.5 * bs)
    // adj967：本行开始 —— 先把"上一行的行末小节线"取下来（本行**行首**的序号要挂到它下面），
    // 并把槽位腾空（本行结束时写下自己的行末线；碎片行不写 ⇒ 再下一行自动退回行首）
    const prevEndLine = prevRowEndLine
    prevRowEndLine = null
    let x = config.margin_left
    let slotIndex = slotStart
    // adj393：渐强/渐弱改为「行级事件流 + 共用解析」（layout/hairpins.ts）——
    // 与空间优先路径同一套语义；noteCenters 相应改为**行级**（此前每小节重置）
    const dynEvents: DynEvent[] = []
    // adj394：每个音符的停靠点——center = 数字槽中心（起点/普通终点）；
    // end = 该音符末时值元素（增时线/附点）右缘，供「`!` 写在 `-`/`.` 之后」时定位
    const dynAnchors: NoteAnchors[] = []
    const dynFallbackX = x + BAR_PAD
    const dynY = yTop + m.noteSize * 0.3 - (LAYER_GAP + DYN_HALF_H + SLUR_W / 2) * bs
    const finishDyn = (rowEndX: number) => {
      // adj393：未写 `!` 时收尾于行尾——行尾游标可能小于末音符中心（拍级路径的撑满/自然宽行），
      // 取二者较大值，避免产出反向（起止颠倒）的头发夹
      const endX = Math.max(rowEndX, dynAnchors[dynAnchors.length - 1]?.end ?? rowEndX)
      for (const s of resolveHairpins(dynEvents, (i) => dynAnchors[i], dynFallbackX, endX)) {
        page.dynamics.push({ x1: r1(s.x1), x2: r1(s.x2), y: r1(dynY), type: s.type, plus: s.plus })
      }
      dynEvents.length = 0 // 解析后清空：该函数在 frag 分支与行尾两处都可能被调用
    }

    if (row.kind === 'frag') {
      // 超长小节碎片行：拍级每拍宽（adj35）
      const seg = segs[row.segIdx]
      // adj625：超长小节被拆成多行时，**只有第一片**才算"这个行首就是该小节的开头"——
      // 序号（若轮到它）落在它的左侧小节线位置，后续碎片行不再重复画。
      // adj967：那条"左侧小节线"若是上一行的行末线（有线）就挂到它下面，否则才退到隐藏线（左边距）。
      if (row.noteStart === 0 && isNumberedBar(ord[row.segIdx])) {
        pushRowStartBarNumber(ord[row.segIdx] as number, yBottomBar, voice, groupIndex, prevEndLine)
      }
      const slice = { notes: seg.notes.slice(row.noteStart, row.noteEnd), bar: null }
      const beatsInfo: { dur: number; minDur: number; extra: number }[] = []
      let fgBeat = 0
      for (const t of slice.notes) {
        if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
          const dur = tokenDuration(t)
          let pos = fgBeat
          let rem = dur
          while (rem > 1e-9) {
            const nearInt = Math.abs(pos - Math.round(pos)) < 1e-3
            const p = nearInt ? Math.round(pos) : Math.floor(pos + 1e-9)
            while (beatsInfo.length <= p) beatsInfo.push({ dur: 0, minDur: Infinity, extra: 0 })
            const piece = Math.min(rem, (nearInt ? Math.round(pos) : Math.floor(pos + 1e-9)) + 1 - pos)
            beatsInfo[p].dur += piece
            beatsInfo[p].minDur = Math.min(beatsInfo[p].minDur, piece)
            pos += piece
            rem -= piece
          }
          // adj106：倚音占位记到音符起始拍（该拍分配更宽，避免倚音与相邻音符重叠）
          // 2027-01-01：节奏音 X 的右伸（rhythmOverhang）同样记入起始拍
          if (t.kind === 'note' || t.kind === 'rhythm') {
            const p0 = Math.floor(fgBeat + 1e-9)
            if (beatsInfo[p0]) beatsInfo[p0].extra = Math.max(beatsInfo[p0].extra, durationNoteExtraW(t, m.noteSize, accInk))
          }
          fgBeat += dur
        }
      }
      // adj64：非时值元素（括号）占位先扣除再分摊（超长小节碎片行同规则）；adj294：括号为独立 token
      let fragBracket = 0
      for (const t of slice.notes) {
        if (t.kind === 'bracket') fragBracket += markBodyW(t.code, m.noteSize)
      }
      const perBeats = allocatePerBeats(beatsInfo, availW - BAR_PAD * 2 - noteGapOf(beatsInfo.length) - fragBracket, m.noteSize)
      // 段列表（adj36：附点段用基础拍每拍宽）
      const fragSegs: { p: number; piece: number; perBeat: number; note: Extract<MusicToken, { kind: 'note' | 'rest' | 'rhythm' }>; notePos: number }[] = []
      let fgB = 0
      for (const t of slice.notes) {
        if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
          const dur = tokenDuration(t)
          const notePos = fgB
          let pos = fgB
          let rem = dur
          while (rem > 1e-9) {
            const nearInt = Math.abs(pos - Math.round(pos)) < 1e-3
            const p = nearInt ? Math.round(pos) : Math.floor(pos + 1e-9)
            const piece = Math.min(rem, (nearInt ? Math.round(pos) : Math.floor(pos + 1e-9)) + 1 - pos)
            fragSegs.push({
              p,
              piece,
              // adj85：附点段用所在拍 perBeat（原用音符起始拍，段宽与拍宽不一致 → 行尾留白）
              perBeat: perBeats[p],
              note: t,
              notePos,
            })
            pos += piece
            rem -= piece
          }
          fgB += dur
        }
      }
      const beatW: number[] = new Array(beatsInfo.length).fill(0)
      for (const fs of fragSegs) beatW[fs.p] += fs.piece * fs.perBeat
      const beatStart: number[] = []
      let fAcc = 0
      for (let p = 0; p < beatsInfo.length; p++) {
        beatStart.push(fAcc)
        fAcc += beatW[p]
      }
      // 渲染（逐音符聚合段，段起点逐段累计拍内偏移；拍与拍 8px，adj38）
      let curP = -1
      let offInBeat = 0
      let fIdx = 0
      // adj294：&zkh/&ykh 为独立 bracket token——碎片行同规则：源码顺序推进、占位让位
      const fragNotes = slice.notes
      let fragTokIdx = 0
      let fragLastRight = 0
      let fragBracketAcc = 0
      while (fIdx < fragSegs.length) {
        const rs = fragSegs[fIdx]
        // 推进源码游标到本音符：途中 bracket 收集待渲染（占位让位计入 xOff）
        const pendFrag: Extract<MusicToken, { kind: 'bracket' }>[] = []
        while (fragTokIdx < fragNotes.length && fragNotes[fragTokIdx] !== rs.note) {
          const tk = fragNotes[fragTokIdx]
          if (tk.kind === 'bracket') {
            pendFrag.push(tk)
            fragBracketAcc += markBodyW(tk.code, m.noteSize)
          }
          fragTokIdx++
        }
        const xOff = fragBracketAcc
        const segments: { x: number; perBeat: number; beats: number }[] = []
        while (fIdx < fragSegs.length && fragSegs[fIdx].notePos === rs.notePos) {
          const s = fragSegs[fIdx]
          if (s.p !== curP) {
            curP = s.p
            offInBeat = 0
          }
          // adj75：跨拍段逐段累计拍间距（单音符 6--- 内部也有拍间距，与多音符行一致）
          segments.push({ x: x + BAR_PAD + beatStart[s.p] + offInBeat + s.p * NOTE_GAP + xOff, perBeat: s.perBeat, beats: s.piece })
          offInBeat += s.piece * s.perBeat
          fIdx++
        }
        placeNoteAt(rs.note, segments, yTop, pageIndex, groupIndex, voice, slotIndex, lyricMaps, geciSize, sp, rs.notePos, 0, measureIndexOfSeg[row.segIdx] ?? 0, undefined, keysAt[row.segIdx] ?? keySemitone)
        const fragPlacedX = pages[pageIndex].notes[pages[pageIndex].notes.length - 1].x
        fragLastRight = pages[pageIndex].notes[pages[pageIndex].notes.length - 1].rightX ?? 0
        // adj294：渲染本音符源码之前的 bracket（紧贴本音符左缘，从远到近排列）
        for (let pi = 0; pi < pendFrag.length; pi++) {
          const bk = pendFrag[pi]
          const bw = markBodyW(bk.code, m.noteSize)
          page.brackets.push({
            code: bk.code,
            dir: bk.dir,
            x: r1(fragPlacedX + bw / 2 - (pendFrag.length - pi) * bw),
            yTop: r1(yTop + m.noteSize * 0.7),
            width: r1(bw),
            voice,
            group: groupIndex,
          })
        }
        slotIndex++
      }
      // adj294：碎片行末残留 bracket——紧贴上一元素右端放置
      while (fragTokIdx < fragNotes.length) {
        const tk = fragNotes[fragTokIdx]
        if (tk.kind === 'bracket') {
          const bw = markBodyW(tk.code, m.noteSize)
          page.brackets.push({
            code: tk.code,
            dir: tk.dir,
            x: r1(fragLastRight + bw / 2),
            yTop: r1(yTop + m.noteSize * 0.7),
            width: r1(bw),
            voice,
            group: groupIndex,
          })
          fragBracketAcc += bw
        }
        fragTokIdx++
      }
      finishDyn(x + BAR_PAD + (beatStart[beatsInfo.length - 1] ?? 0) + (beatW[beatsInfo.length - 1] ?? 0))
      return undefined // frag 行不参与小节线对齐参考
    }

    // bars 行（adj35 拍级每拍宽）：
    //  ① 正常拍平均分布（剩余宽 / 正常拍总时值）
    //  ② 拍内音符最小间距 1px（need = max(14, 12.16/拍内最小时值)）
    //  ③ 超拍挤占其它正常拍空间，正常拍再平均调整
    const leadingEmpty = row.start < row.end && segs[row.start].notes.length === 0 ? 1 : 0
    /**
     * adj967d（**用户口径**："**统一**将放在行首的序号放在上一行的行末" —— 用户实测里还留在行首的那一档）：
     * 本行第一个"算作小节"的 seg。行内埋点用它判断"要标的那一格是不是**行首那一格**"：
     * 典型写法是 Q 行**以小节线开头**（`Q: |/&hs 2' …`、`Q: | 1 2 …`）⇒ 解析出一个"行首空 seg"，
     * 于是行首埋点（要求 `fc === row.start`）**不触发**，序号改由**行内埋点**挂在行首那条线上。
     * 若不特判，它会一直留在行首（= 左边距）——正是用户截图里那个"行首还有序号"。
     */
    const fcRow = firstCountedSeg(ord, row)
    // adj625：**行首那个序号**——行首小节线通常不画（隐藏小节线），序号就放在它的位置下（= 左边距）。
    // 只有「本行第一个算作小节的 seg」正好落在行首时才在此埋点；若它在本行靠后，
    // 说明其左侧小节线是**上一小节的收尾线**（在行内），由那边的埋点负责。
    // adj967（用户口径）：**能挪就挪** —— 上一行行末那条线就是这一小节的左边界（有线可依），
    // 所以行首这一档改成挂在它下面；只有确实没有上一行时才留在行首的隐藏线位置。
    {
      const fc = firstCountedSeg(ord, row)
      if (fc === row.start && isNumberedBar(ord[fc])) {
        pushRowStartBarNumber(ord[fc] as number, yBottomBar, voice, groupIndex, prevEndLine)
      }
    }
    // adj47：跨行跳房子起点——上一行末的 voltaStart 小节线改画在本行行首
    // （断行发生在 [ 起点小节线后时，线若留在行尾会溢出右边界且跳房子跨行反向）
    const leadVoltaBar =
      row.start > 0 && !leadingEmpty && segs[row.start - 1].bar?.voltaStart
        ? segs[row.start - 1].bar
        : null
    // 行首小节线占位：非普通 |、非 |/ 的行首线（|: || :|: |* 等）预留 线宽 + 右侧 4px 间距
    const leadBar = leadingEmpty === 1 ? segs[row.start].bar : leadVoltaBar
    /**
     * adj1324：行首裸起备注 `"p:5/4"` / `"d:1=D"` 也要占宽。
     * 之前 `|/` 直接返回 0，行首隐藏线上的拍号/转调会压到第一音。
     */
    const leadAnnotationW =
      leadBar?.comment !== undefined ? (meterGapRight(leadBar.comment, m.noteSize) ?? 0) : 0
    const leadPad =
      (leadBar && !leadBar.voltaOnly && leadBar.type !== '|' && leadBar.type !== '|/' ? barlineTotalW(leadBar.type) + 4 : 0) +
      leadAnnotationW
    // 行预算：每对相邻内容小节之间按该小节线上类型占位（|/ 不占位）
    let barGaps = 0
    {
      let prevBar = -1
      for (let b = row.start; b < row.end; b++) {
        if (leadingEmpty === 1 && b === row.start) continue
        if (prevBar >= 0) {
          barGaps += durationBarSpace(segs, prevBar, m.noteSize, config.bar_gap)
        }
        prevBar = b
      }
    }
    const trailMeterGap = rowTrailMeterGap(segs, row.start, row.end, m.noteSize)
    const pads =
      BAR_PAD * 2 + barGaps + leadPad + barTrailPad(segs, row.start, row.end, m.noteSize, config.bar_gap) + trailMeterGap

    // 行内拍序列（跨小节连续拍；行首空 seg 不占拍）
    const beatsInfo: { dur: number; minDur: number; extra: number }[] = []
    /** adj421：每个小节占用的拍区间 [start, end)（供「按槽预分占宽」逐小节摊开用） */
    const barBeatStart: number[] = []
    const barBeatEnd: number[] = []
    let gBeat = 0
    // adj435：本行起始的**曲行全局拍**（`gBeat` 是行内计数，段层包络拍位是曲行全局的）
    let rowBeatBase = 0
    for (let b = 0; b < row.start; b++) {
      for (const t of segs[b]?.notes ?? []) {
        if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') rowBeatBase += tokenDuration(t)
      }
    }
    /** adj435：本曲行的段层拍需求（重叠区按多声部方式取"两层更密"的需求） */
    const segNeedsOfRow = segBeatNeedsOf(groupIndex)
    for (let b = row.start; b < row.end; b++) {
      const seg = segs[b]
      const isEmptyLead = leadingEmpty === 1 && b === row.start
      if (isEmptyLead) continue
      barBeatStart[b] = beatsInfo.length
      for (const t of seg.notes) {
        if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
          const dur = tokenDuration(t)
          let pos = gBeat
          let rem = dur
          while (rem > 1e-9) {
            // adj217/218：近整数归整——tupletDur 浮点累加（4.9999…）误判拍边界时归并
            const nearInt = Math.abs(pos - Math.round(pos)) < 1e-3
            const p = nearInt ? Math.round(pos) : Math.floor(pos + 1e-9)
            while (beatsInfo.length <= p) beatsInfo.push({ dur: 0, minDur: Infinity, extra: 0 })
            const piece = Math.min(rem, (nearInt ? Math.round(pos) : Math.floor(pos + 1e-9)) + 1 - pos)
            beatsInfo[p].dur += piece
            beatsInfo[p].minDur = Math.min(beatsInfo[p].minDur, piece)
            // adj435：**重叠区按多声部方式算占宽**——该拍若被临时叠加段覆盖，且段层在同一拍
            // 更密（minDur 更小），则拍宽按**段层**的最小时值给（`minNoteW/minDur` 更大）。
            // 于是段内 `1/ 2// 3//` 那种"一拍三个音"能拿到足够宽度，不再互相重叠。
            const segNeed = segNeedsOfRow.get(rowBeatBase + p)
            if (segNeed && segNeed.minDur < beatsInfo[p].minDur) beatsInfo[p].minDur = segNeed.minDur
            pos += piece
            rem -= piece
          }
          // adj106：倚音占位记到音符起始拍（该拍分配更宽，避免倚音与相邻音符重叠）
          // 2027-01-01：节奏音 X 的右伸（rhythmOverhang）同样记入起始拍
          if (t.kind === 'note' || t.kind === 'rhythm') {
            const p0 = Math.floor(gBeat + 1e-9)
            if (beatsInfo[p0]) {
              beatsInfo[p0].extra = Math.max(beatsInfo[p0].extra, durationNoteExtraW(t, m.noteSize, accInk))
              // adj435：段层同拍的倚音额外宽同样取 max（与 minDur 同一套"取更密"规则）
              const segNeed0 = segNeedsOfRow.get(rowBeatBase + p0)
              if (segNeed0) beatsInfo[p0].extra = Math.max(beatsInfo[p0].extra, segNeed0.extra)
            }
          }
          gBeat += dur
        }
      }
      barBeatEnd[b] = beatsInfo.length
    }
    // 拍间距预算（adj38：拍与拍 8px）
    const noteGap = noteGapOf(beatsInfo.length)
    // adj64：非时值元素（&zkh/&ykh 括号）占位宽先扣除，剩余宽才按比例分摊给带时值元素
    // adj294：括号为独立 token，按 token 计数（不再依附音符 symbols）
    let bracketPadTotal = 0
    for (let b = row.start; b < row.end; b++) {
      const seg = segs[b]
      if (leadingEmpty === 1 && b === row.start) continue
      for (const t of seg.notes) {
        // adj1361（用户口径）：括号是固定项，先从行宽里扣掉“真实墨迹宽 + 最小间隙”，
        // 不能再用固定 BRACKET_PAD 占位；否则剩余宽分给音符后，末尾 &ykh 会顶到小节线。
    // adj1361：独立括号夹在前后两项之间，占位须含**两侧**最小间隙（墨迹宽 + 2×INK_GAP），
    // 否则它只让出自身宽 + 一侧间隙，前一项到括号的净距会退化成音符间距（16 分时仅 1.84px）。
    if (t.kind === 'bracket') bracketPadTotal += markBodyW(t.code, m.noteSize) + 2 * INK_GAP
      }
    }
    // adj198：≤3 小节的行不分散对齐（自然宽、行尾留白）；
    // adj205：>3 小节一律撑满两端对齐（**含最后一行**——此前最后一行即使
    // 5 小节也不撑满，违反「≤3 才自然宽」规则）
    // adj297：阈值可配置——行小节数 < align_min_bars（默认 4）自然对齐，≥ 则撑满
    // adj925（**用户裁定**）：`align_min_bars` **只对末行生效** ——
    //   · **非末行** ⇒ **一律两端对齐（撑满）**，哪怕这一行只有 1 小节；
    //   · **末行** ⇒ 才按阈值判：小节数 ≥ 该值撑满、< 该值自然对齐（行尾留白）。
    // adj935（**用户裁定**，末行口径**收窄**）：**"末行" = 整份谱的最后一行**，仅此一条 ——
    //   用户原话「**除了整份谱的最后一行，其它行一律撑满（两端对齐）**」。
    //   `adj925` 时曾把 `singleRowGroup`（本曲部只有一行）也算末行（依据用户追加裁定
    //   「单行曲部本身也是末行呀」），那会让"**多行谱里某段只有一行**"**被误判成末行** ⇒
    //   小节数 < 阈值就不撑满（实测留白 113~128px），与"其它行一律撑满"直接冲突 ⇒ 本轮**去掉**它。
    //   整份谱只有一行时那一行**天然就是最后一行**（`isLastRowOfScore` 已为真）⇒ 本来就不需要它。
    //   `singleRowOfScore`（= 本曲部只有一行**且整份谱只有一个排版单元**）现在只管一件事：
    //   `adj421`「单行曲部按阈值预分槽」的生效范围（见下面那一段）。
    // adj199：未撑满行前面有曲部（refPerBeat 提供）时，按小节线对齐——
    // 每拍宽直接取参考行平均每拍宽（不加 BPW_NATURAL 下限：撑满行每拍宽可小于自然宽，
    // 抬升会破坏小节线对齐），使各小节宽与前面行一致（纵向小节线对齐）
    const barCount = row.end - row.start - leadingEmpty
    const isFinalRow = isLastRowOfScore
    const stretch = !isFinalRow || barCount >= config.align_min_bars
    /**
     * adj211 的「行末以 `||` 结束且 ≤3 小节 ⇒ 不参与对齐」豁免 **已删除**（用户裁定）。
     *
     * 旧理由（"终止线行音乐已结束、不必纵向对齐"）站不住：末行本来就是"自然宽 + 对齐上一行"，
     * 一条终止线不该把它排除在外——用户看到的"末行没对上"里就有一条是这个豁免造的。
     * 现在**所有**自然宽行都按小节序号对齐上一行（见下面 `adj940` 那一段），与行末是什么线无关。
     */
    /** 本行"每拍宽"的可分配预算（与下面 `singleRulePerBeats` 同一个入参口径） */
    const beatBudget = availW - pads - noteGap - bracketPadTotal
    /**
     * adj925（**越界是硬约束** —— 与 `adj601` 在多声部那一侧的取舍同一口径，也与上面空间优先
     * `adj355` 的闸门对称）："按参考行每拍宽对齐"（adj199）**只会加宽**；本轮口径把非末行一律撑满后，
     * 参考行的每拍宽变大 ⇒ "本行拍数比上一行多"时会把整行推出右界。
     * 故先试算 `参考每拍宽 × 本行拍数`：超过预算就**放弃对齐**、退回自然宽（`singleRulePerBeats(..., false)`），
     * 而不是硬按参考宽画到纸外。
     * adj940：这条"参考每拍宽"只在**拿不到线位**时兜底（有 `refLineX` 时按小节序号对齐，见下）。
     */
    const refFits = refPerBeat !== undefined && refPerBeat * beatsInfo.length <= beatBudget + 0.01
    const perBeats =
      !stretch && refLineX === undefined && refPerBeat !== undefined && refFits
        ? beatsInfo.map(() => refPerBeat)
        : singleRulePerBeats(beatsInfo, beatBudget, m.noteSize, stretch)

    // adj421（用户规则，与空间优先同规则）：**整份谱只有一行**且小节数 < align_min_bars 时，
    // 整行占宽按 align_min_bars 个小节预分（槽宽 = availW / align_min_bars），
    // 每小节领一个槽、槽内按拍宽比例摊开；若某小节本体（各拍宽 + 拍间距）已超过槽内容宽，
    // 则该小节保持自然宽（不压缩、允许越出槽）。行首空小节（多声部填充）不参与。
    // adj935（用户裁定）：生效范围**收窄成"整份谱只有一行"**（`singleRowOfScore`，见 `placeGroup`）——
    //   多行谱里"某段只有一行"现在是**非末行**（一律撑满）⇒ 门上的 `!stretch` 恒为假、门自动关掉；
    //   整份谱只有一行时它天然是末行（`isLastRowOfScore`）、`!stretch` 蕴含"小节数 < 阈值"
    //   ⇒ **本段代码一个字没改**，改的只是喂进来的 `singleRowOfScore` 的含义。
    if (singleRowOfScore && !stretch && leadingEmpty === 0 && barCount >= 1) {
      const slotOuter = (availW - trailMeterGap) / config.align_min_bars
      for (let b = row.start; b < row.end; b++) {
        const p0 = barBeatStart[b]
        const p1 = (barBeatEnd[b] ?? p0) - 1
        if (p0 === undefined || p1 < p0) continue
        const beats = beatsInfo.slice(p0, p1 + 1)
        const natPB = singleRulePerBeats(beats, 0, m.noteSize, false)
        const bodyW = natPB.reduce((a, w, k) => a + w * beats[k].dur, 0)
        const gapW = Math.max(0, beats.length - 1) * NOTE_GAP
        if (bodyW <= 0 || bodyW + gapW >= slotOuter) continue // 本体占满/超出槽 → 自然宽
        // 槽内容宽 = 槽宽 − 该小节的小节线占位（末小节只有行尾 BAR_PAD）− 行首 BAR_PAD
        const barSpace =
          b < row.end - 1
            ? barlineSpace(config.bar_gap, segs[b].bar?.type, segs[b].bar?.comment, m.noteSize)
            : BAR_PAD
        const slotInner = slotOuter - barSpace - (b === row.start ? BAR_PAD : 0) - gapW
        if (slotInner <= bodyW) continue // 槽内容宽不足 → 自然宽
        const scale = slotInner / bodyW
        for (let p = p0; p <= p1; p++) perBeats[p] = (perBeats[p] ?? 0) * scale
      }
    }

    /**
     * adj940（**用户裁定**）：时值优先这一路也改成**按小节序号对齐上一行的小节线实位**。
     *
     * 线位公式（与下面放置处同一份量，逐项对齐 `lineX0` / `x +=`）：
     *   `line_b = xx_b + BAR_PAD + w_b + barSpace_b/2 + E_b × NOTE_GAP`
     *   `xx_{b+1} = xx_b + w_b + barSpace_b`（末小节不再推进；行首空 seg 只推进 `leadPad`、线贴 `xx`）
     * 其中 `w_b` = 本小节各拍宽之和（时值优先路径的小节宽就是这么来的），`E_b` = 本小节为止的
     * 累计拍数（放置时每段加 `所在拍 × NOTE_GAP`，所以小节线前的净距就是 `E_b × NOTE_GAP`）。
     *
     * 于是给定目标线位就能**反解** `w_b`；多出来的宽按时值比例摊进该小节的每拍
     * （`perBeats[p] += extra × 本拍在本小节内的重叠量 / Σ 重叠量²` —— 整拍小节退化成"按时值比例"，
     * 半拍起小节也能**精确**补足 `w_b` 的增量）。
     *
     * 口径与空间优先**同一套**（前 k−1 根精确重合、末根贴右内容界、越界闸门保留、
     * 不依赖任何 `# jps-config` 键），只差一处：**时值优先可以适度压缩**。
     *
     * 为什么这一路允许压缩：它的"自然每拍宽"里本来就带**间距**下限（`BPW_NATURAL` / `minNoteW`），
     * 旧 `adj199`（"每拍宽取参考行平均每拍宽"）一直就是压缩着对齐的；而空间优先那一侧的"自然宽"
     * 是**墨迹本体之和**（音符紧挨着排），压下去音符本体就会重叠 ⇒ 只能加宽。
     * 压缩的地板取该拍的**墨迹最小需求** `minNoteW/minDur`（低于它才会真重叠），
     * 地板夹住时线位到不了目标，后面的小节按**绝对目标**重新锚定（不累积漂移）。
     */
    if (!stretch && refLineX) {
      const naturalPB = perBeats.slice()
      /** 每拍的"墨迹最小需求"（压缩地板：低于它音符本体就会重叠） */
      const floorPB = beatsInfo.map((e) => (e.minDur > 0 ? minNoteW(m.noteSize, e.extra ?? 0) / e.minDur : 0))
      const rightContentX = page.width - config.margin_right
      let xx = config.margin_left
      let beatAcc = 0
      for (let b = row.start; b < row.end; b++) {
        const seg = segs[b]
        const isEmptyLead = leadingEmpty === 1 && b === row.start
        if (isEmptyLead) {
          // 行首空 seg：线贴行内容起点、内容宽 0（放置处就是 `x`），没有可调的宽
          xx += leadPad
          continue
        }
        const sb = segBeats(seg)
        const p0 = Math.max(0, Math.floor(beatAcc + 1e-9))
        const p1 = Math.min(beatsInfo.length - 1, Math.floor(beatAcc + sb - 1e-9))
        /** 本小节内每拍的重叠量（整拍小节 = 1）+ 重叠量平方和（用于精确摊额外宽） */
        const ovs: number[] = []
        let ovSq = 0
        let natW = 0
        for (let p = p0; p <= p1; p++) {
          const ov = Math.max(0, Math.min(p + 1, beatAcc + sb) - Math.max(p, beatAcc))
          ovs.push(ov)
          ovSq += ov * ov
          natW += ov * (perBeats[p] ?? 0)
        }
        const barSpace = barlineSpace(config.bar_gap, seg.bar?.type, seg.bar?.comment, m.noteSize)
        const E = Math.floor(beatAcc + sb)
        const refX = refLineX[b - row.start]
        if (seg.bar && refX !== undefined) {
          const halfW = barlineTotalW(seg.bar.type) / 2
          const meterGapD = meterGapRight(seg.bar.comment, m.noteSize) ?? 0
          // 末小节：贴右内容界（`min` 保住"上一行末线更靠左时照旧精确重合"）
          const aim = b === row.end - 1 ? Math.min(refX, rightContentX - halfW - meterGapD) : refX
          const delta = aim - (xx + BAR_PAD + barSpace / 2 + E * NOTE_GAP) - natW
          if (delta !== 0 && ovSq > 0) {
            for (let k = 0; k < ovs.length; k++) {
              const p = p0 + k
              const base = perBeats[p] ?? 0
              perBeats[p] = Math.max(floorPB[p] ?? 0, base + (delta * ovs[k]) / ovSq)
            }
          }
        }
        // 用**实际**落定的每拍宽推进游标（地板夹住时线位到不了目标，后续小节据此重新锚定）
        let w = 0
        for (let k = 0; k < ovs.length; k++) w += ovs[k] * (perBeats[p0 + k] ?? 0)
        xx += w + (b < row.end - 1 ? barSpace : 0)
        beatAcc += sb
      }
      // 越界闸门（与 `adj925` 同一取舍）：整行右缘超出行可用宽 ⇒ 整体放弃对齐、退回自然宽
      if (xx > config.margin_left + availW + 0.01) for (let p = 0; p < perBeats.length; p++) perBeats[p] = naturalPB[p] ?? 0
    }

    // 段列表（adj36）：附点段（dots 部分）每拍宽 = 音符基础时值拍的 perBeat，
    // 不被所在拍（超拍）放大 —— 附点只占前音符时值的 0.5
    interface RowSegInfo {
      p: number
      piece: number
      perBeat: number
      note: Extract<MusicToken, { kind: 'note' | 'rest' | 'rhythm' }>
      notePos: number
      barIdx: number
      /** 拍间距基准拍（adj44：平均连音组内统一用组起始拍，保证均分） */
      gapOf: number
    }
    const rowSegs: RowSegInfo[] = []
    let gB = 0
    // 平均连音组 (y... 起始拍栈（组内拍间距基准 = 组首拍，adj44）
    const tupletStartStack: number[] = []
    for (let b = row.start; b < row.end; b++) {
      const seg = segs[b]
      if (leadingEmpty === 1 && b === row.start) continue
      for (const t of seg.notes) {
        if (t.kind === 'slur') {
          if (t.dir === 'open' && t.tuplet) tupletStartStack.push(Math.floor(gB))
          else if (t.dir === 'close' && tupletStartStack.length > 0) tupletStartStack.pop()
          continue
        }
        if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
          const dur = tokenDuration(t)
          const notePos = gB
          let pos = gB
          let rem = dur
          while (rem > 1e-9) {
            // adj217/218：近整数归整——tupletDur 浮点累加（4.9999…）误判拍边界时归并；
            // 距整数 <1e-3 视为整数拍边界
            const nearInt = Math.abs(pos - Math.round(pos)) < 1e-3
            const p = nearInt ? Math.round(pos) : Math.floor(pos + 1e-9)
            const piece = Math.min(rem, (nearInt ? Math.round(pos) : Math.floor(pos + 1e-9)) + 1 - pos)
            rowSegs.push({
              p,
              piece,
              // adj85：附点段用所在拍 perBeat（原用音符起始拍，附点跨到密集拍时
              // 段宽与拍宽不一致 → 行尾留白；改所在拍后拍宽 = perBeats[p]×dur 自洽）
              perBeat: perBeats[p],
              note: t,
              notePos,
              barIdx: b,
              // 拍间距基准（adj75）：普通音符按段所在拍 p（跨拍段逐段累计 NOTE_GAP，
              // 单音符 6--- 内部也有拍间距，末尾增时线不再被小节线甩开）；
              // 平均连音组内统一用组首拍（组内无拍间距 → 均分）
              gapOf: tupletStartStack.length > 0 ? tupletStartStack[tupletStartStack.length - 1] : p,
            })
            pos += piece
            rem -= piece
          }
          gB += dur
        }
      }
    }

    // 每拍宽 = Σ 段宽（附点段用基础拍每拍宽）；拍起点
    const beatW: number[] = new Array(beatsInfo.length).fill(0)
    for (const rs of rowSegs) beatW[rs.p] += rs.piece * rs.perBeat
    const beatStart: number[] = []
    let bAcc = 0
    for (let p = 0; p < beatsInfo.length; p++) {
      beatStart.push(bAcc)
      bAcc += beatW[p]
    }

    x = config.margin_left
    let segBeat = 0 // 小节起点拍（行内，跳过行首空 seg）
    /**
     * adj940：本行各小节的**小节线实位**（按行内相对下标）——放置完交给下一行当对齐基准
     * （与空间优先同一份量；`frag` 行在上面已 `return`，不参与）。
     */
    const durRowLineX: (number | undefined)[] = new Array(Math.max(0, row.end - row.start - leadingEmpty)).fill(undefined)
    let segIdx = 0
    // adj47：跨行跳房子起点——上一行末的 voltaStart 小节线画在本行行首（贴左边距）
    if (leadVoltaBar) {
      const halfW = barlineTotalW(leadVoltaBar.type) / 2
      const lineX = Math.min(
        Math.max(x + halfW, config.margin_left + halfW),
        page.width - config.margin_right - halfW,
      )
      const bid: LayoutId = { page: pageIndex, voice, group: groupIndex, index: barCounter }
      page.barlines.push({
        id: bid,
        type: leadVoltaBar.type,
        marks: leadVoltaBar.marks, // adj206
        voltaStart: leadVoltaBar.voltaStart,
        voltaEnd: leadVoltaBar.voltaEnd,
        voltaEndSlash: leadVoltaBar.voltaEndSlash,
        voltaOnly: leadVoltaBar.voltaOnly,
        comment: leadVoltaBar.comment,
        // adj627：临时转调（`"d:..."`）随小节线透传（跨行跳房子那条线也一样）
        keyChange: leadVoltaBar.keyChange,
        ...(leadVoltaBar.keyChange ? keyChangeFields(leadVoltaBar.keyChange) : {}),
        x: r1(lineX),
        yTop: yTopBar,
        yBottom: yBottomBar,
        width: m.barlineWidth,
      })
      barCounter++
    }
    for (let b = row.start; b < row.end; b++) {
      const seg = segs[b]
      const isEmptyLead = leadingEmpty === 1 && b === row.start
      // 小节宽 = Σ 拍宽；非整拍小节（如 4.5 拍）按实际重叠拍数比例（避免尾拍整宽虚高）
      let segBarW = 0
      /** 本小节已放置音符/增时线的实际墨迹右缘（绝对 x）：小节宽必须把它连同间隙包进去 */
      let segInkRightAbs = 0
      /** 本小节是否因尾部墨迹越线而扩宽（扩宽时下一小节需再让出后接音符左伸墨迹的余量） */
      let segBarExpanded = false
      if (!isEmptyLead) {
        const sb = segBeats(seg)
        const p0 = Math.max(0, Math.floor(segBeat + 1e-9))
        const p1 = Math.min(beatsInfo.length - 1, Math.floor(segBeat + sb - 1e-9))
        for (let p = p0; p <= p1; p++) {
          const overlap = Math.min(p + 1, segBeat + sb) - Math.max(p, segBeat)
          if (overlap <= 0) continue
          const pb = beatsInfo[p]?.dur > 0 ? beatW[p] / beatsInfo[p].dur : 0
          segBarW += overlap * pb
        }
      }
      // 小节起点对应的行内相对 x（segBeat 可能非整数：尾拍小节）
      const segBeatFloor = Math.max(0, Math.floor(segBeat + 1e-9))
      const pbFloor = beatsInfo[segBeatFloor]?.dur > 0 ? beatW[segBeatFloor] / beatsInfo[segBeatFloor].dur : 0
      const barStartX = beatStart[segBeatFloor] + (segBeat - segBeatFloor) * pbFloor

      // adj1332：删掉未使用的 `slotIdx`（审核 no-unused-vars）
      // adj393：noteCenters 为**行级**（声明在行首，供行级事件流解析取值）；
      // 渐强渐弱 < > 起点 / ! 终点取「其所跟音符」的槽中心，而非小节末音符
      // 渲染该小节音符（按音符聚合段，段起点逐段累计拍内偏移；音符间 8px，adj38）
      let curP = -1
      let offInBeat = 0
      // adj294：&zkh/&ykh 为独立 bracket token——按源码顺序推进游标，占位让位（不等音符符号）
      const segNotes = seg.notes
      let tokIdx = 0
      let lastRightAbs = 0 // 本小节上一个已放置元素占位右端（行末 bracket 用）
      let segTailBracket = false // 本小节末尾有没有 &ykh/&hx 这类真实右伸出墨迹
      let bracketAcc = 0 // 行内已让位 bracket 总宽（后续音符右移）
      while (segIdx < rowSegs.length && rowSegs[segIdx].barIdx === b) {
        const rs = rowSegs[segIdx]
        // 推进源码游标到本音符：途中遇到 bracket 收集为待渲染（占位让位宽度计入 xOff）
        const pendingBrackets: Extract<MusicToken, { kind: 'bracket' }>[] = []
        while (tokIdx < segNotes.length && segNotes[tokIdx] !== rs.note) {
          const tk = segNotes[tokIdx]
          if (tk.kind === 'bracket') {
            pendingBrackets.push(tk)
            // adj1361：括号占位 = 墨迹宽 + 两侧最小间隙（与行宽预算 bracketPadTotal 同口径）。
            // 括号夹在前一音符与后一音符之间：只让一侧间隙时，前音→括号的净距会退化成
            // 普通音符间距（16 分时仅 1.84px）⇒ 必须把左侧间隙也计入 xOff。
            bracketAcc += markBodyW(tk.code, m.noteSize) + 2 * INK_GAP
          }
          tokIdx++
        }
        // 本音符 x 偏移：之前所有 bracket 的「墨迹宽 + 最小间隙」占位（与 bracketPadTotal 同口径）
        const xOff = bracketAcc
        const segments: { x: number; perBeat: number; beats: number }[] = []
        let first = true
        while (segIdx < rowSegs.length && rowSegs[segIdx].barIdx === b && rowSegs[segIdx].notePos === rs.notePos) {
          const s = rowSegs[segIdx]
          if (s.p !== curP) {
            curP = s.p
            // 音符从拍中间开始（notePos 非整）时，首段补拍内偏移；后续段（跨拍）从拍首开始
            // adj218：notePos 浮点尾（tupletDur 累加 4.9999…）→ 拍内偏移近整数归 0
            if (first) {
              const frac = rs.notePos - Math.floor(rs.notePos)
              offInBeat = frac < 1e-3 || 1 - frac < 1e-3 ? 0 : frac * s.perBeat
            } else {
              offInBeat = 0
            }
          }
          segments.push({
            // adj38：拍与拍之间 8px（按行内拍序；平均连音组内统一组首拍，adj44）；adj64：+括号占位
            // adj75：用当前段 s.gapOf（按段所在拍递增，单音符 6--- 内部也有拍间距）
            x: x + BAR_PAD + (beatStart[s.p] - barStartX) + offInBeat + s.gapOf * NOTE_GAP + xOff,
            perBeat: s.perBeat,
            beats: s.piece,
          })
          offInBeat += s.piece * s.perBeat
          if (first) {
            first = false
          }
          segIdx++
        }
        // adj219：beatPos 近整数归整（浮点尾 0.9999… → 1），供减时线按拍分组正确
        const bpRaw = rs.notePos - segBeat
        const bp = Math.abs(bpRaw - Math.round(bpRaw)) < 1e-3 ? Math.round(bpRaw) : bpRaw
        placeNoteAt(rs.note, segments, yTop, pageIndex, groupIndex, voice, slotIndex, lyricMaps, geciSize, sp, bp, b, measureIndexOfSeg[b] ?? 0, undefined, keysAt[b] ?? keySemitone)
        // adj394：记录该音符的两个停靠点（数字槽中心 / 末时值元素右缘）——渐强渐弱起止定位用
        const justPlaced = pages[pageIndex].notes[pages[pageIndex].notes.length - 1]
        const placedX = justPlaced.x
        dynAnchors.push({ center: placedX + halfDigitW(m.noteSize), end: justPlaced.rightX ?? placedX + digitSlotW(m.noteSize) })
        // 真实墨迹右端（附点圆/末条增时线/实测字形）；小节末尾的 &ykh/&hx 必须让开它，
        // 不能只按占宽块 rightX 排，否则会压到长音增时线或附点上。
        const placedInkRight = noteInkRightX(justPlaced, m.noteSize)
        lastRightAbs = Math.max(lastRightAbs, placedInkRight)
        // adj1361：任何音符/休止符的真实墨迹右缘都计入本小节尾墨迹——末行按上一行线位对齐
        //（adj940）压缩后，末音墨迹可能越过对齐线位；此前只记附点/增时线，普通数字被漏掉，
        // 导致小节线落在末音墨迹里（三寸天堂等）。小节线位置必须让开所有音符墨迹。
        segInkRightAbs = Math.max(segInkRightAbs, placedInkRight)
        // adj294：渲染本音符源码之前的 bracket（排在本音符左侧，最靠近音符的一枚与其墨迹左缘留 INK_GAP）
        const noteInkLeft = Math.min(placedX, justPlaced.inkLeftX ?? placedX)
        for (let pi = 0; pi < pendingBrackets.length; pi++) {
          const bk = pendingBrackets[pi]
          const bw = markBodyW(bk.code, m.noteSize)
          page.brackets.push({
            code: bk.code,
            dir: bk.dir,
            x: r1(noteInkLeft - INK_GAP - bw / 2 - (pendingBrackets.length - 1 - pi) * (bw + INK_GAP)),
            yTop: r1(yTop + m.noteSize * 0.7),
            width: r1(bw),
            voice,
            group: groupIndex,
          })
        }
        slotIndex++
      }
      // adj294：小节末尾残留的 bracket（其后无音符）——紧贴上一元素右端放置
      while (tokIdx < segNotes.length) {
        const tk = segNotes[tokIdx]
        if (tk.kind === 'bracket') {
          const bw = markBodyW(tk.code, m.noteSize)
          // 小节末尾的闭合括号与 &hx 都是真实右伸墨迹，与前一元素墨迹之间必须留 INK_GAP
          const leadGap = INK_GAP
          // adj1361：右括号整体右移 0.25 字号，让两侧留白更均衡（从靠线一侧挪到靠音符一侧）
          const bracketShift = tk.dir === 'close' ? m.noteSize * 0.25 : 0
          page.brackets.push({
            code: tk.code,
            dir: tk.dir,
            x: r1(lastRightAbs + leadGap + bw / 2 + bracketShift),
            yTop: r1(yTop + m.noteSize * 0.7),
            width: r1(bw),
            voice,
            group: groupIndex,
          })
          bracketAcc += bw
          // adj1361：小节末尾的 &ykh/&hx 也是真实墨迹，必须计入本小节右端，
          // 否则小节线仍按最后一个音符的位置来排，括号会贴到/压到小节线上。
          lastRightAbs += leadGap + bw + bracketShift
          segInkRightAbs = Math.max(segInkRightAbs, lastRightAbs)
          segTailBracket = true
        }
        tokIdx++
      }
      // adj393：渐强/渐弱事件按源码顺序并入**行级**事件流（起止语义与空间优先路径共用
      // layout/hairpins.ts；此前在本处直接算 x，导致另一条路径漏实现 → 默认布局下记号不显示）
      dynEvents.push(...hairpinEvents(seg.notes))
      // 小节线：画在小节内容右端（+BAR_PAD 不重叠音符，adj36），并在小节间距内居中（adj25）；
      // 占位空间随线组类型变化（|/ 隐藏线不占位）
      const bar = seg.bar
      if (bar) {
        const isRowStartEmpty = isEmptyLead
        // adj47：断行发生在 [ 起点小节线后时，该线移到下一行行首渲染（leadVoltaBar），
        // 行尾不再画（避免番号溢出右边界、跳房子跨行反向）
        const movesToNextRow =
          bar.voltaStart && b === row.end - 1 && row.end < segs.length
        // adj137：行首空 seg 的普通单线 | 跳过（行从边距开始）；
        // 带跳房子（voltaStart/voltaEnd）或小节线修饰符的行首线**不跳过**——否则起点/标记丢失
        const skipRowStart =
          isRowStartEmpty && bar.type === '|' && !bar.voltaStart && !bar.voltaEnd && !bar.marks?.length
        if (!movesToNextRow && !skipRowStart) {
          // 小节线整体不超出页面内容区（左/右边距内，adj）
          const barSpace = barlineSpace(config.bar_gap, bar.type, bar.comment, m.noteSize)
          const halfW = barlineTotalW(bar.type) / 2
          // adj1361：**任何无内容的小节**（行首空 seg 或行首连续的空段，如 `[` + `|/`）
          // 都贴行内容起点画，不再加 BAR_PAD——否则会落到第一个音符的正上方（bar→note 0 间距）。
          const isEmptySeg = isEmptyLead || seg.notes.length === 0
          let lineX0 =
            isEmptySeg
              ? x
              : x + BAR_PAD + segBarW + barSpace / 2 + Math.floor(segBeat + segBeats(seg)) * NOTE_GAP
          // adj1361：尾部墨迹（增时线/附点/后倚音）不得越过小节线——
          // 按已放置元素的真实墨迹右缘 + 间隙反推所需线位，并把多出来的宽计入本小节，
          // 让 x 推进带动下一小节整体右移（而不是后处理只挪线）。
          if (!isEmptyLead && segInkRightAbs > 0 && !(singleRowOfScore && !stretch)) {
            // adj1361：非末行的小节线左缘与前一元素墨迹右缘之间至少留 barlinePad（墨迹间隙 + 2px 呼吸）；
            // 末行仍按原 0.5 口径，保证 adj940 的逐根精确对齐不被破坏。
            // adj1361：末行不再用旧的 0.5px 口径——所有行统一按 barlinePad（字号/4 + 最小间隙增量），
            // 尾括号已按自身右缘留白，普通末音也必须有同样的墨迹间隙；行尾额外预留由 barTrailPad 计入预算。
            const needLine = segInkRightAbs + halfW + barlinePad(m.noteSize)
            if (lineX0 < needLine) {
              const extra = needLine - lineX0
              segBarW += extra
              lineX0 = needLine
              segBarExpanded = true
            }
          }
          // adj398：行末小节线右缘贴右边距，而临时节拍分数画在**线右缘之后**——
          // 右钳制须再让出分数占位，否则分数越出右边距（`… |"p:2/4"` 收尾时越 12px，E-2026-138）
          const meterGapD = meterGapRight(bar.comment, m.noteSize) ?? 0
          let lineX = Math.min(
            Math.max(lineX0, config.margin_left + halfW),
            page.width - config.margin_right - halfW - meterGapD,
          )
          // adj1361：行末小节线固定在右边距不动；末尾 &ykh 离它太近时，
          // 把这个音符连同附近的括号一起左移，保持两侧净距且不把线推出边距。
          if (segTailBracket) {
            const lastBk = page.brackets[page.brackets.length - 1]
            if (lastBk !== undefined && lastBk.code === 'ykh') {
              const padSide = segTailBracket ? barlinePad(m.noteSize) : INK_GAP
              const allowedRight = lineX - halfW - padSide
              const bkRight = lastBk.x + lastBk.width / 2
              if (bkRight > allowedRight) {
                const d = bkRight - allowedRight
                const lastNote = page.notes[page.notes.length - 1]
                if (lastNote !== undefined) {
                  const origX = lastNote.x
                  lastNote.x = r1(lastNote.x - d)
                  if (lastNote.rightX !== undefined) lastNote.rightX = r1(lastNote.rightX - d)
                  if (lastNote.inkLeftX !== undefined) lastNote.inkLeftX = r1(lastNote.inkLeftX - d)
                  if (lastNote.inkRightX !== undefined) lastNote.inkRightX = r1(lastNote.inkRightX - d)
                  if (lastNote.segments) for (const sg of lastNote.segments) sg.x = r1(sg.x - d)
                  for (const b of page.brackets) {
                    if (b.voice === lastBk.voice && b.group === lastBk.group &&
                      Math.abs(b.yTop - lastBk.yTop) < 0.01 && b.x > origX - 40 && b.x < origX + 40) {
                      b.x = r1(b.x - d)
                    }
                  }
                }
              }
            }
          }
          // adj940：把**实际**线位记下来（未取整原值）——下一行按它反解，见 `prevRowLineX`
          const lineIdx = b - row.start - leadingEmpty
        if (lineIdx >= 0) durRowLineX[lineIdx] = lineX
          const bid: LayoutId = { page: pageIndex, voice, group: groupIndex, index: barCounter }
          // adj625：这根是 seg b 的**收尾小节线**，也就是「下一个算作小节的 seg」的**左侧小节线**——
          // 若那个小节在本行内（序号要画在左侧小节线底下），就在这里埋点；
          // 若它已经跨到下一行，则由下一行的"行首埋点"放在隐藏小节线的位置（= 边距线）上。
          {
            const nc = nextCountedSeg(ord, b, row.end)
            // adj967b：幽灵末小节（末尾空 seg）不画 —— "后面又没有小节了"（用户口径）
            if (nc < row.end && isNumberedBar(ord[nc]) && !isGhostTrailingSeg(segs, nc)) {
              // adj967d：要标的那一格正是**本行第一个计数小节** ⇒ 它的左边界就是**行首的隐藏线**，
              // 与"行首那一档"同一情形 ⇒ 走同一份锚点逻辑（能挪就挪到上一行行末那条真线下）
              if (nc === fcRow) pushRowStartBarNumber(ord[nc] as number, yBottomBar, voice, groupIndex, prevEndLine)
              // adj970：这根线上若有 `&fine`/`&dc`/`&ds`（线下方文本记号），序号方框错开（上有余量就上下、否则左右）
              else
                pushBarNumber(ord[nc] as number, lineX, yBottomBar, voice, groupIndex, pageIndex, barNumberAvoid(ord[nc] as number, yBottomBar, bar.marks))
            }
          }
          page.barlines.push({
            id: bid,
            type: bar.type,
            marks: bar.marks, // adj206：小节线修饰符透传
            voltaStart: bar.voltaStart,
            voltaEnd: bar.voltaEnd,
            voltaEndSlash: bar.voltaEndSlash,
            voltaOnly: bar.voltaOnly,
            comment: bar.comment,
            // adj723aa：源码原文透传（跳房子配对按 `[`/`]` 出现顺序判定；不改画法）
            raw: bar.raw,
            // adj627：临时转调（`"d:..."`）
            keyChange: bar.keyChange,
            ...(bar.keyChange ? keyChangeFields(bar.keyChange) : {}),
            x: r1(lineX),
            yTop: yTopBar,
            yBottom: yBottomBar,
            width: m.barlineWidth,
          })
        }
        barCounter++
      }
      // 行首空 seg：若带需占位的小节线（|: || :|: |* 等），预留 线宽 + 右侧 4px
      x += isEmptyLead
        ? leadPad
        : segBarW + (b < row.end - 1 ? durationBarSpace(segs, b, m.noteSize, config.bar_gap) + (segBarExpanded ? 2 : 0) : 0)
      segBeat += isEmptyLead ? 0 : segBeats(seg)
    }
    finishDyn(x) // 行尾关闭未闭合渐强
    // adj940：本行线位交给下一行（跨组、跨页都不清空）
    prevRowLineX = durRowLineX
    // adj967：本行的**行末小节线**（下一行若在行首轮到序号，就把方框挂到它下面 —— 见 `pushRowStartBarNumber`）
    {
      const lastX = durRowLineX[durRowLineX.length - 1]
      // adj970：同时记下这根线的 `marks` 与**本行**允许的方框顶上限（下一行行首序号挂过来时要错开）
      prevRowEndLine =
        lastX === undefined
          ? null
          : {
              x: lastX,
              y: yBottomBar,
              page: pageIndex,
              marks: barMarksAt(lastX, pageIndex),
            }
    }
    // adj199：返回该行平均每拍宽（撑满行 → 实际均分宽；未撑满行 → 参考宽/自然宽），
    // 供后续行按小节线对齐（adj940 起只在拿不到线位时兜底）
    const totalBeats = beatsInfo.reduce((a, b) => a + b.dur, 0)
    return totalBeats > 0 ? beatsInfo.reduce((a, b, p) => a + b.dur * perBeats[p], 0) / totalBeats : undefined
  }

  /**
   * adj284：空间优先放置一行（无括号的 bars 行）。
   * 带时值元素（音符块 / 每条增时线）按「本体宽 + (时值/总时值)×可分配宽 W」分配；
   * 附点依附音符块，与音符块在 1.5 倍时值段内三段留空分散对齐（模型 V2）；
   * 小节线为非时值元素，占 barlineSpace + 非时值间距。音符块/增时线/附点各自
   * 以独立段（el 标记）写入 segments，供渲染端绘制。
   * adj421（用户规则）：**整份谱只有一行** + 小节数 < `align_min_bars` 时，整行占宽按
   * `align_min_bars` 个小节**预分槽**（槽宽 = availW / align_min_bars）：每小节领一个槽，槽内音符按
   * 空间优先摊开；某小节「本体宽 + 小节线占位」超过槽宽时保持自然宽（不压缩、允许越出槽）。
   * 多行曲部不适用（末行仍按 adj199/adj355 对齐前面行）。详见 docs/SPACE-LAYOUT.md §1.1b。
   *
   * adj935（用户裁定）：生效范围**收窄成"整份谱只有一行"**（门是 `singleRowOfScore && !stretch`）——
   * 多行谱里"某段只有一行"现在是**非末行**（一律撑满）⇒ `!stretch` 恒为假、门自动关掉；
   * 整份谱只有一行时它天然是末行（`isLastRowOfScore`）⇒ **本段代码一个字没改**，
   * 改的只是喂进来的 `singleRowOfScore` 的含义（见 `placeGroup`）。
   */
  const placeMusicRowSpace = (
    segs: BarSeg[],
    row: LayoutRow,
    groupIndex: number,
    voice: number,
    yTop: number,
    lyricMaps: Map<number, LyricChar>[],
    geciSize: number,
    sp: Spacing,
    slotStart: number,
    /**
     * adj940（用户裁定）：**上一行各小节的小节线实位**（绝对 x，按行内相对小节下标；缺失 = `undefined`）。
     * 有值时本行（自然宽）按"第 k 根线落在上一行第 k 根线的位置"反解每小节占宽——
     * 取代 `adj355` 的"上一行小节内容宽"（那条保证不了线落在哪，见下面 `adj940` 的实现注释）。
     */
    refLineX?: (number | undefined)[],
    /**
     * adj421：**整份谱只有一行**（本曲部只有这一行**且整份谱只有一个排版单元**）——
     * 小节数 < align_min_bars 时按槽预分整行占宽（`adj935` 收窄了它的含义，见 `placeGroup`）。
     */
    singleRowOfScore = false,
    /**
     * adj925（用户裁定）+ adj935（**收窄**）：本行是**整份谱的最后一行** —— 只有末行才看
     * `align_min_bars` 阈值，非末行一律两端对齐撑满（见下方 `stretch`）。
     */
    isLastRowOfScore = false,
    /** adj625：组内每个 seg 的全曲小节序号（见 `barOrdinalsOf`；不传 = 不画小节序号） */
    ord: (number | null)[] = [],
    /** adj1323：组内每个 seg 的**真实小节序号**（0 起；组首空 seg = -1） */
    measureIndexOfSeg: number[] = [],
    /** adj940：返回本行各小节的**小节线实位**（给下一行当对齐基准，见 `prevRowLineX`） */
  ): (number | undefined)[] | undefined => {
    if (row.kind !== 'bars') return undefined
    const page = pages[pageIndex]
    // adj627：本组"每小节生效调号"（空间优先路径同样要按当下调号定音高）
    const keysAt = effectiveKeysByGroup(groupIndex, segs)
    // adj967：本行开始 —— 取下"上一行的行末小节线"给行首序号用，并把槽位腾空（见 `prevRowEndLine`）
    const prevEndLine = prevRowEndLine
    prevRowEndLine = null
    const leadingEmpty = row.start < row.end && segs[row.start].notes.length === 0 ? 1 : 0
    /**
     * adj1324：行首隐藏线带裸起备注时，把备注宽直接算进起始 x。
     * 空间优先路径的“行首空 seg”原先只跳过、不推进 `curX`，所以第一行的 `p:5/4`
     * 不占宽；这里统一用 `leadExtra` 推进，并让行首线自身不再重复加 meter gap。
     */
    const leadSegBar = leadingEmpty === 1 ? segs[row.start].bar : null
    /** 行首 barline 被切在 row 之前（行首空 seg 不属于本行）时，它仍决定本行第一音的起始 x */
    const leadOutsideBar =
      leadSegBar === null && row.start > 0 && segs[row.start - 1].notes.length === 0 ? segs[row.start - 1].bar : null
    const leadAnnoBar = leadSegBar ?? leadOutsideBar
    const leadNextIdx = leadSegBar !== null ? row.start + 1 : leadOutsideBar !== null ? row.start : -1
    const leadFirst = leadNextIdx >= 0 ? segs[leadNextIdx]?.notes[0] : undefined
    const leadZkhExtra =
      leadFirst?.kind === 'bracket' && leadFirst.code === 'zkh' && leadFirst.dir === 'open'
        ? markBodyW('zkh', m.noteSize) + 4
        : 0
    const leadExtra =
      leadAnnoBar?.type === '|/'
        ? leadAnnoBar.comment !== undefined
          ? Math.max(
              (meterGapRight(leadAnnoBar.comment, m.noteSize) ?? 0) + leadZkhExtra,
              Math.round(m.noteSize * 2),
            )
          : 0
        : 0
    /**
     * adj967d（**用户口径**："**统一**将放在行首的序号放在上一行的行末" —— 用户实测里还留在行首的那一档）：
     * 本行第一个"算作小节"的 seg。行内埋点用它判断"要标的那一格是不是**行首那一格**"：
     * 典型写法是 Q 行**以小节线开头**（`Q: |/&hs 2' …`、`Q: | 1 2 …`）⇒ 解析出一个"行首空 seg"，
     * 于是行首埋点（要求 `fc === row.start`）**不触发**，序号改由**行内埋点**挂在行首那条线上。
     * 若不特判，它会一直留在行首（= 左边距）——正是用户截图里那个"行首还有序号"。
     */
    const fcRow = firstCountedSeg(ord, row)
    // adj625：行首序号（行首小节线通常隐藏 ⇒ 放在它的位置下 = 左边距）；与 `placeMusicRow` 同一口径。
    // adj967：能挪到上一行行末那条真线下面就挪（用户口径，两处判据同一份实现）。
    // 小节线高度公式与 `placeMusicRow` 一致（基线-18.4×s .. 基线+4.5×s）。
    {
      const yBottomBarLead = r1(yTop + m.noteSize * 1.1 + 4.5 * noteScaleOf(m.noteSize))
      const fc = firstCountedSeg(ord, row)
      if (fc === row.start && isNumberedBar(ord[fc])) {
        pushRowStartBarNumber(ord[fc] as number, yBottomBarLead, voice, groupIndex, prevEndLine)
      }
    }

    // ---- 提取带时值元素（音符块 / 增时线 / 附点）+ 小节线 ----
    interface NEl {
      t: Extract<MusicToken, { kind: 'note' | 'rest' | 'rhythm' }>
      slotPos: number
      barIdx: number
      beatPos: number
      noteDur: number
      augCount: number
      augDur: number
      dotDur: number
      hasDot: boolean
      noteBodyW: number
      dotBodyW: number
      /** 变音角标左扩展宽（#/$/=/♯/♭/♮），无变音为 0 */
      accW: number
      /** 前倚音左扩展宽（[ 组），仅前倚音非 0 */
      leftExt: number
      /** adj396：排在时值尾部（增时线/附点之后）的倚音占位宽，无则 0 */
      grTailW: number
      /** 是否带 &hx（滑音箭头，右侧，无时值元素，依附音符/增时线之后） */
      hasHx: boolean
      /** 该音符的每拍时值宽（分配宽/时值），供小节线间距自适应收紧；预计算后填充 */
      perBeatW?: number
    }
    const noteList: NEl[] = []
    const barList: { bar: Extract<MusicToken, { kind: 'barline' }>; atEnd: boolean; barIdx: number }[] = []
    let slotPos = slotStart
    for (let b = row.start; b < row.end; b++) {
      const seg = segs[b]
      const isEmptyLead = leadingEmpty === 1 && b === row.start
      if (!isEmptyLead) {
        let cumBeat = 0
        for (const t of seg.notes) {
          if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
            const s = splitNoteDur(t)
            const accW = t.kind === 'note' && t.accidental ? accidentalBodyW(m.noteSize, t.accidental, accInk) : 0
            // adj396：inline（紧贴数字）/ tail（增时线·附点之后）拆分——合计不变，仅换位置
            const grW = t.kind === 'note' ? graceInlineW(t, m.noteSize) : 0
            const grTailW = t.kind === 'note' ? graceTailW(t, m.noteSize) : 0
            const gn = t.kind === 'note' ? t.gracenotes : undefined
            /**
             * adj636b：滑音记号画在数字**左侧** ⇒ 它的墨迹宽要算在「数字左缘偏移」里
             * （与变音角标 `accW`、前倚音 `grW` 同一套账：本体宽里含它、数字右移同样多）。
             * 前倚音向左扩展、后倚音向右扩展；只有前倚音与滑音影响「数字左缘」。
             */
            const slideW = t.kind === 'note' ? slideWOf(t, m.noteSize) : 0
            const leftExt = (gn && !gn.after ? grW : 0) + slideW
            noteList.push({
              t,
              slotPos,
              barIdx: b,
              beatPos: cumBeat,
              noteDur: s.noteDur,
              augCount: s.augCount,
              augDur: s.augDur,
              dotDur: s.dotDur,
              hasDot: t.dots > 0,
              // 2027-01-01：节奏音 X 墨迹比数字槽宽（0.70em），右伸单独给 X 占宽；普通数字不受影响。
              noteBodyW: noteBodyW(m.noteSize, grW) + accW + slideW + (t.kind === 'rhythm' ? rhythmOverhangOf(m.noteSize) : 0),
              dotBodyW: t.dots > 0 ? dotBodyW(m.noteSize) * t.dots : 0,
              grTailW,
              accW,
              leftExt,
              hasHx: t.symbols.includes('hx'),
            })
            slotPos++
            cumBeat += s.noteDur * (1 + s.augCount) + s.dotDur
          }
        }
      }
      if (seg.bar) barList.push({ bar: seg.bar, atEnd: b === row.end - 1, barIdx: b })
    }

    /**
     * adj427：**段边界小节线的额外间距**（取代此前的"段边界小节加权"）。
     *
     * 段层的大括号 / 圆括号要与主旋律共用同一段横向空间，落点正在包络两端**小节线的内侧**。
     * 此前做法是"给边界小节的音符加权"来腾地方——副作用是**这些拍的占宽被撑大**：
     * 实测段内每拍占宽达 `3 4 |` 小节的 **2.35 倍**（用户发现）。
     *
     * 现在改为把这份空间记在**那两条小节线**上（左边界线的**右侧**、右边界线的**左侧**
     * 各留 `SEG_BOUNDARY_PAD`），并计入 `nonDurPad`。因为行宽被撑满，
     * `nonDurPad` 增加只会让富余 `W` **等比缩小** → 各拍占宽**同比例**减小
     * ⇒ **各小节每拍占宽仍保持均匀** ✓，而边界处确有多出的间隙 ✓。
     */
    const SEG_BOUNDARY_PAD = m.noteSize * 0.8
    const segPadL = new Array(segs.length).fill(0)
    const segPadR = new Array(segs.length).fill(0)
    let segPadTotal = 0
    // adj1361：本行末尾是否有「不带收尾括号」的段层（如 `{bz &zkh …}`）在行末收束——
    // 它不需要末线左侧的边界间距、也不需要行尾右侧的 barlinePad 预留；预算按实际放置口径收尾。
    let rowEndNoCloseSeg = false
    {
      const rowTokens: MusicToken[] = []
      for (let b = row.start; b < row.end; b++) rowTokens.push(...segs[b].notes)
      const rowSegs = computeSegments(rowTokens)
      if (rowSegs.length > 0) {
        // 各小节「末尾线」所在的拍位（小节线本身不计拍）
        const barEndBeat: number[] = []
        let acc = 0
        for (let b = row.start; b < row.end; b++) {
          for (const t of segs[b].notes) if (isDurational(t)) acc += tokenDuration(t)
          barEndBeat.push(acc)
        }
        for (const sg of rowSegs) {
          // adj629m：三种段层现在都参与**拍宽**分配（见 `segBeatNeedsOf`）；但**边界小节线的额外间距**
          // 只对"与主旋律同排画线"的段层需要：`{tp}` 画在下方独立一层、括号也在那一层
          // （左括号还允许越到小节线左侧），主旋律行不需要为它留边界间隙。
          if (sg.type === 'tp') continue
          const iL = barEndBeat.findIndex((v) => Math.abs(v - sg.startBeat) < 1e-6)
          if (iL >= 0) {
            segPadR[row.start + iL] = SEG_BOUNDARY_PAD
            segPadTotal += SEG_BOUNDARY_PAD
          }
          const iR = barEndBeat.findIndex((v) => Math.abs(v - (sg.startBeat + sg.beats)) < 1e-6)
          if (iR >= 0) {
            // adj1361：行末最后一根线的左侧不再为段层留边界间距——那里没有后续小节/括号可压，
            // 除非该段本身带收尾括号（`&ykh`/`)`，否则只会把末小节内容顶离小节线、留下空洞。
            const atRowEnd = row.start + iR === row.end - 1
            const hasClose = sg.tokens.some((t) => t.kind === 'bracket' && t.dir === 'close')
            if (!atRowEnd || hasClose) {
              segPadL[row.start + iR] = SEG_BOUNDARY_PAD
              segPadTotal += SEG_BOUNDARY_PAD
            } else {
              // adj1361：末小节只有一个主音（整小节长音）时由 `fillWholeBarLongNotes` 负责撑满，
              // 这里不再额外放宽预算；多个主音时才按实际收尾口径补回末小节宽度。
              if (noteList.filter((n) => n.barIdx === row.end - 1).length > 1) rowEndNoCloseSeg = true
            }
          }
        }
      }
    }

    // adj393：渐强/渐弱（`<`/`>`/`!`）——本路径此前**完全不处理**装饰 token，
    // 而默认配置 noteSpaceLayout='space' 走的正是这里 → 默认设置下记号静默不显示。
    // 现按行内小节顺序喂事件流，放置后再解析起止（语义见 layout/hairpins.ts）。
    const dynEvents: DynEvent[] = []
    for (let b = row.start; b < row.end; b++) dynEvents.push(...hairpinEvents(segs[b].notes))
    /** 行内第 i 个音符的停靠点（放置时按序 push；adj394：center=数字槽中心、end=末时值元素右缘） */
    const dynAnchors: NoteAnchors[] = []

    // ---- 总时值 / 带时值本体宽和 / 可分配宽 W ----
    let totalDur = 0
    let durBodySum = 0
    for (const n of noteList) {
      const noteElDur = n.noteDur + (n.hasDot ? n.dotDur : 0)
      totalDur += noteElDur + n.augCount * n.augDur
      // adj396：尾部倚音占位计入本体宽和（排在增时线/附点之后，总量与拆分前一致）
      durBodySum += n.noteBodyW + (n.hasDot ? n.dotBodyW : 0) + n.augCount * augBodyW(m.noteSize) + n.grTailW
    }
    // adj1361：同小节内相邻占位项之间留出 INK_GAP；本小节最后一项与小节线之间由 barlinePad 保证。
    // 与放置处“仅非末项追加 inkGap()”同一口径。
    let itemGapPad = 0
    for (let bi = row.start; bi < row.end; bi++) {
      let cnt = 0
      for (const tk of segs[bi].notes) {
        if (tk.kind === 'note' || tk.kind === 'rest' || tk.kind === 'rhythm' || tk.kind === 'bracket') cnt++
      }
      if (cnt > 1) itemGapPad += (cnt - 1) * inkGap()
    }
    let nonDurPad = leadOutsideBar !== null ? leadExtra : 0
    if (
      leadSegBar !== null &&
      leadSegBar.type === '|/' &&
      (leadSegBar.comment !== undefined || leadSegBar.keyChange !== undefined)
    ) {
      nonDurPad += leadExtra
    }
    const bp = barlinePad(m.noteSize)
    /** adj421：每小节的小节线占位（线宽 + 两侧净间距）——槽宽判定要用，与预算同一份值 */
    const barOuter: number[] = new Array(segs.length).fill(0)
    for (const bk of barList) {
      // 行首隐藏线上裸起备注的占宽已由 `leadExtra` 统一计入 nonDurPad，
      // 这里不再重复加 `meterGap` / `keyGap`。
      if (
        bk.barIdx === row.start &&
        leadingEmpty === 1 &&
        bk.bar.type === '|/' &&
        (bk.bar.comment !== undefined || bk.bar.keyChange !== undefined)
      ) {
        barOuter[bk.barIdx] = 0
        continue
      }
      // adj314：预算与放置一致——小节线占位 = 线自身宽 + 两侧净间距 barlinePad(noteSize)。
      // 之前用 barlineSpace(含固定 +8 空隙) / 0.5×音符宽 做预算，高估占位→ W 被挤小→ 拍内音符过密。
      const lineW = barlineTotalW(bk.bar.type)
      // adj398：带临时节拍分数的小节线，右侧间距取 max(barlinePad, 分数占位)——与放置处 gapR 同源；
      // 无分数时保持 lineW + 2×barlinePad 原值不变（既有排版零影响）
      const meterGap = meterGapRight(bk.bar.comment, m.noteSize)
      const zkhExtra = zkhExtraAfterBar(segs, bk.barIdx, m.noteSize)
      // adj1361：无收尾括号的段层在行末收束时，末线右侧不再被消耗（gapR=0），预算也不扣这一份。
      const rightPad = bk.atEnd && rowEndNoCloseSeg ? 0 : Math.max(bp, (meterGap ?? bp) + zkhExtra)
      const outer = lineW + bp + rightPad
      barOuter[bk.barIdx] = outer
      nonDurPad += outer
    }
    // adj294：&zkh/&ykh 为独立括号标记（无时值元素）——占位从行宽扣（A 方案）
    // adj375：&hx 呼吸记号同为独立标记，宽度按 code 取
    // adj427：**临时段内**的括号也要计入行宽预算——段层与主旋律共占同一横向空间，
    // 段内 `&zkh/&ykh` 的占宽必须从行宽里扣，否则段首音会被括号压住（用户报「&zkh 位置没预留」）。
    let bracketPadSum = 0
    for (let bi = row.start; bi < row.end; bi++) {
      for (const tk of segs[bi].notes) {
        // adj1361：主旋律括号与音符之间同样要有最小墨迹间隙（放置处按 `inkGap()` 推进）
        // adj1361：右括号放置时整体右移 0.25 字号（见下方 bracketShift），预算同口径计入。
        // 但“本小节最后一项”的右括号不右移：不右移时它到小节线的净距已由 barlinePad 保证；
        // 行末撑满时小节线钉在右边界（lineX 不由 curX 推出），再右移 0.25 字号反而把括号压到线边 1px。
        if (tk.kind === 'bracket') {
          const lastTok = segs[bi].notes[segs[bi].notes.length - 1]
          bracketPadSum +=
            inkItemMin(markBodyW(tk.code, m.noteSize)) +
            (tk.dir === 'close' && tk !== lastTok ? m.noteSize * 0.25 : 0)
        }
        else if (tk.kind === 'segment' && tk.children) {
          // adj1361：段层子括号已由段边界 `SEG_BOUNDARY_PAD` 预留；行末无收尾括号的段层
          // 不再把子括号（通常只有左括号 `&zkh`）重复计入，避免末小节被挤出一段空洞。
          if (!rowEndNoCloseSeg) {
            for (const ct of tk.children) if (ct.kind === 'bracket') bracketPadSum += markBodyW(ct.code, m.noteSize)
          }
        }
      }
    }
    if (bracketPadSum > 0) nonDurPad += bracketPadSum
    // adj427：段边界小节线的额外间距（见上 SEG_BOUNDARY_PAD）——计入非时值占位预算，
    // 由富余 W 等比让出，从而**不改变各拍占宽的均匀性**。
    nonDurPad += segPadTotal
    /**
     * adj674/686：`{dsb}` 段为大括号预留的横向空间（左 `2w`、右 `3w`）**计入非时值占位预算**
     * （与 `SEG_BOUNDARY_PAD` 同款：由富余等比让出，行宽守恒）——不计的话它是"账外占宽"，
     * 会把该行撑出行宽（实测末尾长音越过右侧小节线 46.4px）。
     */
    const bracePads = (() => {
      const toks: MusicToken[] = []
      for (let b = row.start; b < row.end; b++) toks.push(...segs[b].notes)
      return segmentBracePads(toks, config)
    })()
    for (const pad of bracePads.values()) nonDurPad += pad.lead + pad.tail
    // adj293：&hx（滑音箭头，右侧）为无时值元素——依附其前的带时值元素之后，本体宽占位
    for (const n of noteList) {
      if (n.hasHx) nonDurPad += hxBodyW(m.noteSize)
    }
    // adjNN：空间优先与时间优先同步——行小节数 < align_min_bars 时自然宽（不撑满、不钳制末线）。
    // 原实现无论行小节数多少都撑满（W=全部剩余宽），违反「两端对齐最小小节数」；此处与多声部
    // 空间优先（avStretch=0）一致：stretch=false 时 W=0，音符按自然本体宽排布、行尾留白。
    // adj925（用户裁定，与 `placeMusicRow` 同一口径）：**只有末行才看阈值** ——
    // 非末行一律撑满；末行才 `barCount >= align_min_bars` 判。
    // adj935（用户裁定，**收窄**）：末行 = **整份谱的最后一行**（`isLastRowOfScore`），
    // 不再把"本曲部只有一行"算末行 —— 那会让"多行谱里某段只有一行"被误判成末行（见 `placeMusicRow`）。
    // `singleRowOfScore`（= 本曲部只有一行**且整份谱只有一个排版单元**）现在只管 `adj421`
    // 预分槽（下面 `singleRowOfScore && !stretch`）的生效范围。
    const barCount = row.end - row.start - leadingEmpty
    const isFinalRow = isLastRowOfScore
    const stretch = !isFinalRow || barCount >= config.align_min_bars
    /**
     * adj663/adj664（用户要求「末段的 `)` 再宽松一点」＋「**小节线前的音符**都有可能有这个问题，
     * 需要合理考虑」）：**替谱段在行末收尾时，给"右括号 + 间距"预留行宽**。
     *
     * 为什么：替谱末音常正好顶到行内容右缘，`&ykh` 只能挤在音符旁边（用户谱面实测 **0.5px**）。
     * 预留 ≈ `gapB + 括号宽` 后整行按略窄的可用宽摊（≈1.5%），行末收尾处就拿到完整间距。
     *
     * 为什么**只在行末**预留（而不是"任意小节线"）：段中部收尾时括号越过小节线是允许的
     * （用户口径「`&ykh` 可以扩到小节线位置」），而那一段右侧通常还有余量（实测 12.7px）；
     * 试过"任意小节线都预留"，会把本来宽松的行也白白收窄（`adj629` 的
     * 「本行富余充足时主旋律逐项不动」断言立刻失败）⇒ 收窄到"只有行末这一处"。
     * 硬边界始终是**页面边距线**（见 `placeSegmentOverlays` 的 `marginRightX` 钳制）。
     */
    const tpTailReserve = (() => {
      const segFont = m.noteSize * (2 / 3) // 段层字号 = 主字号 × 2/3（见段层放置）
      let acc = 0
      let total = 0
      const tpEnds: number[] = []
      for (let b = row.start; b < row.end; b++) {
        for (const t of segs[b].notes) {
          if (t.kind === 'segment') {
            if (t.type !== 'tp') continue
            let beats = 0
            for (const c of t.children ?? []) {
              if (c.kind === 'note' || c.kind === 'rest' || c.kind === 'rhythm') beats += tokenDuration(c)
            }
            tpEnds.push(acc + beats)
            continue
          }
          if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
            acc += tokenDuration(t)
            total = acc
          }
        }
      }
      if (total <= 0 || !tpEnds.some((e) => e >= total - 1e-6)) return 0
      return TP_BRACKET_GAP(segFont) + markBodyW('ykh', segFont) + 1
    })()
    const rowAvailW = Math.max(0, availW - tpTailReserve)
    // adj1361：固定项先扣（含所有最小间隙），剩余才分给时值项；放不下时 `fits=false`（交给断行）
    const rowPlan = planInkRow(rowAvailW, durBodySum, nonDurPad + itemGapPad)
    let W = stretch ? rowPlan.free : 0
    /**
     * adj421（用户规则）：**整份谱只有一行**（`singleRowOfScore`）且小节数 <
     * `align_min_bars` 时，把整行占宽**按 align_min_bars 个小节预分**（槽宽 = availW / align_min_bars），
     * 每小节领一个槽、槽内音符按空间优先摊开（extraWByBar 按时值比例分配）；
     * 若某小节「本体宽 + 小节线占位」已超过槽宽，则该小节**保持自然宽**（不压缩、允许越出槽）。
     * 行首空小节（多声部填充）不参与，沿用既有对齐规则。
     * adj935（用户裁定）：生效范围**收窄成"整份谱只有一行"** —— 多行谱里"某段只有一行"现在是
     * **非末行**（一律撑满）⇒ `!stretch` 恒为假、`slotOuter = 0`，本段代码一个字没改。
     */
    const slotOuter =
      singleRowOfScore && !stretch && leadingEmpty === 0 && barCount >= 1
        ? rowAvailW / config.align_min_bars
        : 0

    // adj355: 自然宽行——行小节数 < align_min_bars 时各小节对齐上一行对应小节宽度（不窄于它）；
    // 若本小节自然内容宽 < 上一行对应小节内容宽，则扩到上一行宽度，小节内音符按空间布局（按时值）摊开。
    // 撑满行（stretch）沿用全局 W 分布，不做小节级对齐。
    const segNatW: number[] = new Array(segs.length).fill(0)
    const segDurSum: number[] = new Array(segs.length).fill(0)
    const extraWByBar: number[] = new Array(segs.length).fill(0)
    /**
     * adj940（**用户裁定**）：自然宽行的对齐基准从「上一行小节**内容宽**」（adj355）改成
     * 「**上一行小节线实位**」。
     *
     * 为什么换（诊断的第二层原因）：`adj355` 只保证"逐小节**内容**宽不窄于上一行对应小节"，
     * 而线落在哪还取决于「内容右端 → 线中心」的偏移（`gapL + 线半宽`）。上一行末小节是 `|`
     * （线组宽 1）、本行末小节是 `:|`（线组宽 7.6）时这条偏移差 3.3px，逐根累积 ⇒ 线位错开
     * 3.3 / −3.4 / −5.2px。多声部那一侧 `adj644` 早就是"记下**实际**偏移"（不按 `barlinePad/2`
     * 假设），单声部这里照抄同一办法：上一行的线位**一律记实测值**，本行反过来解"要让第 k 根线
     * 落在哪、每小节该占多宽"。
     *
     * 口径（用户裁定，三条一起才算对齐）：
     *  · **前 k−1 根小节线精确重合**（与上一行同 x）；
     *  · **末根线贴右内容界**（`min(上一行末线位, 页内容右界 − 线半宽)`）—— 末根线组更宽时按
     *    **半个线宽差**让位（实测 1.52px），换来的是**不越界**；
     *  · 对齐**只能加宽**（`extraWByBar ≥ 0`，绝不压缩）⇒ 逐小节宽必 ≥ 上一行对应小节；
     *  · 越界闸门（`adj925`）保留：整行（内容 + 线组）真的超出行可用宽时**整体放弃对齐**、
     *    退回自然宽（对齐是"尽量"，越界是硬约束）；
     *  · 对齐是**默认行为**，不依赖任何 `# jps-config` 键。
     */
    const hasNotesIn = (bb: number): boolean => noteList.some((n) => n.barIdx === bb)
    const barTokenOf = (bb: number) => barList.find((x) => x.barIdx === bb)
    /** 本小节线左侧净距（与放置处 `gapL` 同一份量：该小节无音符时左侧不留距） */
    const lineGapLOf = (bb: number): number => (hasNotesIn(bb) ? bp : 0) + segPadL[bb]
    /** 线自身半宽（放置处 `barHalf` 用的是同一个 `barlineTotalW/2`） */
    const lineHalfOf = (bb: number): number => {
      const bk = barTokenOf(bb)
      return bk ? barlineTotalW(bk.bar.type) / 2 : 0
    }
    /** 「本小节内容右端 → 该小节线中心」的偏移（adj644 在多声部那一侧记的就是它） */
    const lineOffOf = (bb: number): number => lineGapLOf(bb) + lineHalfOf(bb)
    /** 本小节线组的完整占位（左净距 + 线宽 + 右净距）——放置处 `curX` 的推进量 */
    const lineOuterOf = (bb: number): number => {
      const bk = barTokenOf(bb)
      if (!bk) return 0
      let gapR = (bk.atEnd ? 0 : bp) + segPadR[bb]
      const meterGap = meterGapRight(bk.bar.comment, m.noteSize)
      if (meterGap != null) gapR = Math.max(gapR, meterGap)
      return lineGapLOf(bb) + barlineTotalW(bk.bar.type) + gapR
    }
    /**
     * 每小节"非时值但占宽"的量（`&hx` 本体、`{dsb}` 大括号左右预留、**行内** `&zkh/&ykh` 括号）：
     * 放置时的推进 = `segNatW[b] + extraWByBar[b] + 这一份`（与上面 `nonDurPad` 的记账同源——
     * 段内括号不在此列：空间优先路径的放置循环不推进它们）。
     */
    const nondurByBar: number[] = new Array(segs.length).fill(0)
    if (!stretch) {
      for (const n of noteList) {
        const bpad = bracePads.get(n.t)
        nondurByBar[n.barIdx] += (bpad?.lead ?? 0) + (bpad?.tail ?? 0) + (n.hasHx ? hxBodyW(m.noteSize) : 0)
      }
      for (let bi = row.start; bi < row.end; bi++) {
        for (const tk of segs[bi].notes) {
          if (tk.kind === 'bracket') nondurByBar[bi] += inkItemMin(markBodyW(tk.code, m.noteSize))
        }
      }
      for (const n of noteList) {
        const noteElDur = n.noteDur + (n.hasDot ? n.dotDur : 0)
        segNatW[n.barIdx] += n.noteBodyW + (n.hasDot ? n.dotBodyW : 0) + n.augCount * augBodyW(m.noteSize) + n.grTailW
        segDurSum[n.barIdx] += noteElDur + n.augCount * n.augDur
      }
      // adj1361：同小节内相邻占位项的最小间隙（仅非末项），与小节线/放置处同口径
      for (let bi = row.start; bi < row.end; bi++) {
        let prev: 'note' | 'bracket' | null = null
        for (const tk of segs[bi].notes) {
          const isNote = tk.kind === 'note' || tk.kind === 'rest' || tk.kind === 'rhythm'
          const isBracket = tk.kind === 'bracket'
          if (!isNote && !isBracket) continue
          if (prev === 'note') segNatW[bi] += inkGap()
          else if (prev === 'bracket') nondurByBar[bi] += inkGap()
          prev = isNote ? 'note' : 'bracket'
        }
      }
      if (slotOuter > 0) {
        // adj421：槽预分——每小节的富余 = 槽宽 −（本体 + 小节线占位），小于 0 即自然宽（富余 0）
        for (let b = row.start; b < row.end; b++) {
          extraWByBar[b] = Math.max(0, slotOuter - (segNatW[b] + barOuter[b]))
        }
      } else if (refLineX) {
        // adj940：逐小节反解——让"第 i 根线"落在上一行第 i 根线的位置（末根贴右内容界）
        const rightContentX = page.width - config.margin_right
        const plan: number[] = new Array(segs.length).fill(0)
        let cursor = config.margin_left // 本小节内容左缘（绝对 x）；与放置处 `curX` 同一口径
        for (let b = row.start; b < row.end; b++) {
          const off = lineOffOf(b)
          const outer = lineOuterOf(b)
          const natAdv = segNatW[b] + nondurByBar[b]
          const refX = refLineX[b - row.start]
          let adv = natAdv
          if (refX !== undefined) {
            const aim = b === row.end - 1 ? Math.min(refX, rightContentX - lineHalfOf(b)) : refX
            adv = Math.max(natAdv, aim - cursor - off)
          }
          plan[b] = adv - natAdv
          cursor += adv + outer
        }
        // 越界闸门（adj925 的口径保留）：整行右缘必须落在页内容区里，否则整体放弃对齐
        if (cursor <= config.margin_left + availW + 0.01) {
          for (let b = row.start; b < row.end; b++) extraWByBar[b] = plan[b]
        }
      }
    }
    // 音符/增时线在「撑满(全局 W)」或「自然+小节对齐(per-bar extra)」下的可分配宽
    // adj427：段边界所需空间已改为记在**小节线**上（见上 SEG_BOUNDARY_PAD + segPadTotal 进
    // nonDurPad）——不再给音符加权，从而**各小节每拍占宽保持均匀**（等比缩放）。
    const extraOf = (barIdx: number, elDur: number): number => {
      if (stretch) return totalDur > 0 ? (elDur / totalDur) * W : 0
      return segDurSum[barIdx] > 0 ? (elDur / segDurSum[barIdx]) * extraWByBar[barIdx] : 0
    }

    // adj288：每音符每拍时值宽 + 每小节首/末音符每拍宽（供小节线间距自适应收紧）
    const segFirstPb: (number | undefined)[] = new Array(segs.length).fill(undefined)
    const segLastPb: (number | undefined)[] = new Array(segs.length).fill(undefined)
    /** adj435：本曲行的段层拍需求（重叠区按多声部方式取"两层更密"的需求） */
    const segNeedsS = segBeatNeedsOf(groupIndex)
    for (const n of noteList) {
      const noteElDur = n.noteDur + (n.hasDot ? n.dotDur : 0)
      const noteElW =
        n.noteBodyW + (n.hasDot ? n.dotBodyW : 0) + extraOf(n.barIdx, noteElDur)
      n.perBeatW = noteElDur > 0 ? noteElW / noteElDur : 0
      if (segFirstPb[n.barIdx] === undefined) segFirstPb[n.barIdx] = n.perBeatW
      segLastPb[n.barIdx] = n.perBeatW
    }

    /**
     * adj435 / adj629m（空间优先）：**重叠区按多声部方式算占宽** —— 段层与主旋律在包络内上下重叠，
     * 等价一个多声部块：每拍占宽取"两层里更密那一层"的需求（时值优先路径同规则，
     * 见 `placeMusicRow` 里 `beatsInfo[p].minDur` 的合并；多声部块本身用 `allocatePerBeats`）。
     *
     * 做法：按基准每拍宽找出"段层更密"的拍与缺口，把缺口并入音符本体宽，并从富余里**等量扣除**
     * （`W = availW − durBodySum − nonDurPad`）⇒ **行总宽不变、不溢出**，
     * 只是把富余从"均匀分摊"改成"优先满足密集拍"。
     *
     * adj629m（用户要求）：缺口必须真的落到**放置**上——此前它只写回 `perBeatW`（只影响小节线间距），
     * 音符占宽仍按均匀富余算 ⇒ 段层密的拍根本没变宽（用户报「上下拍子看着没对齐」、
     * 段内 16 分音符被挤成 7px），也就是说这条"多声部规则"在空间优先路径上**一直是空转的**。
     * 现在缺口按音符记进 `segAddOfNote`，放置时直接加进该音的本体宽。
     */
    const segAddNote = new Map<(typeof noteList)[number], number>()
    const segAddAug = new Map<(typeof noteList)[number], number[]>()
    // 每小节的曲行起始拍（前缀和）——把 (barIdx, beatPos) 映射到**曲行全局拍**；
    // 段层拍需求与 tp 锚点判定都要用同一份绝对拍位。
    const barBase: number[] = []
    {
      let acc = 0
      for (let b = 0; b < segs.length; b++) {
        barBase[b] = acc
        for (const t of segs[b]?.notes ?? []) {
          if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') acc += tokenDuration(t)
        }
      }
    }
    /**
     * adj1361：替谱段每拍的最小墨迹占宽之和（按 `segBeatNeedsOf` 同一个“贴整拍”口径分组）。
     * 替谱锚点对齐的是主音**数字位**；主音块居中时数字左侧的留白吃掉了锚点到格右端的空间
     * （追光者 `bp1.5` 留白 5.8px、adj656 末拍留白 13.65px），替谱 16 分因此被挤到 < 9.2px。
     * 这里只做判定数据：仅当该拍替谱所需宽 > 主音数字位右侧的格宽时，宿主音才左对齐；
     * 普通主音、AJ2/Y3 之类 bz 段不受影响。
     */
    const tpBeatSum = new Map<number, number>()
    {
      const grp = result.groups[groupIndex]
      for (const s of grp ? computeSegments(grp.music.tokens) : []) {
        if (s.type !== 'tp') continue
        let beat = 0
        for (const t of s.tokens) {
          if (t.kind !== 'note' && t.kind !== 'rest' && t.kind !== 'rhythm') continue
          const d = tokenDuration(t)
          const b = s.startBeat + (Math.abs(beat - Math.round(beat)) < 1e-3 ? Math.round(beat) : Math.floor(beat + 1e-9))
          const w = minNoteW(m.noteSize, t.kind === 'note' || t.kind === 'rhythm' ? noteExtraW(t, m.noteSize, accInk) : 0)
          tpBeatSum.set(b, (tpBeatSum.get(b) ?? 0) + w)
          beat += d
        }
      }
    }
    if (segNeedsS.size > 0) {
      /** 本拍目标每拍宽：与断行需求同源（`segBeatTargetOf`，含 bz 的 sumMin 口径） */
      const targetOf = (gb: number): number => segBeatTargetOf(segNeedsS.get(gb), m.noteSize)
      /**
       * adj1361：段层的拍需求必须落到**每个主旋律拍元**上——
       *  · 音符本体（含附点/增时线之前的数字格）；
       *  · 增时线自己（`1-` 的第二拍由增时线承担；旧实现只按"主音起点"分组，增时线那拍永远拿不到补宽，
       *    段层在长音后半拍就被压成 4~8px）。
       * 额外宽从该行/该小节的富余里等量扣除（行总宽不变），迭代到目标拍宽真正等于 target。
       */
      const computeAdds = (): { total: number; perBar: Map<number, number> } => {
        segAddNote.clear()
        segAddAug.clear()
        let total = 0
        const perBar = new Map<number, number>()
        const put = (n: (typeof noteList)[number], add: number) => {
          total += add
          perBar.set(n.barIdx, (perBar.get(n.barIdx) ?? 0) + add)
        }
        for (const n of noteList) {
          const noteElDur = n.noteDur + (n.hasDot ? n.dotDur : 0)
          const gbNote = (barBase[n.barIdx] ?? 0) + Math.floor(n.beatPos + 1e-9)
          const t0 = targetOf(gbNote)
          if (t0 > 0 && noteElDur > 0) {
            const base = n.noteBodyW + (n.hasDot ? n.dotBodyW : 0) + extraOf(n.barIdx, noteElDur)
            const add = Math.max(0, t0 * noteElDur - base)
            if (add > 1e-9) {
              segAddNote.set(n, add)
              put(n, add)
            }
          }
          if (n.augCount > 0) {
            const arr = new Array<number>(n.augCount).fill(0)
            for (let a = 0; a < n.augCount; a++) {
              const gbAug = (barBase[n.barIdx] ?? 0) + Math.floor(n.beatPos + n.noteDur + a * n.augDur + 1e-9)
              const t = targetOf(gbAug)
              if (t <= 0 || n.augDur <= 0) continue
              const base = augBodyW(m.noteSize) + extraOf(n.barIdx, n.augDur)
              const add = Math.max(0, t * n.augDur - base)
              if (add > 1e-9) {
                arr[a] = add
                put(n, add)
              }
            }
            if (arr.some((x) => x > 0)) segAddAug.set(n, arr)
          }
        }
        return { total, perBar }
      }
      const W0 = W
      const baseExtra = extraWByBar.slice()
      let res = computeAdds()
      for (let it = 0; it < 6 && res.total > 1e-9; it++) {
        if (stretch) {
          W = Math.max(0, W0 - res.total)
        } else {
          for (let b = 0; b < extraWByBar.length; b++) {
            extraWByBar[b] = Math.max(0, baseExtra[b] - (res.perBar.get(b) ?? 0))
          }
        }
        const next = computeAdds()
        if (Math.abs(next.total - res.total) < 0.01) {
          res = next
          break
        }
        res = next
      }
      for (const n of noteList) {
        const noteElDur = n.noteDur + (n.hasDot ? n.dotDur : 0)
        const noteElW =
          n.noteBodyW + (n.hasDot ? n.dotBodyW : 0) + (segAddNote.get(n) ?? 0) + extraOf(n.barIdx, noteElDur)
        n.perBeatW = noteElDur > 0 ? noteElW / noteElDur : 0
      }
      // 重算每小节首/末音符每拍宽（供小节线间距收紧用）
      segFirstPb.fill(undefined)
      segLastPb.fill(undefined)
      for (const n of noteList) {
        if (segFirstPb[n.barIdx] === undefined) segFirstPb[n.barIdx] = n.perBeatW
        segLastPb[n.barIdx] = n.perBeatW
      }
    }
    // adj314：小节线一侧间距 = 1/2 音符字体宽度 barlinePad(noteSize)（用户规则 A）——
    // 不随音符占宽(W)放大，宽松时避免"空上加空"、压缩时仍能区分小节；
    // 间距随字号比例缩放，要调整只改 spacing.ts 的 barlinePad。
    const barGapSide = () => barlinePad(m.noteSize)

    // ---- 小节线几何（与既有 matchMusicRow 一致） ----
    const barNoteY = yTop + m.noteSize * 1.1
    const bs = noteScaleOf(m.noteSize)
    const yTopBar = r1(barNoteY - 18.4 * bs)
    const yBottomBar = r1(barNoteY + 4.5 * bs)

    // adj285：空间优先直接把 note.x 设为「音符块段左缘」（数字左对齐于此，数字中心=段中心），
    // 不复用 placeNoteAt 的「中心-6」偏移——否则数字在段内不居中，音符块左右三段留空不均。
    const placeNoteSpace = (
      t: Extract<MusicToken, { kind: 'note' | 'rest' | 'rhythm' }>,
      segList: { x: number; perBeat: number; beats: number; el?: 'note' | 'aug' | 'dot' }[],
      noteX: number,
      noteW: number,
      rightX: number,
      slotIndex: number,
      beatPos: number,
      barIndex: number,
      /** adj1323：本组真实小节序号（`barIndex` 是 seg 下标，行首空 seg 会多 1） */
      measureIndex: number,
      /** adj627：本音当下生效的调号（临时转调之后会变；缺省 = 描述头调号） */
      keyAt: number = keySemitone,
      /** adj732：本音最左墨迹（= 数字左缘 − 左伸量；段内块的 `blockX`）——见 `PlacedToken.inkLeftX` */
      inkLeftX?: number,
      /** adj1324：本音最右墨迹（含附点/增时线/后倚音/`&hx` 滑音）——流线谱小节线锚点用 */
      inkRightX?: number,
    ) => {
      const dur = tokenDuration(t)
      const id: LayoutId = { page: pageIndex, voice, group: groupIndex, index: noteCounter }
      // adj1361：有左伸墨迹（变音角标/前倚音/滑音）时，数字左缘按**块左缘（0.1 网格）**
      // 加完整左伸量落位，不再把数字 x 单独 r1 —— 否则角标墨迹左缘会出现 0.05 级舍入差
      // （adj647 要求「数字 x + 角标墨迹左偏 = 段左缘」；左伸量本身不是 0.1 整）。
      const xStored = inkLeftX !== undefined ? r1(inkLeftX) + (noteX - inkLeftX) : r1(noteX)
      pages[pageIndex].notes.push({
        id,
        token: t,
        x: xStored,
        y: r1(yTop + m.noteSize * 1.1),
        width: r1(noteW),
        rightX: r1(rightX),
        ...(inkLeftX !== undefined ? { inkLeftX: r1(inkLeftX) } : {}),
        ...(inkRightX !== undefined ? { inkRightX: r1(inkRightX) } : {}),
        duration: dur,
        beatPos,
        barIndex,
        measureIndex,
        segments: segList,
        audioPitch: toPlayable(t) ? pitchToName(t.pitch, t.octaveShift, t.accidental, keyAt) : null,
        playable: toPlayable(t),
      })
      lyricMaps.forEach((map, row) => {
        const ch = map.get(slotIndex)
        if (!ch) return
        pages[pageIndex].lyrics.push({
          id,
          char: ch,
          x: r1(noteX + halfDigitW(m.noteSize) - geciSize / 2),
          y: r1(lyricRowY(yTop, m.noteSize, sp, geciSize, row, curTpExtras)), // adj629：含替谱层高度
          line: row, // adj629g：歌词行序号（预览虚线据此选 quci / cici）
          slotW: r1(noteW),
        })
      })
      noteCounter++
      return dur
    }

    // ---- 放置 ----
    let curX = config.margin_left + (leadOutsideBar !== null ? leadExtra : 0)
    let barCursor = 0
    let noteCursor = 0
    /**
     * adj940（取代 adj355 的 `measureContentW`）：本行各小节的**小节线实位**（按行内相对下标）——
     * 交给下一行当对齐基准。记的是**实际算出来的 `lineX`**（不是"内容宽 + 假设偏移"），
     * 所以本行的线组是什么类型、间距被怎么调过，下一行都不会错。
     */
    const rowLineX: (number | undefined)[] = new Array(Math.max(0, row.end - row.start - leadingEmpty)).fill(undefined)
    for (let b = row.start; b < row.end; b++) {
      const seg = segs[b]
      const isEmptyLead = leadingEmpty === 1 && b === row.start
      if (!isEmptyLead) {
        // adj1361：本小节最后一个占位项不追加 gap（它到小节线由 barlinePad 保证）
        const lastItemTok = [...seg.notes].reverse().find(
          (x) => x.kind === 'note' || x.kind === 'rest' || x.kind === 'rhythm' || x.kind === 'bracket',
        )
        for (const tok of seg.notes) {
          if (tok.kind === 'note' || tok.kind === 'rest' || tok.kind === 'rhythm') {
            const n = noteList[noteCursor++]
            const noteElDur = n.noteDur + (n.hasDot ? n.dotDur : 0)
            // adj629m：段层更密的拍拿到的额外宽（`segAddOfNote`）在这里真正落到占宽上
            // adj674：段层大括号的预留宽（`bracePads.tail`）同样落到块宽上（推后包络之后的内容）
            const noteElW =
              n.noteBodyW +
              (n.hasDot ? n.dotBodyW : 0) +
              extraOf(n.barIdx, noteElDur) +
              (segAddNote.get(n) ?? 0) +
              (bracePads.get(n.t)?.tail ?? 0)
            // adj674：包络首音之前的预留（左括号让位）
            const braceLead = bracePads.get(n.t)?.lead ?? 0
            if (braceLead > 0) curX += braceLead
            // 音符块段左缘：带附点时与附点三段留空分散（音符块靠左）；
            // 无附点时音符块内容在时值宽度 noteElW 内居中（左右等留空）
            let blockX = curX
            let dotCX = 0
            if (n.hasDot) {
              const g = Math.max(0, (noteElW - n.noteBodyW - n.dotBodyW) / 3)
              blockX = curX + g
              /**
               * adj982（**用户截图实报**）：替谱段里的附点**偏靠右、贴上 `&ykh` 的右括号**。
               *
               * 根因：这里把格内余白**三等分**（左一份、数字与附点之间一份、右一份）——
               * 格子一宽（段层为对齐主旋律常被撑开），"数字与附点之间"那份就跟着变大，
               * 附点被推到格子右端，紧挨着后面那个括号 ✗。
               *
               * 口径：附点**属于数字**，必须贴紧数字右缘 —— 与**主旋律**同一个间隙函数
               * `DOT_AFTER_DIGIT_GAP`（主旋律那条路见上面 `space.hasDot` 的分支）。
               * adj1361：主旋律与段层统一成**直接贴紧**（不再 Math.min/Math.max 二选一）：
               * 宽格时旧三等分把附点推到 12.4px 外，窄格时旧 min 又会把净距压到 1.90px；
               * 两种情形都应由行宽预算保证「数字 + 净距 + 附点」放得下，附点位置只由数字右缘决定。
               * 余白全部留在附点与格子右端之间（数字 x 与主旋律同拍对齐律不变）。
               */
              const dotGap982 = DOT_AFTER_DIGIT_GAP(m.noteSize)
              dotCX = blockX + n.noteBodyW + dotGap982 + n.dotBodyW / 2
              /*
               * adj1361（用户 2026-12-30 口径）：音符较密、附点右侧余量小于左侧时，
               * 让附点在「数字墨迹右缘」与「本格右缘」之间居中，不再死守固定间距把附点顶到
               * 后一个元素上。格子够宽时仍走上面的固定贴紧公式，不影响正常谱面。
               */
              const leftInkEdge = blockX + n.noteBodyW
              const rightCellEdge = curX + noteElW
              const dotL = dotCX - n.dotBodyW / 2
              const dotR = dotCX + n.dotBodyW / 2
              if (rightCellEdge - dotR < dotL - leftInkEdge) {
                // 居中不能吃掉左侧最小墨迹间隙：以「数字右缘 + INK_GAP + 半附点」为下限。
                dotCX = Math.max(leftInkEdge + INK_GAP + n.dotBodyW / 2, (leftInkEdge + rightCellEdge) / 2)
              }
            } else {
              // 段层宿主音若带增时线（如 `1-` 上叠 `{bz 8 8 8 5/ 3/}`），数字居中会让
              // 段层首拍只拿到补宽的右半；这里仅在“宿主有增时线且段层确实补了宽”时左对齐，
              // 把补出的宽度完整让给段层拍格。其余主音仍居中，避免 AJ2/adj657 等对齐回归。
              // adj1361：居中时数字左留白会吃掉段层首拍；仅当右侧邻居也是左对齐（带增时线
              // 且段层补宽）时，左留白没有“下一音左留白”来补回，宿主音才改左对齐。
              // 例：没烦恼 `5,` 宿主拍 + 下一音 `6,--` 左对齐；AJ2 的 `5` 后接居中的 `6/`，
              // 两端左留白互相抵消，保持居中才不会破坏 2:1:1。
              const nextNote = noteList[noteCursor]
              const nextLeads = nextNote !== undefined && nextNote.barIdx === n.barIdx && segAddNote.has(nextNote) && nextNote.augCount > 0
              const leftPad = Math.max(0, (noteElW - n.noteBodyW) / 2)
              const gbNote = (barBase[n.barIdx] ?? 0) + Math.floor(n.beatPos + 1e-9)
              // adj1361：替谱宿主音的数字位到格右端不够放本拍替谱时，左对齐把整块让给替谱。
              const tpLead = segAddNote.has(n) && (tpBeatSum.get(gbNote) ?? 0) > noteElW - leftPad + 0.01
              const leadToSeg = (segAddNote.has(n) && (n.augCount > 0 || nextLeads)) || tpLead
              blockX = leadToSeg ? curX : curX + leftPad
            }
            const segments: { x: number; perBeat: number; beats: number; el?: 'note' | 'aug' | 'dot' }[] = []
            // adj1361（望月 r705）：无附点音符的本体拍格 = 本段起点 `blockX` 到段右缘 `xCursor`，
            // 必须含本拍 `extraOf` 富余与 `segAddNote` 段层补宽（旧写法只记 `noteBodyW`，居中时
            // 格宽被算成自然宽，空间优先下 `3---` 的拍 0 格只有 10.7、段层休止 9.1 只剩 1.6 间隙）；
            // 用实际格跨度，居中/左对齐两种块的 perBeat 都与 beatToX 的格一致。
            const notePerBeat = (curX + noteElW - blockX) / n.noteDur
            segments.push({ x: r1(blockX), perBeat: r1(notePerBeat), beats: n.noteDur, el: 'note' })
            if (n.hasDot) segments.push({ x: r1(dotCX), perBeat: r1(n.dotBodyW / n.dotDur), beats: n.dotDur, el: 'dot' })
            let xCursor = curX + noteElW
            for (let a = 0; a < n.augCount; a++) {
              // adj1361：段层在增时线那一拍的缺口（`segAddAug`）必须落到增时线元素本身上，
              // 否则预算已从行宽里扣走（`computeAdds` 的 `total`），放置却仍用旧窄宽，
              // 段层 16 分在长音后半拍会被压到 4~8px。
              const augElW = augBodyW(m.noteSize) + extraOf(n.barIdx, n.augDur) + (segAddAug.get(n)?.[a] ?? 0)
              // perBeat = 实际每拍宽（段宽 = augElW）⇒ 这条增时线的**格** = 该元素自身占宽
              // （字符本身**不再在格内居中**：`adj905w` 起按"格左缘 + 数字的格内偏移"左对齐）
              segments.push({ x: r1(xCursor), perBeat: r1(augElW / n.augDur), beats: n.augDur, el: 'aug' })
              xCursor += augElW
            }
            // adj396：带增时线/附点的后倚音排在**增时线/附点之后**——占位接在尾部（渲染同位置）
            xCursor += n.grTailW
            // 音符实际占位宽（不含括号）：音符块段（含附点三段留空）+ 增时线 + 尾部倚音
            const actualW = xCursor - curX
            const rightX = xCursor // 音符实际占位右端
            // &hx（滑音箭头）无时值元素：依附其前的带时值元素之后，本体宽占位
            if (n.hasHx) xCursor += hxBodyW(m.noteSize)
            // 段左缘 blockX；数字左缘右移 变音角标(accW)+前倚音(leftExt)+实测左伸(inkDigitLead)，
            // 给角标/倚音腾位，并让实测数字墨迹左缘落回槽左缘 blockX（adj1361 批 7 宽字体回灌）
            const inkMetricsOn = getInkMetrics() !== undefined
            const digitLead = inkDigitLead(m.noteSize)
            const digitLeft = blockX + n.accW + n.leftExt + digitLead
            /**
             * adj1324：最右墨迹。用户口径：倚音、滑音等修饰符的墨迹算在该音符里，
             * 流线谱小节线不能从这些记号中间切过去。
             * adj1361 批 7（宽字体回灌）：墨迹右缘取与 `noteTailInkRightX` 同源的几何右缘——
             * 数字槽右（`digitLeft + 槽宽 − lead`）、附点最右圆心 + 半径、末条增时线 `x + augBodyW`、
             * 以及已计入 `xCursor` 的后倚音/`&hx`——四者取最大，不再只看名义段右 `rightX`。
             * 否则宽字体下末条增时线/附点会越过 `xCursor`，紧随的 `&ykh`/小节线落进墨迹。
             * 无实测（Node/CLI/旧调用）保持批 6 的旧式（回灌只作用于有真字体实测的排版）：
             * 旧式本身含「有尾墨迹取 rightX、无尾墨迹取 digitSlotW 槽右」的保守估计，
             * 改成新式会把默认字体的推进量在 0.1 网格上累积变宽，末行对齐差 1.5px（adj940 实测）。
             */
            let inkRight: number
            if (inkMetricsOn) {
              const rDot = DOT_R_DOT * noteScaleOf(m.noteSize)
              let tailInkRight = digitLeft + digitSlotW(m.noteSize) - digitLead
              if (n.hasDot) tailInkRight = Math.max(tailInkRight, r1(dotCX) + (n.t.dots - 1) * 2 * rDot + rDot)
              for (const sg of segments) if (sg.el === 'aug') tailInkRight = Math.max(tailInkRight, sg.x + augBodyW(m.noteSize))
              inkRight = r1(Math.max(xCursor, tailInkRight))
            } else {
              const hasTailInk = n.hasDot || n.augCount > 0 || n.grTailW > 0
              inkRight = n.hasHx ? xCursor : hasTailInk ? rightX : digitLeft + digitSlotW(m.noteSize)
            }
            placeNoteSpace(n.t, segments, digitLeft, actualW, rightX, n.slotPos, n.beatPos, b, measureIndexOfSeg[b] ?? 0, keysAt[b] ?? keySemitone, blockX, inkRight)
            // adj394：记录该音符的停靠点（数字槽中心 / 末时值元素右缘；rightX 已含增时线与附点占宽）
            dynAnchors.push({ center: r1(digitLeft) + halfDigitW(m.noteSize), end: r1(rightX) })
            // adj1361：非末项推进量含右侧最小墨迹间隙；实际墨迹 `inkRight` 仍按块本身算，不把间隙算进墨迹
            // adj1361 批 7：宽字体下尾部实测墨迹（增时线/附点/后倚音）可能略超出名义段右 `xCursor`，
            // 推进点取「段右与真实墨迹右缘的较大者」并**向上量化到 0.1 网格**——否则舍入会把间隙蚕食到
            // 1px 以下（宽字体语料实测 0.1~0.9px 不足），紧随其后的 `&ykh`/`&hx` 也会落进墨迹里。
            // 无实测仍用旧式推进（xCursor 是未取整值，取整只对宽字体回灌启用）。
            const advanceTo = inkMetricsOn ? gridCeil10(inkRight + (tok === lastItemTok ? 0 : inkGap())) : xCursor + (tok === lastItemTok ? 0 : inkGap())
            curX = advanceTo
          } else if (tok.kind === 'bracket') {
            // adj294：&zkh/&ykh 独立括号标记——占宽、按源码序列序插位、不影响音符
            // adj375：&hx 呼吸记号同样走这条独立标记通道（宽度按 code）
            const bw = markBodyW(tok.code, m.noteSize)
            // adj1361：括号整体平移，把留白从靠线一侧挪到靠音符一侧（&zkh 左移、&ykh 右移）；
            // 本小节末项（`tok === lastItemTok`）不右移——否则行末撑满时小节线钉在右边界，
            // 会把右括号墨迹到线的净距压到 1px（一生所爱/乱红实测）。
            let bracketShift = tok.dir === 'close' && tok !== lastItemTok ? m.noteSize * 0.25 : 0
            // adj1361：`|&zkh` 左括号必须让开前一根小节线的墨迹，按线墨迹右界 + 呼吸间隙夹紧
            if (tok.code === 'zkh' && tok.dir === 'open') {
              const prevBarLine = pages[pageIndex].barlines[pages[pageIndex].barlines.length - 1]
              if (prevBarLine !== undefined && Math.abs(prevBarLine.yTop - yTop) < m.noteSize * 2) {
                // 渲染端括号是居中的字字形，实际笔画比布局 width 更宽，额外留出左右溢出
                // 与 &ykh 的视觉净距对称：括号字形有约 0.25em 左伸，额外再让 0.5em
                const needAfterBar = prevBarLine.x + barlineTotalW(prevBarLine.type) / 2 + barlinePad(m.noteSize) + m.noteSize * 0.5
                if (curX < needAfterBar) curX = needAfterBar
              }
            }
            /**
             * adj1324：拍号后紧跟 `&zkh` 时，布局的 meter gap 在少数行没有落到
             * 括号起点（跨组/行首空 seg）。这里以“当前行最后一根 p 小节线”为准，
             * 把左括号强制推过拍号文字 + 括号宽 + 4px。
             */
            if (tok.code === 'zkh' && tok.dir === 'open') {
              const prevBar = pages[pageIndex].barlines[pages[pageIndex].barlines.length - 1]
              if (
                prevBar?.comment !== undefined &&
                Math.abs(prevBar.yTop - yTop) < m.noteSize * 2 &&
                /p\s*:/i.test(prevBar.comment)
              ) {
                const need = prevBar.x + (meterGapRight(prevBar.comment, m.noteSize) ?? 0) + bw + 4
                if (curX < need) curX = need
              }
            }
            // adj1361 批 7：括号起点先量化到 0.1 网格，推进量从「已落位的括号墨迹右缘」
            // （`x + r1(bw)/2`）再向上取网格加最小间隙——防止 r1 舍入吃掉 0.05~0.1px 间隙。
            // 无实测仍用旧式（起点不取整、推进 bw+shift+gap），与批 6 逐位一致。
            const inkMetricsOnB = getInkMetrics() !== undefined
            const bracketStart = inkMetricsOnB ? gridCeil10(curX) : curX
            const bracketX = r1(bracketStart + bw / 2 + bracketShift)
            const bracketW = r1(bw)
            page.brackets.push({
              code: tok.code,
              dir: tok.dir,
              x: bracketX,
              yTop: r1(yTop + m.noteSize * 0.7),
              width: bracketW,
              voice,
              group: groupIndex,
            })
            /**
             * adj1361（修正 adj1324）：`&hx`/`&ykh` 是独立墨迹元素，**不能并入前一音符的墨迹**
             * （此前把 prevNote.inkRightX 写成括号右缘，墨迹检查会自指成 5px「重叠」，播放色块也
             * 把括号算成音符）。小节线位置由下面的 curX 推进保证不切括号：
             * curX 已越过括号占位（bw + 右括号 0.25 字号让位），小节线在其后另加 gap 落位。
             */
            // adj1361：右括号（&ykh）字形有右侧溢出，占位后额外留 0.25 字号，
            // 否则后续小节线会贴到括号笔画上。
            if (inkMetricsOnB) curX = gridCeil10(bracketX + bracketW / 2 + (tok === lastItemTok ? 0 : inkGap()))
            else curX += bw + bracketShift + (tok === lastItemTok ? 0 : inkGap())
          }
        }
      }
      // 该 seg 末尾小节线（非时值元素）
      if (seg.bar && barList[barCursor] && barList[barCursor].bar === seg.bar) {
        const bk = barList[barCursor]
        // adj315：间距只朝向有音符的一侧——行首/行末背对音符那侧不设间距（贴边）。
        // 中间小节线左侧/右侧各 barlinePad；行首（左侧无音符）gapL=0；行末（atEnd）gapR=0。
        // adj427：段边界线再各加 segPadL/segPadR（给段层的大括号/圆括号腾出内侧空间）
        // adj1323：`|/`（零占位隐藏）与行首 voltaOnly 注释不画线也不占位；
        // `|*` 仍按“不画但占位”处理。
        const zeroBar = bk.bar.voltaOnly === true || bk.bar.type === '|/'
        const barW = zeroBar ? 0 : barlineTotalW(bk.bar.type)
        const lastTokOfSeg = segs[b]?.notes[segs[b].notes.length - 1]
        const endsCloseBracket = lastTokOfSeg?.kind === 'bracket' && lastTokOfSeg.dir === 'close'
        // adj1361：末尾 &ykh 与普通音符一样，和小节线保持 barlinePad 净距（两种布局同口径）
        const gapL = (zeroBar || segLastPb[b] === undefined ? 0 : endsCloseBracket ? barlinePad(m.noteSize) : barGapSide()) + segPadL[b]
        let gapR = (zeroBar || bk.atEnd ? 0 : barGapSide()) + segPadR[b]
        // adj357：临时节拍（|"P:2/4"）在小节线右侧画分数——右侧占位须含「分数半宽×2 + 2×s 起始 + 2px 末距」，
        // 空间优先路径原用固定 barGapSide（不含分数宽），导致分数压到下一小节音符；此处补足。
        // adj398：该间距同时计入上方 nonDurPad 预算（同源函数 meterGapRight），否则行内容右溢。
        const isLeadAnnoBar =
          b === row.start && zeroBar &&
          (bk.bar.comment !== undefined || bk.bar.keyChange !== undefined)
        const meterGap = isLeadAnnoBar ? null : meterGapRight(bk.bar.comment, m.noteSize)
        if (meterGap != null) gapR = Math.max(gapR, meterGap + zkhExtraAfterBar(segs, b, m.noteSize))
        if (isLeadAnnoBar) {
          const base = bk.bar.comment !== undefined ? (meterGapRight(bk.bar.comment, m.noteSize) ?? 0) : 0
          gapR = Math.max(
            gapR,
            base + zkhExtraAfterBar(segs, b, m.noteSize),
            bk.bar.comment !== undefined ? Math.round(m.noteSize * 2) : 0,
          )
        }
        // adj314：小节线占位用「线自身宽 + 两侧动态间距」，不再叠加 barlineSpace 固定 +8 空隙——
        // 否则一侧间距被撑到 ~8.5px，超过半个音符宽（4.03px）导致小节线间距过大。
        // 行首小节线（该侧无音符）：线左缘贴边（用线自身半宽）。
        const barHalf = zeroBar ? 0 : barW / 2
        // 行末小节线（atEnd）：撑满时右缘贴右边距，右侧不设间距；否则按左间距 + 中心推算（自然宽行尾留白）
        // adj398：行末线带临时节拍分数时，分数画在线右缘之后 → 线整体左移「分数占位」，分数右缘贴右边距
        let lineX = curX + gapL + barHalf
        if (bk.atEnd && stretch) {
          lineX = page.width - config.margin_right - barHalf - (meterGap ?? 0)
        }
        const bid: LayoutId = { page: pageIndex, voice, group: groupIndex, index: barCounter }
        // adj625：本 seg 的收尾小节线 = 「下一个算作小节的 seg」的左侧小节线（同 `placeMusicRow`）：
        // 那个小节在本行内才在此埋点，跨到下一行的由下一行的行首埋点负责。
          {
            const nc = nextCountedSeg(ord, b, row.end)
            // adj967b：同上 —— 幽灵末小节不画
            if (nc < row.end && isNumberedBar(ord[nc]) && !isGhostTrailingSeg(segs, nc)) {
              // adj967d：要标的是**本行第一个计数小节** ⇒ 左边界即"行首隐藏线" ⇒ 与行首那一档同口径
              if (nc === fcRow) pushRowStartBarNumber(ord[nc] as number, yBottomBar, voice, groupIndex, prevEndLine)
              // adj970：同上（空间优先路径）——这根线上有下方文本记号时，序号方框错开
              else
                pushBarNumber(ord[nc] as number, lineX, yBottomBar, voice, groupIndex, pageIndex, barNumberAvoid(ord[nc] as number, yBottomBar, bk.bar.marks))
            }
          }
        page.barlines.push({
          id: bid,
          type: bk.bar.type,
          marks: bk.bar.marks,
          voltaStart: bk.bar.voltaStart,
          voltaEnd: bk.bar.voltaEnd,
          voltaEndSlash: bk.bar.voltaEndSlash,
          voltaOnly: bk.bar.voltaOnly,
          comment: bk.bar.comment,
          // adj627：临时转调（`"d:..."`）
          keyChange: bk.bar.keyChange,
          ...(bk.bar.keyChange ? keyChangeFields(bk.bar.keyChange) : {}),
          x: r1(lineX),
          yTop: yTopBar,
          yBottom: yBottomBar,
          width: r1(m.barlineWidth),
        })
        barCounter++
        // adj940：把**实际**线位记下来（未取整的原值 —— 下一行按它反解，取整会造成 0.05px 漂移）
        const lineIdx = b - row.start - leadingEmpty
        if (lineIdx >= 0) rowLineX[lineIdx] = lineX
        curX += gapL + barW + gapR
        barCursor++
      }
    }
    // adj393/adj394：行尾解析渐强/渐弱（起点取所跟音符数字槽中心；`!` 写在 `-`/`.` 后则取该元素右缘；
    // 未写 `!` 者收尾于行末）
    const dynY = yTop + m.noteSize * 0.3 - (LAYER_GAP + DYN_HALF_H + SLUR_W / 2) * noteScaleOf(m.noteSize)
    for (const s of resolveHairpins(dynEvents, (i) => dynAnchors[i], config.margin_left + BAR_PAD, curX)) {
      page.dynamics.push({ x1: r1(s.x1), x2: r1(s.x2), y: r1(dynY), type: s.type, plus: s.plus })
    }
    // adj967：本行的行末小节线（给下一行的行首序号当锚点，见 `pushRowStartBarNumber`）
    {
      const lastX = rowLineX[rowLineX.length - 1]
      // adj970：同时记下这根线的 `marks` 与**本行**允许的方框顶上限（下一行行首序号挂过来时要错开）
      prevRowEndLine =
        lastX === undefined
          ? null
          : {
              x: lastX,
              y: yBottomBar,
              page: pageIndex,
              marks: barMarksAt(lastX, pageIndex),
            }
    }
    return rowLineX
  }

  /**
   * 处理一个单声部组。
   * adj925（用户裁定）：`isLastGroup` = 本组是**整份谱最后一个排版单元**（其最后一行即"末行"）——
   * 只有末行才看 `align_min_bars` 阈值，非末行一律两端对齐撑满。
   * adj935（**收窄**）：末行 = **整份谱的最后一行**（本组是最后一个单元**且**这是它的最后一行）；
   * "本曲部只有一行"**不再**算末行（多行谱里某段只有一行 ⇒ 一律撑满），
   * 它现在只决定 `adj421` 预分槽的生效范围（`singleRowOfScore`，需**整份谱只有一个单元**）。
   */
  const placeGroup = (groupIndex: number, voice: number, tokens: MusicToken[], lyrics: LyricLine[], startBar = 1, isLastGroup = false) => {
    const segs = splitBars(tokens)
    // adj625：本组每个 seg 的**全曲小节序号**（决定哪几个小节画方框序号）
    const ord = barOrdinalsOf(segs, startBar)
    // adj1323：每个 seg 的**真实小节序号**（0 起；组首空 seg = -1）
    const measureIndexOfSeg = ord.map((n) => (n === null ? -1 : n - startBar))
    // adj288：空间优先用「本体宽」判据断行，避免时长优先拍级 need 高估导致过早换行
    // adj1361：空间优先断行同时预估段层缺口，避免放置时缺口 > 富余造成右溢
    const rows =
      config.noteSpaceLayout === 'space'
        ? breakRowsSpace(segs, availW, m.noteSize, accInk, segBeatNeedsOf(groupIndex), config)
        : breakRows(segs, availW, m.noteSize, accInk, config.bar_gap, segBeatNeedsOf(groupIndex))
    const geciSize = config.geci_size
    const lyricMaps = buildLyricMaps(lyrics)

    // 预计算每行起始槽位
    const rowSlots: number[] = []
    let acc = 0
    const isNoteLike = (t: MusicToken) => t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm'
    /**
     * adj629：本视觉行覆盖的 token（供替谱层几何计算）。
     * 与上面 `rowSlots` 的取值口径一致：bars 行取整小节、碎片行取音符切片。
     */
    const rowTokensOf = (row: (typeof rows)[number]): MusicToken[] => {
      const out: MusicToken[] = []
      if (row.kind === 'bars') {
        for (let b = row.start; b < row.end; b++) out.push(...segs[b].notes)
      } else {
        out.push(...segs[row.segIdx].notes.slice(row.noteStart, row.noteEnd))
      }
      return out
    }
    /** adj629e：本视觉行里的替谱段（供 `tpGeometry`） */
    const rowTpSegsOf = (row: (typeof rows)[number]): SegmentInfo[] =>
      computeSegments(rowTokensOf(row)).filter((s) => s.type === 'tp')
    /**
     * adj668/adj670（用户要求）：「临时多声部通常只涉及部分行，**应该就这些行增加行间距**以容纳
     * 多出来的层，其它行不受影响」。这里直接按**行内 token 流**取非替谱段——段本来就只画在它
     * 包络起点所在的那一行，行内切片天然自洽。
     */
    const rowSegsOf = (row: (typeof rows)[number]): SegmentInfo[] =>
      computeSegments(rowTokensOf(row)).filter((s) => s.type !== 'tp')
    for (const row of rows) {
      rowSlots.push(acc)
      if (row.kind === 'bars') {
        for (let b = row.start; b < row.end; b++) {
          acc += segs[b].notes.filter(isNoteLike).length
        }
      } else {
        acc += segs[row.segIdx].notes.slice(row.noteStart, row.noteEnd).filter(isNoteLike).length
      }
    }

  /**
   * adj668（用户要求）：段层与主旋律的纵向间距（`PageConfig.segmentRowGap`，缺省回退
   * `SEGMENT_ROW_GAP_DEFAULT`）。单声部行与多声部块共用同一份（两处各写一份早晚会漂）。
   */
  const segGapOf = (type: 'bz' | 'dsb' | 'tp'): number =>
    type === 'tp'
      ? (config.segmentRowGap?.tp ?? SEGMENT_ROW_GAP_DEFAULT.tp)
      : type === 'dsb'
        ? (config.segmentRowGap?.dsb ?? SEGMENT_ROW_GAP_DEFAULT.dsb)
        : (config.segmentRowGap?.bz ?? SEGMENT_ROW_GAP_DEFAULT.bz)

  // adj199：参考每拍宽（前面曲部行的平均每拍宽，供未撑满行按小节线对齐）
  let refPerBeat: number | undefined
    rows.forEach((row, ri) => {
      const sp = spacingFor(config, pageIndex)
      // adj629e：本视觉行的替谱层几何（额外行高 + 各层 y）——行高与歌词 y 都用它
      curTpExtras = tpGeometry(rowTpSegsOf(row), config, m.noteSize, sp, lyrics.length, y).extras
      const rowH = lineHeightOf(config, m, sp, lyrics.length, tpExtrasTotal(curTpExtras))
      /**
       * adj668（用户要求）：「临时多声部通常只涉及部分行，**应该就这些行增加行间距**以容纳
       * 多出来的层」。`segmentRowExtra` 给"本行之上还要多少"（`up`）与"段层墨迹底伸出行底多少"
       * （`botInk`），后者含**下层音符的减时线层底 / 低八度点底**（adj686：否则曲部会压到歌词，
       * 用户第三张图）；不含段层的行 `extra` 为 0，位置一字不动。
       */
      const rowTokens = rowTokensOf(row)
      const segExtra = segmentRowExtra(rowSegsOf(row), rowTokens, m.noteSize, segGapOf)
      const segDown = Math.max(0, segExtra.botInk - (rowH - m.noteSize * NOTE_BASELINE_RATIO))
      // adj73：分页判定改为「放置前」且用完整行高——行不越界；
      // 首页/换页后首行 y 必小于 limit 不会误换；放不下时换页到新页放置（不再产生空页）
      if (y + segExtra.up + rowH + segDown > bottomLimit) {
        pageIndex = pages.length
        startPage()
        y = m.bodyTopH // 后续页不占描述头区域
      }
      y += segExtra.up // 先把上方空间让出来（段层上层伸到行顶之上）
      // adj284：空间优先（无括号 bars 行）走 placeMusicRowSpace；否则走时值优先。
      // 含 &zkh/&ykh 括号的行先行版回退时值优先（括号的空间优先占位后续再补）
      // adj286：空间优先已支持 &zkh/&ykh 括号占位，不再因括号回退时值优先
      const isSpace = config.noteSpaceLayout === 'space' && row.kind === 'bars'
      // adj421 + adj935：`adj421`（单行曲部按 align_min_bars 预分槽）的生效范围 = **整份谱只有一行**
      // —— 用户裁定「除了整份谱的最后一行，其它行一律撑满」⇒ 多行谱里"某段只有一行"**不再**算末行、
      // **不再**预分槽（那一行一律撑满）。所以这里传的是 `rows.length === 1 && unitCount === 1`
      // （本曲部只有这一行**且整份谱只有一个排版单元**），而不是原来那个 `rows.length === 1`。
      const singleRowOfScore = rows.length === 1 && unitCount === 1
      // adj925（用户裁定）+ adj935（**收窄**）：**本行是不是"整份谱的最后一行"** —— 只有末行才看
      // `align_min_bars` 阈值；本组是整份谱最后一个排版单元**且**这是它的最后一行才是末行。
      const isLastRow = isLastGroup && ri === rows.length - 1
      if (isSpace) {
        // adj940：上一行的**小节线实位**（跨组、跨页都不清空）当基准
        const lineX = placeMusicRowSpace(segs, row, groupIndex, voice, y, lyricMaps, geciSize, sp, rowSlots[ri], prevRowLineX, singleRowOfScore, isLastRow, ord, measureIndexOfSeg)
        if (lineX !== undefined) prevRowLineX = lineX
      } else {
        const pb = placeMusicRow(segs, row, groupIndex, voice, y, lyricMaps, geciSize, sp, rowSlots[ri], refPerBeat, prevRowLineX, singleRowOfScore, isLastRow, ord, measureIndexOfSeg)
        if (row.kind === 'bars' && pb !== undefined) refPerBeat = pb
      }
      y += rowH + segDown
    })
  }

  /**
   * adj601（用户要求）：**上一组多声部块的小节宽**——下一组在"自然对齐"（不撑满）时
   * 拿它作为**下限**，使两组的小节线尽量上下对齐；若本组某小节自然更宽，就用自然宽
   * （用户原话："第二组多声部，当自然对齐时，应尽量与上一组的小节线对齐，
   * 除非第二组的小节宽度比上一级对应小节宽"）。
   * 换页清空（跨页对齐没有意义）；中间夹了单声部行也不清（"上一组"就是上一个多声部块）。
   */
  let lastMultiBarW: readonly number[] | null = null
  /**
   * adj644：与 `lastMultiBarW` 同批记下的**每小节"内容右端 → 该小节线中心"的偏移**
   * （= 后间距/2，末小节取尾间隙/2）。对齐时要用它把"本块末小节线"与"上一组内小节线"
   * 的公式差补回来（原先是写死的 `barlinePad/2`，只在旧公式下成立）。
   */
  let lastMultiBarLineOff: readonly number[] | null = null

  /**
   * 多声部块：各声部按小节对齐纵向堆叠（块内小节等宽 + 时值等宽）。
   * adj925（用户裁定）：`isLastBlock` = 本块就是**整份谱的最后一行** —— 只有它才看
   * `align_min_bars` 阈值（`stretchBars`），非末行一律撑满。
   * adj935（用户裁定）：**本轮核过、未改** —— 多声部"一块即一行"，不存在"块内只有一行"，
   * 所以那处 `stretchBars = !isLastBlock || numBars >= config.align_min_bars` **本来就没有**
   * `singleRowGroup` 这一条（收窄末行口径不涉及它）。
   */
  /**
   * adj1361：多声部块**按小节拆行**（行宽统一预算）。
   * 旧实现把整块（例如 4 小节密集十六分）当成一行；自然宽/硬下限超过可用宽时，
   * 时值优先直接右溢、空间优先被 `shrink` 压到最小墨迹间隙以下 ⇒ 都出重叠/越界。
   * 这里用与放置同源的每小节硬下限估算：能放几小节就放几小节，剩下的拆成后续行；
   * 只有单小节自己就超宽时才保留单小节（由块内压缩/扩行口径处理）。
   */
  const multiBlockChunks = (
    parts: { segs: BarSeg[] }[],
    avail: number,
    noteSize: number,
    ink: AccidentalInkMetrics | undefined,
  ): [number, number][] => {
    const totalBars = Math.max(...parts.map((p) => p.segs.length))
    const barOf = (b: number): { w: number; bb: number } => {
      let mx = 0
      let bb = 1
      for (const p of parts) {
        const seg = p.segs[b]
        if (!seg) continue
        bb = Math.max(bb, Math.ceil(segBeats(seg)))
        let w = 0
        for (const e of segBeatMap(seg, noteSize, ink).values()) {
          w += e.minDur > 0 ? Math.max(BPW_NATURAL, minNoteW(noteSize, e.extra) / e.minDur) : BPW_NATURAL
        }
        for (const t of seg.notes) {
          if (t.kind === 'bracket') w += markBodyW(t.code, noteSize) + INK_GAP
        }
        mx = Math.max(mx, w)
      }
      return { w: mx, bb }
    }
    const chunkW = (a: number, b: number): number => {
      let w = BAR_PAD * 2 + (b - a - 1) * (barlineTotalW('|') + 2 * barlinePad(noteSize))
      let beats = 0
      for (let i = a; i < b; i++) {
        const q = barOf(i)
        w += q.w + NOTE_GAP * q.bb
        beats += q.bb
      }
      w += noteGapOf(Math.max(1, beats))
      return w
    }
    const chunks: [number, number][] = []
    let a = 0
    while (a < totalBars) {
      let b = a + 1
      while (b < totalBars && chunkW(a, b + 1) <= avail) b++
      chunks.push([a, b])
      a = b
    }
    return chunks
  }

  const placeVoiceBlock = (unit: Unit, startBar = 1, isLastBlock = false, barFrom = 0, barTo = -1) => {
    const geciSize = config.geci_size
    const sp = spacingFor(config, pageIndex)
    /**
     * adj967：多声部块 = 一"行"。它的**块首序号**沿用既有口径（画在"大括号与音符之间"那条空隙里，
     * 且只在整份谱最开头那个块才画，见下面 `fc === 0` 那处）⇒ **本块不用上一行的行末线**；
     * 但本块**结束时**要把自己的行末线写进 `prevRowEndLine`，好让紧随其后的那一行
     * （单声部行或下一个块）在行首轮到序号时能挂过来（与单声部两条路径同口径）。
     */
    prevRowEndLine = null
    // adj275：多声部括号占位（括号/注释在页面有效范围、音符内容区右移）；每组占位在 parts 后按注释长度独立计算
    const allParts = unit.groups.map(({ groupIndex, group }) => ({
      groupIndex,
      voice: group.music.voice,
      name: group.music.voiceName,
      segs: splitBars(group.music.tokens),
      lyricMaps: buildLyricMaps(group.lyrics),
      lyricRows: group.lyrics.length,
    }))
    const allBars = Math.max(...allParts.map((p) => p.segs.length))
    if (barTo < 0) {
      const chunks = multiBlockChunks(allParts, availW, m.noteSize, accInk)
      if (chunks.length > 1) {
        let sb = startBar
        chunks.forEach(([a, b], ci) => {
          placeVoiceBlock(unit, sb, isLastBlock && ci === chunks.length - 1, a, b)
          sb += b - a
        })
        return
      }
      barFrom = 0
      barTo = allBars
    }
    /** 本块实际覆盖的小节 → 歌词槽位偏移：歌词按全组槽位编号，切片后整体减去块首槽位 */
    const noteLikeCount = (segs: BarSeg[], a: number, b: number): number => {
      let n = 0
      for (let i = a; i < b; i++) {
        for (const t of segs[i]?.notes ?? []) {
          if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') n++
        }
      }
      return n
    }
    const parts = allParts.map((p) => {
      const off = noteLikeCount(p.segs, 0, barFrom)
      const cnt = noteLikeCount(p.segs, barFrom, barTo)
      const lyricMaps = p.lyricMaps.map((mp) => {
        const out = new Map<number, LyricChar>()
        for (const [k, v] of mp) if (k >= off && k < off + cnt) out.set(k - off, v)
        return out
      })
      return { ...p, segs: p.segs.slice(barFrom, barTo), lyricMaps }
    })
    // adj276：每组占位独立计算（按本组最长注释宽；无注释小、有注释大），括号与其曲/词部紧凑、不与上一组对齐
    const maxNameLen = parts.reduce((mx, p) => Math.max(mx, p.name ? p.name.length : 0), 0)
    const labelPad = maxNameLen * m.noteSize * 0.72
    // adj627：各声部"每小节生效调号"——转调指令写在小节线上，各声部同一根线写法一致；
    // 仍按各自的 segs 算（某声部若只在某处写了 `"d:..."`，以该声部自身的书写为准）
    const partKeys = allParts.map((p) => (effectiveKeysByGroup(p.groupIndex, p.segs) ?? []).slice(barFrom, barTo))
    /**
     * adj597（用户反馈"多声部的大括号与声部之间还有一些空白，其间距可以缩小一些"）：
     * 块首若以**拍首记号**（`&zkh` 等）开头，这个记号自己就会占出 `BRACKET_PAD` 宽的槽位
     * （拍首前置占位，该拍内容整体右移）——若块级留白照旧，就变成
     * 「大括号 →（空白 11px）→ 记号 → 音符」，比没有记号时多出一段看得见的空白。
     * 所以块级留白按该槽位宽度扣回来：**记号填进原本空着的位置，音符相对大括号的位置不变**。
     */
    let firstLeadMarkW = 0
    for (const p of parts) {
      const seg0 = p.segs[0]
      if (!seg0) continue
      const lead = collectMarkSlots(seg0, 0, Math.max(1, Math.ceil(segBeats(seg0))), m.noteSize).find(({ slot }) => slot.lead)
      if (lead) firstLeadMarkW = Math.max(firstLeadMarkW, lead.slot.w)
    }
    const numBars = Math.max(...parts.map((p) => p.segs.length))
    /**
     * adj625：块内每个小节格的**全曲小节序号**（null = 大括号后的行首小节线，不算小节）。
     * 多声部块内各声部共享同一批小节 ⇒ 整块共用一份序号（用户确认"全曲连续编号"）。
     */
    const ord: (number | null)[] = (() => {
      let n = startBar
      const out: (number | null)[] = []
      for (let b = 0; b < numBars; b++) {
        const exists = parts.some((p) => p.segs[b] !== undefined)
        const anyNotes = parts.some((p) => (p.segs[b]?.notes.length ?? 0) > 0)
        if (b === 0 && exists && !anyNotes) {
          out.push(null)
          continue
        }
        out.push(n++)
      }
      return out
    })()
    // adj1323：每个 seg 的真实小节序号（0 起；组首空 seg = -1）
    const measureIndexOfBlock = ord.map((n) => (n === null ? -1 : n - startBar))
    /**
     * adj625：块首序号要画在「大括号与音符之间」那条空隙里（用户口径），
     * 而这段留白原本固定 12px——括号自身占 3px、方框 ≈10px 宽 ⇒ 会压到括号上。
     * 打开该选项且**块首小节带序号**时，把空隙撑到 `barNumberGapNeed`（框宽 + 净距 + 括号厚）。
     */
    const blockGapNeed = showBarNo && isNumberedBar(ord[0]) ? barNumberGapNeed(ord[0] as number, m.noteSize) : 0
    /**
     * adj644：块首留白的地板值随字号缩放（原先是写死的 `14`，字号调大时不跟着走；
     * `1.08×字号` 在默认 13px 下 = 14.04，与旧值等价）。
     * 注意：**这个值不能按"块首是否要画序号"分档** —— 它是 adj601 跨块"小节线对齐"的基准，
     * 分档会让"本块首小节带序号"的块整体右移、与上一组错开（用户要求过"两组小节线尽量对齐"）。
     * 所以"括号离音符太远"改成**只挪括号**（见下面 `braceX`），音符位置一字不动。
     */
    const NUM_BOX_GAP_MIN = m.noteSize * 1.08
    const blockPad = labelPad + Math.max(NUM_BOX_GAP_MIN, blockGapNeed) - firstLeadMarkW
    const blockStartX = config.margin_left + blockPad
    const blockAvailW = availW - blockPad
    // 块内每拍宽 = 块可用宽 / 块总拍数（每小节取各声部最大拍数，adj15）
    let blockBeats = 0
    const barBeats: number[] = []
    for (let b = 0; b < numBars; b++) {
      let m = 0
      for (const p of parts) {
        const s = p.segs[b]
        if (s) m = Math.max(m, segBeats(s))
      }
      // adj250：块内每小节取整数拍（向上取整）——保证块内拍索引整数、各声部小节对齐
      const mb = Math.ceil(m)
      barBeats.push(mb)
      blockBeats += mb
    }
    // 块级每小节间隔空间与整体留白——**放在 barStartBeat 之后**算：
    // adj596 的「末尾记号让位」要用到每小节起始拍（见下面的 `endMarkPad`）
    // adj250：多声部块改用拍级每拍宽（allocatePerBeats，与单声部 bars 行一致）——
    // 小节线按切分后的拍子位置排列（不是对行宽平均分割）；>3 小节两端分散对齐（撑满）
    // 各小节块内起始拍（整数，barBeats 已向上取整）
    const barStartBeat: number[] = []
    {
      let acc = 0
      for (let b = 0; b < numBars; b++) {
        barStartBeat.push(acc)
        acc += barBeats[b]
      }
    }
    /**
     * adj596：每个小节的**末尾记号让位量**（该小节无末尾记号 = 0）。
     *
     * 背景（用户反馈）：第二组多声部末尾的 `&ykh` 与末小节线、附点叠在一起，而括号后面还有空。
     * 成因：独立记号画在「小节内容右端」，而小节线正是**以"小节内容右端"为中心**画的
     * （`lineX0 = 内容右端 + 后间隙/2`；行末那根后间隙为 0，还会被钳到页边距），
     * 其墨迹向左伸 `barlineTotalW/2`——`:|` 这类反复终止线更宽 ⇒ 记号的墨迹正好压上去。
     * 解法：**只把线推离**（记号与音符都不动，各声部记号仍纵向对齐）——
     * 该小节内容与其小节线之间补一段间隙：行末那根用「尾间隙」，
     * 中间那些用「加宽的小节间距」，两者都取 `2×endPad`，使线的中心恰好离内容右端 `endPad`。
     */
    const endMarkPad: number[] = []
    for (let b = 0; b < numBars; b++) {
      let pad = 0
      for (const p of parts) {
        const seg = p.segs[b]
        if (!seg) continue
        if (collectMarkSlots(seg, barStartBeat[b], barBeats[b], m.noteSize).some(({ slot }) => slot.atBarEnd)) {
          pad = Math.max(pad, barEndPadOf(seg.bar?.type))
        }
      }
      endMarkPad.push(pad)
    }
    /**
     * 块级每小节间隔空间：统一所有声部（取该小节线上类型；|/ 不占位），保证纵向对齐。
     *
     * adj644（用户反馈"小节线与前/后音符紧贴"）：**间距 = 线自身宽 + 两侧净间距 `barlinePad`**，
     * 与单声部同一口径（单声部 `barOuter = lineW + bp + max(bp, meterGap)`，线画在「内容右端 + 间距/2」⇒
     * 线墨迹左右各留 `barlinePad`）。此前多声部把整段间距只按 **一份** `barlinePad` 算、线又放在中点 ⇒
     * 线左右各只剩 ≈1.1px（单声部是 3.25px），密集谱面上就显出"紧贴"。
     * adj596：该小节以末尾记号收尾时按 `2×endPad` 加宽（**只增不减**，记号让位优先）。
     */
    const barTypeAt = (b: number): BarlineType => {
      for (const p of parts) {
        const s = p.segs[b]
        if (s?.bar) return s.bar.type
      }
      return '|'
    }
    /** 一条小节线的完整占位（线宽 + 两侧净间距）——与单声部 `barOuter` 同源 */
    const barSlotOf = (b: number): number => barlineTotalW(barTypeAt(b)) + 2 * barlinePad(m.noteSize)
    const gapSpaces: number[] = []
    for (let b = 0; b < numBars - 1; b++) {
      gapSpaces.push(Math.max(barSlotOf(b), 2 * endMarkPad[b]))
    }
    /**
     * 块级两端留白：两个 BAR_PAD + 各小节间距 + **末小节的行末尾间隙**。
     * adj644：末小节也按同一条"线的完整占位"给间隙（原来只有末尾记号让位量 = 0 ⇒
     * 末小节线墨迹压进末音符本体框半根线宽，与内小节线不是同一套账）。
     */
    const lastTrailGap = Math.max(barSlotOf(numBars - 1), 2 * (endMarkPad[numBars - 1] ?? 0))
    const pads = BAR_PAD * 2 + gapSpaces.reduce((a, s) => a + s, 0) + lastTrailGap
    // 块内总拍 = Σ 每小节整数拍（barBeats 已向上取整）
    const totalBeats = blockBeats
    // ---- adj479：独立标记（&zkh/&ykh/&hx）的插位与「拍首前置占位」 ----
    // 记号宽此前已计入拍宽但**从不绘制**（多声部块里写了等于没写），且预留的空位落在
    // 「后一个音符之后」——与书写位置不符。现在：每个记号按源码位置算出所在拍与拍内偏移，
    // 拍首的记号成为该拍的**前置占位**（该拍内容整体右移，记号画在空出的位置上）。
    // 前置占位跨声部取**最大**（与「拍宽取各声部最大值」同一口径）——保证同拍数字仍纵向对齐。
    const markSlots = new Map<MusicToken, MarkSlot>()
    const gapUnit = inkGap()
    /** 拍内一个「项」的占位：本体宽 + 后随最小间隙，向上取 0.1 网格（见 gridCeil10） */
    const slotPitch = (w: number) => gridCeil10(w + gapUnit)
    const voiceLead: number[][] = parts.map(() => new Array(totalBeats).fill(0))
    const voiceInner: number[][] = parts.map(() => new Array(totalBeats).fill(0))
    parts.forEach((p, vi) => {
      for (let b = 0; b < numBars; b++) {
        const seg = p.segs[b]
        if (!seg) continue
        for (const { token, slot } of collectMarkSlots(seg, barStartBeat[b], barBeats[b], m.noteSize)) {
          markSlots.set(token, slot)
          const bucket = slot.lead ? voiceLead[vi] : voiceInner[vi]
          // adj1361：拍首记号之间、记号与拍内首个内容之间也要留最小墨迹间隙
          bucket[slot.beat] += slotPitch(slot.w)
        }
      }
    })
    /** 拍首前置占位（块级 = 各声部取最大）：该拍所有声部内容整体右移的量 */
    const markShift: number[] = new Array(totalBeats).fill(0)
    /** 拍中标记占宽（块级 = 各声部取最大）：并进该拍本体宽 */
    const innerMarkPad: number[] = new Array(totalBeats).fill(0)
    for (let k = 0; k < totalBeats; k++) {
      for (let vi = 0; vi < parts.length; vi++) {
        markShift[k] = Math.max(markShift[k], voiceLead[vi][k])
        innerMarkPad[k] = Math.max(innerMarkPad[k], voiceInner[vi][k])
      }
    }
    // adj314：多声部块支持空间优先布局（与单声部 placeMusicRowSpace 同款模型，
    // 但以「小节」为对齐单元——小节线严格对齐 + 小节内各拍对齐）：
    // 每声部每小节本体宽 → 小节基准本体宽 = max(各声部) → 按基准本体宽占比分摊空白。
    // 此时值优先路径仍保留（noteSpaceLayout !== 'space' 时走原切分法则）。
    const useSpace = config.noteSpaceLayout === 'space'
    /**
     * adj640/adj643（用户报"多声部 + 空间优先：升降符没占宽，压到相邻音符"，截图 `2 3# 4`）：
     * **拍级"左伸墨迹"让位量** —— 变音角标（`accW`）、前倚音组、滑音记号都画在数字**左侧**；
     * 而多声部空间优先把数字锚在**拍起点**（adj314：保证同拍纵向对齐）⇒ 这些墨迹会溢出到
     * **前一个时值段**里压住相邻音符。修法与 `markShift`（拍首独立标记占位）同款：
     * 每拍取**各声部左伸量的最大值**，作为该拍的**块级让位量**。
     *
     * adj643：块级让位量只发给**本拍第一个起步的音符**（各声部各自的第一个）——
     * 这样"同拍第一个音符"跨声部对齐（adj314 的不变量）仍然成立，而拍内后续音符按
     * 自己的左伸量落位。adj640 曾把让位量发给本拍**所有**音符：拍宽里只加了 max 一次、
     * 落位却人人白拿一份，拍内游标又只按本体宽推进 ⇒ 密集音符（一拍内多个八分/十六分）时
     * 后一个音符的角标压到前一个音符的数字上（E-2026-330）。
     */
    const leftInkShift: number[] = new Array(totalBeats).fill(0)
    // adj316：多声部空间优先——拉伸空白 s_b 均分到「小节头 + 各拍后」，使上/下音符与小节线
    // 间距相对平均（用户要求，替代把 W 摊进每拍段宽导致小节线侧右）。仅 space 路径填充。
    const mspS: number[] = []
    const mspBarRelW: number[] = []
    const mspSegX: number[] = new Array(totalBeats).fill(0)
    const perBeats: number[] = useSpace ? (() => {
      // ---- ③b 每小节每拍最大本体占宽（含拍中标记），跨声部取最大——供小节内拍级分配 ----
      // adj479：拍宽 = 拍首前置占位 + max(各声部本体宽 + 拍中标记宽)；滑音（&shy/&xhy）
      // 的墨迹右伸量计入音符本体宽（无时值但有占宽的元素）。
      // adj640/adj643：本体宽拆成「左伸墨迹 + 其余」；拍内每个音符的槽宽 = **它的实让位量** + 其余，
      // 而实让位量 = max(自己的左伸, 本拍块级让位量[仅本拍第一个起步的音符])。
      // 于是"借来的让位量"也被算进槽宽 —— 否则数字按让位量右移、槽宽却只有本体宽，
      // 后一个音符的左伸墨迹就落进前一个音符的槽里（E-2026-330）。
      const beatBodyW: number[][] = []
      /** adj1361：各拍（绝对拍下标）按拍内游标链求出的最小拍宽；0 = 无约束 */
      const segChainReq: number[] = new Array(totalBeats).fill(0)
      /**
       * adj644（用户反馈"小节线与前/后音符紧贴"）：**末拍"时值比例位置溢出"补偿**（逐小节）。
       *
       * 拍内落位 = `max(本体游标, 拍内时值位置 × 拍宽)`，而拍宽是"该拍各音符本体宽之和"——
       * 拍内**不等长**时两者会打架：`2./ 3//`（附点八分 + 十六分）里十六分的时值位置 = `0.75×拍宽`，
       * 再加自己的本体宽就**超出该拍** ≈3.3px。落在**末拍**上的溢出直接吃掉末小节线的净距
       * （实测左净距 −0.1px：音符本体压到线上）。
       *
       * 解法：把溢出量补在**本小节末尾**（记进 `mspBarRelW` ⇒ 同时带动小节线位置与下一小节内容），
       * **不动任何音符、也不改拍宽** —— 时值位置是由拍宽算出来的，改拍宽会让位置再涨（正反馈），
       * 补在末尾则一次到位、且不动 adj314 的"同拍纵向对齐"。单声部按"元素本体宽 + 剩余宽按比例
       * 分摊"排位，本来就不会溢出，故只有多声部需要这一笔。
       */
      const barSpillPad: number[] = new Array(numBars).fill(0)
      for (let b = 0; b < numBars; b++) {
        const bb = barBeats[b]
        const perBeatMax: number[] = new Array(bb).fill(0)
        const perBeatLeft: number[] = new Array(bb).fill(0)
        /** adj644：末拍起步的音符（时值位置比例 + 槽宽），拍宽定下来后再算溢出 */
        const lastBeatSpills: { frac: number; slotW: number }[] = []
        // ① 本拍块级让位量 = 各声部左伸量的最大值（必须先算全，落位/槽宽都要用）
        for (const p of parts) {
          const seg = p.segs[b] ?? { notes: [], bar: null }
          let beatAcc = 0
          for (const t of seg.notes) {
            if (t.kind !== 'note' && t.kind !== 'rest' && t.kind !== 'rhythm') continue
            const startBeat = Math.floor(beatAcc + 1e-9)
            const leftInk = noteLeftInk(t, m.noteSize, accInk)
            if (leftInk > perBeatLeft[startBeat]) perBeatLeft[startBeat] = leftInk
            beatAcc += tokenDuration(t)
          }
        }
        for (let k = 0; k < bb; k++) leftInkShift[barStartBeat[b] + k] = perBeatLeft[k]
        // ② 各声部逐音符槽宽（用上面算好的块级让位量）
        for (const p of parts) {
          const seg = p.segs[b] ?? { notes: [], bar: null }
          const voiceBeats: number[] = new Array(bb).fill(0)
          const partSegs: { frac: number; slotW: number }[][] = Array.from({ length: bb }, () => [])
          /** adj643：本声部本小节里"已经在本拍起步过一次"的拍 —— 块级让位量只发给第一个 */
          const leadUsed = new Set<number>()
          let beatAcc = 0
          for (const t of seg.notes) {
            if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
              const s = splitNoteDur(t)
              const accW = t.kind === 'note' && t.accidental ? accidentalBodyW(m.noteSize, t.accidental, accInk) : 0
              // adj396：inline/tail 拆分（尾部倚音占位接在增时线/附点之后，合计不变）
              const grW = t.kind === 'note' ? graceInlineW(t, m.noteSize) : 0
              const grTailW = t.kind === 'note' ? graceTailW(t, m.noteSize) : 0
              // adj643：画在数字左侧、需要从段首让位的墨迹总量（角标 / 前倚音组 / 滑音）
              const leftInk = noteLeftInk(t, m.noteSize, accInk)
              // adj479：**逐拍归位**——每个元素的本体宽记在它真正被画出来的那一拍：
              //   首拍 = 数字槽 + 变音角标 + 附点 + 滑音墨迹（都画在数字之后、第一拍内）；
              //   第 i 拍 = 第 i 条增时线；末拍再加尾部倚音。
              // 此前用「本体总宽 ÷ 覆盖拍数」平摊，附点/滑音那点宽度被摊到后面几拍、
              // 首拍实际不够 → 附点压到后一拍的数字（用户报的滑音重叠同源）。
              const headW = noteBodyW(m.noteSize, grW) + accW + dotRightExtW(m.noteSize, t.dots) + slideWOf(t, m.noteSize)
              const dur = tokenDuration(t)
              // 音符本体宽归入它覆盖的拍（增时线各占一拍）
              const startBeat = Math.floor(beatAcc + 1e-9)
              // adj316：拍区间半开 [startBeat, endBeat)，endBeat 用 ceil（跨拍/半拍正确），
              // 原 `k <= endBeat`（floor）对整拍音符双计宽（本体宽 2 倍 → 段宽远超本体 → 小节线侧右）。
              const endBeat = Math.min(bb, Math.ceil(beatAcc + dur - 1e-9))
              const nSpan = Math.max(1, endBeat - startBeat)
              // adj643：实让位量 = max(自己的左伸, 本拍块级让位量[仅本拍第一个起步的音符])
              const lead =
                !leadUsed.has(startBeat) ? Math.max(leftInk, perBeatLeft[startBeat]) : leftInk
              leadUsed.add(startBeat)
              if (startBeat === bb - 1) lastBeatSpills.push({ frac: beatAcc - startBeat, slotW: lead + headW - leftInk })
              for (let k = startBeat; k < endBeat; k++) {
                const i = k - startBeat
                // adj643：首拍 = 实让位量 + 「本体宽刨掉自己的左伸」；借来的让位量由此进入槽宽
                let w = i === 0 ? lead + headW - leftInk : i <= s.augCount ? augBodyW(m.noteSize) : 0
                if (i === nSpan - 1) w += grTailW
                partSegs[k].push({ frac: k === startBeat ? beatAcc - startBeat : 0, slotW: w })
                // adj1361：拍宽仍按本体宽计（adj648 的「拍宽=本体宽+富余」口径不变）；
                // 拍内相邻音符的最小间隙由落位游标 `beatCursor += slotPitch(slotW)` 保证，
                // 不再把间隙塞进 perBeat（否则未撑满行的 perBeat 会比 3×槽宽多 2px，拍内时值位置跟着虚高）。
                voiceBeats[k] += w
              }
              beatAcc += dur
            } else if (t.kind === 'bracket') {
              // 拍中标记并进本体宽（拍首标记走 markShift 前置占位，不在此重复计宽）
              const slot = markSlots.get(t)
              if (slot && !slot.lead) voiceBeats[Math.min(bb - 1, slot.beat - barStartBeat[b])] += slot.w
            }
          }
          // 跨声部取最大：同一拍纵向堆叠、同一 x，取最宽声部。
          for (let k = 0; k < bb; k++) {
            perBeatMax[k] = Math.max(perBeatMax[k], voiceBeats[k])
            // adj1361：拍内落位是 `max(游标, 时值比例位置×拍宽)`，游标按 `slotPitch` 推进。
            // 若拍内后半拍连着两个音（如 `6. 6// 7//` 的 1.5/1.75 拍），游标链会从 0.5×拍宽
            // 起累加两个槽宽，拍宽只按「本体宽之和」给就会在拍尾少 0.1~0.5px ⇒ 末音压下一拍。
            // 这里按「从第 j 个音起游标一直领先」的最坏情形求所需拍宽：
            //   f_j×W + Σ_{i≥j} slotPitch_i ≤ W + NOTE_GAP ⇒ W ≥ (Σ slotPitch − NOTE_GAP)/(1−f_j)
            // 只对非小节末拍算；小节末拍由下方 `barSpillPad` 按同一槽宽口径补在拍尾。
            if (k < bb - 1) {
              let acc = 0
              let need = 0
              for (let j = partSegs[k].length - 1; j >= 0; j--) {
                acc += slotPitch(partSegs[k][j].slotW)
                const f = partSegs[k][j].frac
                if (f < 1 - 1e-9) need = Math.max(need, (acc - NOTE_GAP) / (1 - f))
              }
              if (need > 0) segChainReq[barStartBeat[b] + k] = Math.max(segChainReq[barStartBeat[b] + k], need)
            }
          }
          // adj644：末拍"时值位置溢出"补偿（拍宽已定：溢出 = 位置 + 槽宽 − 拍宽，只补正数）
          if (lastBeatSpills.length > 0) {
            const wLast = perBeatMax[bb - 1] ?? 0
            // 播放/落位用的拍宽 = 本体宽 + 拍首前置占位；槽宽按含最小间隙的 0.1 网格计
            const bodyLast = wLast + (markShift[barStartBeat[b] + bb - 1] ?? 0)
            for (const it of lastBeatSpills) {
              barSpillPad[b] = Math.max(barSpillPad[b], it.frac * bodyLast + slotPitch(it.slotW) - gapUnit - wLast)
            }
            if (barSpillPad[b] < 0) barSpillPad[b] = 0
          }
        }
        // 拍首前置占位（块级）加回每拍宽 —— adj643：左伸让位量已在上面逐音符计入槽宽，
        // 此处**不再**重复加一次 perBeatLeft（否则拍宽虚高、与落位口径两套账）
        beatBodyW.push(perBeatMax.map((v, k) => v + markShift[barStartBeat[b] + k]))
      }
      // ---- ⑥ adj317：拍宽 = 该拍最大本体占宽；拉伸空白 s 均分到「(总拍数+numBars-1) 个槽位」——
      // 每小节 (拍数+1) 个槽位中：首小节「节头」= 0（行首贴左）；其余 (tb+numBars-1) 个
      // 槽位均分 s。末小节末拍后填 s → 末音符右缘对齐内容右界（行尾对齐）；中间小节节头 +
      // 各拍后 = s（小节线两侧间距对称）。
      const outPerBeat: number[] = []
      let baseBarSum = 0
      for (let b = 0; b < numBars; b++) {
        /**
         * adj593：这里必须与下面**真正建宽度时的口径一致**——
         * 建宽度时"本体宽为 0 的拍"会被替换成 `BPW_NATURAL`（占位拍也要有宽度），
         * 而本行此前直接用原始 `beatBodyW`（零就是零）求和 ⇒ 两套账：
         * 用户谱（两声部 6 小节）里模型算出 `baseBarSum=307 → avStretch=152`（以为放得下），
         * 实际建出来 `ΣbarRelW=529`、需要 557px 而可用只有 481px ⇒ **右溢 76px**（最后两拍画到纸外）。
         * 统一口径后 `baseBarSum` 与真实宽度一致，超限时才会走到下面的 `shrink` 压缩分支。
         */
        baseBarSum +=
          (beatBodyW[b] ?? []).reduce((a, s) => a + (s > 0 ? s : BPW_NATURAL), 0) +
          (barBeats[b] > 0 ? (barBeats[b] - 1) * NOTE_GAP : 0) +
          (barSpillPad[b] ?? 0) // adj644：末拍溢出补偿也是本小节真实占了的地方
      }
      // adj317c：末节线钳制到 rightLimit - halfW（与单声部 atEnd 行末线一致），avStretch 反推 ΣbarBar
      // lineX0末 = blockStartX + ΣbarBar + ΣgapSpaces(前) + BAR（末小节后无 gapSpaces，不加 gap/2），
      // 令 lineX0末 = pageW - margin_right - halfW → ΣbarBar = (pageW - margin_right - halfW) - blockStartX - ΣgapSpaces - BAR
      // adj318：行小节数 < align_min_bars（与单声部 stretch 同步）→ 自然宽，不撑满、不钳制末线
      // （sBeat=0，avStretch=0，ΣbarBar=baseBarSum，lineX末 自然值 ≤ 钳制上界）
      // adj925（用户裁定，与单声部两处同一口径）：**只有末行才看阈值** ——
      // `isLastBlock` = 本多声部块就是**整份谱最后一行**（多声部块一块即一行，没有"块内折行"）。
      // 非末行 ⇒ 一律撑满；末行 ⇒ 才按 `numBars >= align_min_bars` 判。
      // adj935（用户裁定）：**核过、这一行不改** —— 这里本来就没有"本曲部只有一行"那条（多声部
      // 一块即一行 ⇒ 不存在"块内只有一行"），末行口径收窄对多声部无影响（实测值与 adj925 逐值一致）。
      const stretchBars = !isLastBlock || numBars >= config.align_min_bars
      const sumGapSpaces = gapSpaces.reduce((a, s) => a + s, 0)
      // adj1361：末小节线可能是 `:|`/`:|:` 等宽线，目标右缘要按**实际末小节线**
      // 的半宽算（此前固定按 `|` 的 0.5px，导致 `:|` 行内容右移 3.3px，
      // 线被右边界钳回后把末尾 `&ykh` 的净距吃成 1px）
      const lastBarW = barlineTotalW(barTypeAt(numBars - 1)) / 2
      const targetEndBarX = pages[pageIndex].width - config.margin_right - lastBarW
      // adj596：末小节线要离"小节内容右端" `endPad`（末尾记号让位）⇒ 内容右端相应左移 `endPad`
      const targetBarSum = stretchBars ? Math.max(0, targetEndBarX - blockStartX - sumGapSpaces - BAR_PAD - lastTrailGap / 2) : 0
      const avStretch = stretchBars ? Math.max(0, targetBarSum - baseBarSum) : 0
      /**
       * adj648（用户反馈"拍子里的音符没有合理分散，导致拍子之间空白过大"）：富余宽摊进**每一拍自己的拍宽**，
       * 不再像 adj316 那样摊在"小节头 + 拍与拍之间"。
       *
       * 为什么必须摊进拍宽：拍内落位是 `max(本体游标, 拍内时值位置 × 拍宽)`，而 `拍宽` = 该拍各音符
       * **本体占宽之和**——富余宽只要留在拍外，拍内就永远拿不到 ⇒ 一个数字一个槽宽挤在一起
       * （八分/十六分密拍尤其明显），而全部富余变成拍与拍之间的大空档（用户截图正是如此）。
       * 摊进拍宽后：拍内音符按**时值比例**自然分开（十六分比八分靠得近，符合时值），
       * 拍与拍之间只剩 `NOTE_GAP`（4px）——与"小节线两侧净距"（barlinePad 3.25px）同一量级，通篇均匀。
       * 这与单声部路径"元素本体宽 + 剩余宽按比例分摊"（adj283）是同一口径。
       */
      const sBeat = totalBeats > 0 ? avStretch / totalBeats : 0
      /**
       * adj593（用户反馈"一行放不下"）：**自然宽已经超过可用宽时，等比压缩到刚好放得下**。
       *
       * 此前只算了"还有多少富余可以拉伸"（`avStretch` 被 `Math.max(0, …)` 钳成 0），
       * 没有处理"已经超了"这一支 ⇒ 整行**直接右溢**：用户两个声部、6 小节的行，
       * 块内每拍宽取各声部最大值后自然宽 ≈520px > 可用 ≈495px，实测内容右缘 590 而
       * 纸张右边界只有 545（越界 45px，最后两拍画到纸外）。
       * 单声部路径对同一情形是**等比压缩**（`allocatePerBeats` 的 `scale = avail / total`，
       * adj253 规则②"Σ≥avail ⇒ 等比压缩"）——多声部块缺的正是这一步，现在补齐、口径一致：
       * 压缩比同时作用于**拍本体宽与拍间距**，压缩后仍严格贴右边界（不越界、不留白）。
       * ⚠ 只在 `stretchBars`（**末行**且 `≥ align_min_bars` 小节、即"撑满"行）时压缩：
       * 少小节行按既有规则保持自然宽（行尾留白），与单声部 `!stretch` 分支口径相同。
       * adj925：`stretchBars` 现在对**非末行恒真**（非末行一律撑满）⇒ 非末行的超宽也会走压缩。
       */
      const shrink = stretchBars && baseBarSum > targetBarSum && baseBarSum > 0 ? targetBarSum / baseBarSum : 1
      /**
       * adj601：**小节线对齐用的"下限宽"**——只对"自然对齐"（不撑满）的块生效：
       * 撑满的块（**末行**且 ≥ `align_min_bars` 小节；adj925 起非末行恒撑满）本来就按行宽拉伸，不参与。
       * 先整体试算一遍 `Σ max(自然宽, 上一组对应小节宽)`：若合计超过本行可用宽（极端情形：
       * "这一个小节更宽、那一个更窄"互相错开），就**整体放弃对齐**、退回自然宽——
       * 对齐是"尽量"，越界是硬约束（与 adj593 同一取舍）。
       */
      const alignFloor = !stretchBars ? lastMultiBarW : null
      let alignAdd: number[] | null = null
      if (alignFloor && alignFloor.length > 0) {
        const naturalOf = (b: number): number => {
          const bb = barBeats[b]
          // adj648：小节头不再单独留 s（富余宽全在拍宽里）；`sBeat` 在非撑满行恒为 0，故对齐口径不变
          let natural = 0
          for (let k = 0; k < bb; k++) {
            natural += (beatBodyW[b][k] > 0 ? beatBodyW[b][k] : BPW_NATURAL) * shrink + NOTE_GAP * shrink + sBeat
          }
          if (bb > 0) natural -= NOTE_GAP * shrink
          // adj644：本小节的末拍溢出补偿（上一组记下的内容宽里含它，口径要对齐）
          natural += barSpillPad[b] ?? 0
          return natural
        }
        /**
         * 本小节要"对齐到"的宽度下限。
         *
         * 末小节的**小节线位置公式**与内小节不同：内小节是 `内容右端 + 后间距/2`，
         * 末小节用尾间隙（无末尾记号时 adj644 起 = 同一条"线的完整占位"）。
         * 所以当本块末小节对应的是上一组的**内**小节时，目标宽要把两者的**偏移差**补回来，
         * 否则末小节线会错开。adj644：偏移不再靠假设（旧代码写死 `barlinePad/2`，只对旧公式成立），
         * 直接取上一组记下的 `lastMultiBarLineOff[b]` 减去本块末小节的 `lastTrailGap/2`。
         */
        const floorOf = (b: number): number => {
          const base = b < alignFloor.length ? alignFloor[b] : 0
          const isLast = b === numBars - 1
          const aboveIsInner = b < alignFloor.length - 1
          // adj644：用上一组记下的**实际偏移**（默认小节间距下就是"后间距/2"）补公式差
          const prevOff = isLast && aboveIsInner ? (lastMultiBarLineOff?.[b] ?? 0) : 0
          return base + (isLast && aboveIsInner ? prevOff - lastTrailGap / 2 : 0)
        }
        let total = 0
        let need = false
        for (let b = 0; b < numBars; b++) {
          const natural = naturalOf(b)
          const floor = floorOf(b)
          if (floor > natural + 0.01) need = true
          total += Math.max(natural, floor)
        }
        total += gapSpaces.reduce((a, x) => a + x, 0)
        if (need && total <= blockAvailW) {
          alignAdd = new Array(totalBeats).fill(0)
          for (let b = 0; b < numBars; b++) {
            const bb = barBeats[b]
            if (bb <= 0) continue
            const natural = naturalOf(b)
            const floor = floorOf(b)
            if (floor > natural + 0.01) alignAdd[barStartBeat[b]] = (floor - natural) / bb
          }
        }
      }
      // adj1361：先按现有预算算各拍宽，再用拍内游标链的需求修正。
      // 撑满行的富余 `sBeat` 是均摊的；某个拍需要额外 `d` 时，从其余拍各挪 `t` 给它：
      //   违规拍新增 d+t，其余每拍减 t；总数不变 ⇒ t = Σd / (总拍数 − 2×违规拍数)。
      // 这样只在真正会压到下一拍时补最小差额，不把整拍拉宽、也不改行总宽。
      const wbArr: number[] = new Array(totalBeats).fill(0)
      for (let b = 0; b < numBars; b++) {
        const bb = barBeats[b]
        const start = barStartBeat[b]
        const add = alignAdd ? (alignAdd[start] ?? 0) : 0
        for (let k = 0; k < bb; k++) {
          const idx = start + k
          wbArr[idx] = (beatBodyW[b][k] > 0 ? beatBodyW[b][k] : BPW_NATURAL) * shrink + add + sBeat
        }
      }
      if (stretchBars) {
        const ds: number[] = new Array(totalBeats).fill(0)
        let D = 0
        let m = 0
        for (let k = 0; k < totalBeats; k++) {
          ds[k] = Math.max(0, segChainReq[k] - wbArr[k])
          if (ds[k] > 1e-9) {
            D += ds[k]
            m++
          }
        }
        if (D > 0 && totalBeats - 2 * m > 0) {
          const t = D / (totalBeats - 2 * m)
          for (let k = 0; k < totalBeats; k++) wbArr[k] += ds[k] > 0 ? ds[k] + t : -t
        }
      }
      for (let b = 0; b < numBars; b++) {
        const bb = barBeats[b]
        const start = barStartBeat[b]
        mspS[b] = sBeat
        // adj648：小节头不再留富余宽（富余已在各拍拍宽里）——行首/小节线后都贴 `BAR_PAD` + 小节线净距
        let rel = 0
        for (let k = 0; k < bb; k++) {
          const idx = start + k
          // adj593：自然宽超限时按 `shrink` 压缩（拍宽与拍间距同比例），压缩后正好贴右边界
          // adj648：撑满行把富余宽 `sBeat` 加进拍宽本身（拍内按 `时值位置 × 拍宽` 落位 ⇒ 音符自然分开）
          const wb = wbArr[idx]
          outPerBeat[idx] = wb
          mspSegX[idx] = rel
          rel += wb + NOTE_GAP * shrink
        }
        // 末拍后净间隙：撑满行里富余已在拍宽内 ⇒ 末音符右缘 = 内容右界（adj648 起不再额外加 s）
        rel -= NOTE_GAP * shrink
        // adj644：末拍"时值位置溢出"补偿补在小节**末尾**（不动任何音符位置；见 barSpillPad 注释）
        // 注：这里用未压缩的量（`shrink < 1` 时略偏保守 = 线离音符更远一点），与 baseBarSum/naturalOf 同一口径
        mspBarRelW[b] = rel + (barSpillPad[b] ?? 0)
      }
      while (outPerBeat.length < totalBeats) outPerBeat.push(BPW_NATURAL)
      return outPerBeat
    })() : (() => {
      // —— 时值优先（原切分法则）—— adj251：每拍最小宽 + 纵向取最大 + 剩余均分
      const availBeats = blockAvailW - pads - noteGapOf(totalBeats)
      const beatBaseW: number[] = []
      for (let b = 0; b < numBars; b++) {
        for (const p of parts) {
          const seg = p.segs[b] ?? { notes: [], bar: null }
          let barBeatAcc = 0
          for (const t of seg.notes) {
            if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
              const dur = tokenDuration(t)
              let pos = barBeatAcc
              let rem = dur
              // adj479：滑音墨迹右伸量并进本体宽（无时值但有占宽的元素）
              // adj1361：noteExtraW 已含滑音，此处不再重复加 slideWOf
              const extra = t.kind === 'note' || t.kind === 'rhythm' ? durationNoteExtraW(t, m.noteSize, accInk) : 0
              while (rem > 1e-9) {
                const nearInt = Math.abs(pos - Math.round(pos)) < 1e-3
                const pp = nearInt ? Math.round(pos) : Math.floor(pos + 1e-9)
                const piece = Math.min(rem, (nearInt ? Math.round(pos) : Math.floor(pos + 1e-9)) + 1 - pos)
                const bb = barStartBeat[b] + pp
                const need = Math.max(BPW_NATURAL, minNoteW(m.noteSize, extra) / piece)
                beatBaseW[bb] = Math.max(beatBaseW[bb] ?? 0, need)
                pos += piece
                rem -= piece
              }
              barBeatAcc += dur
            }
          }
        }
      }
      while (beatBaseW.length < totalBeats) beatBaseW.push(BPW_NATURAL)
      // adj479：独立标记占宽——拍首标记作为该拍**前置占位**（内容整体右移）、拍中标记并进拍宽。
      // 此前时值优先路径完全不计标记宽（写了 `&hx` 会压到相邻音符）。
      for (let k = 0; k < totalBeats; k++) beatBaseW[k] = (beatBaseW[k] ?? BPW_NATURAL) + markShift[k] + innerMarkPad[k]
      const sumBase = beatBaseW.reduce((a, b) => a + b, 0)
      return beatBaseW.map((bw) => (sumBase < availBeats ? bw + (availBeats - sumBase) / totalBeats : bw))
    })()
    // 块内每拍段起点（相对内容左端 margin_left + BAR_PAD；每拍宽 + 拍间距累计）。
    // 循环到 totalBeats（含）——beatStartX[totalBeats] 为末小节右端，供小节线取整
    const beatStartX: number[] = []
    {
      let acc = 0
      for (let bi = 0; bi <= totalBeats; bi++) {
        beatStartX[bi] = acc
        acc += (perBeats[bi] ?? 0) + NOTE_GAP
      }
    }
    // adj479：拍内「内容区」宽 = 拍宽 − 拍首前置占位（音符在内容区内按拍内时值比例摊开）。
    // 两条布局路径（空间优先 / 时值优先）共用，保证标记插位之后音符仍锚定同一拍起点。
    const bodyPerBeat: number[] = perBeats.map((w, i) => Math.max(1, w - markShift[i]))

    // adj629e：各声部的替谱层几何（`{tp … }` 挂在声部的歌词行上）——先算好，行高与歌词 y 共用
    const partTpExtras = parts.map((p) =>
      tpGeometry(
        computeSegments(p.segs.flatMap((s) => s.notes)).filter((s) => s.type === 'tp'),
        config,
        m.noteSize,
        sp,
        p.lyricRows,
        0, // 额外高度与 rowYTop 无关（只用到行间差值），歌词 y 再按真实行顶算
      ).extras,
    )
    const partBase = parts.map((p, vi) => lineHeightOf(config, m, sp, p.lyricRows, tpExtrasTotal(partTpExtras[vi])))
    /**
     * adj668（用户要求）：「临时多声部通常只涉及部分行，**应该就这些行增加行间距**以容纳
     * 多出来的层，其它行不受影响」——多声部块里的每个声部各自算一份：`up` 加在本声部**之前**、
     * `botInk`（段层墨迹底，含**下层减时线层底**，adj686）超出本声部行底的部分加在之后。
     */
    const partSegExtra = parts.map((p) => {
      const toks = p.segs.flatMap((s) => s.notes)
      const gapOf = (type: 'bz' | 'dsb' | 'tp'): number =>
        type === 'tp'
          ? (config.segmentRowGap?.tp ?? SEGMENT_ROW_GAP_DEFAULT.tp)
          : type === 'dsb'
            ? (config.segmentRowGap?.dsb ?? SEGMENT_ROW_GAP_DEFAULT.dsb)
            : (config.segmentRowGap?.bz ?? SEGMENT_ROW_GAP_DEFAULT.bz)
      return segmentRowExtra(computeSegments(toks).filter((s) => s.type !== 'tp'), toks, m.noteSize, gapOf)
    })
    const partSegDown = partSegExtra.map((e, vi) =>
      Math.max(0, e.botInk - (partBase[vi] - m.noteSize * NOTE_BASELINE_RATIO)),
    )
    const voiceHeights = parts.map((_p, vi) => partBase[vi] + partSegExtra[vi].up + partSegDown[vi])
    // adj72：多声部块内声部行之间额外间距 height_shengbu（独立于行距 ciqu，可单独调整）
    const blockH = voiceHeights.reduce((a, b) => a + b, 0) + Math.max(0, parts.length - 1) * sp.shengbu

    if (y + blockH > bottomLimit) {
      pageIndex = pages.length
      startPage()
      y = m.bodyTopH // 后续页不占描述头区域
    }

    const blockY = y
    let voiceY = blockY
    const blockVoices: VoiceBlock['voices'] = []
    const voiceYTop: number[] = []

    for (let vi = 0; vi < parts.length; vi++) {
      const p = parts[vi]
      curTpExtras = partTpExtras[vi] // adj629：本声部歌词行上方的替谱层预留
      // adj668：先让出"段层上层伸出本声部行顶"的空间，本声部内容整体下移（只影响本声部）
      if (partSegExtra[vi].up > 0) voiceY += partSegExtra[vi].up
      blockVoices.push({ voice: p.voice, name: p.name })
      voiceYTop.push(voiceY)
      let x = blockStartX
      let slotIndex = 0
      // adj479：拍内「本体游标」——本声部本拍已放置内容的右缘（相对该拍**内容起点**，即前置占位之后）。
      // 音符与拍中标记都按它推进，保证「本体宽大于该位置时值比例宽」时不互相重叠。
      const beatCursor = new Map<number, number>()
      /** adj643：本声部"已经在本拍起步过一次"的拍（块级让位量只发给本拍第一个起步的音符） */
      const leadUsed = new Set<number>()
      // adj479：拍首标记的累计偏移（相对**拍起点**，落在前置占位内；同拍多个记号依次并排）
      const leadCursor = new Map<number, number>()
      // adj393/adj394：本声部行的渐强/渐弱事件流与各音符停靠点（语义见 layout/hairpins.ts；
      // 此前多声部块完全不处理装饰 token → 多声部里写 `<`/`>`/`!` 静默不显示）
      const dynEvents: DynEvent[] = []
      const dynAnchors: NoteAnchors[] = []
      for (let b = 0; b < numBars; b++) {
        // adj248：beatAcc 必须是**小节内**拍位置（0 起），每小节重置——
        // 此前跨小节累计使 segments.x 漂移、音符 x 逐小节超出页面（多声部音符未全显示）
        let beatAcc = 0
        const seg = p.segs[b] ?? { notes: [], bar: null }
        dynEvents.push(...hairpinEvents(seg.notes))
        const barStartB = barStartBeat[b]
        for (const t of seg.notes) {
          if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
            // adj320：段循环拆「主时值」段（去附点）——附点由 placeNoteAt 生成 dot 段。
            // 此前用 tokenDuration(t)（含附点）拆段 + placeNoteAt 又 push dot 段 → 附点双重计入
            // （segments.beats 总和 > 实际时值，色块跨拍时多出/乱序）。
            const sd = splitNoteDur(t)
            const dur = sd.noteDur * (1 + sd.augCount)
            // adj479：本体宽的**逐拍口径**与 ③b 一致——首拍 = 数字槽+变音角标+附点+滑音墨迹；
            // 第 i 拍 = 该拍的增时线；末拍再加尾部倚音。拍内「本体游标」按此推进。
            const accW0 = t.kind === 'note' && t.accidental ? accidentalBodyW(m.noteSize, t.accidental, accInk) : 0
            const grInlineW = t.kind === 'note' ? graceInlineW(t, m.noteSize) : 0
            const grTailBodyW = t.kind === 'note' ? graceTailW(t, m.noteSize) : 0
            const headBodyW =
              noteBodyW(m.noteSize, grInlineW) +
              accW0 +
              dotRightExtW(m.noteSize, t.dots) +
              slideWOf(t, m.noteSize)
            const spanN = Math.max(
              1,
              Math.min(barBeats[b], Math.ceil(beatAcc + dur - 1e-9)) - Math.floor(beatAcc + 1e-9),
            )
            const startBeatOfNote = Math.floor(beatAcc + 1e-9)
            /**
             * adj643：本音符的**实让位量** —— 与 ③b 的槽宽口径逐字对应。
             * 块级让位量（该拍各声部左伸量的最大值）只发给**本拍第一个起步的音符**：
             * 各声部各自的第一个都拿同一份 ⇒ 同拍纵向对齐不破（adj314）；
             * 拍内后续音符只让开自己的左伸量 ⇒ 不会白拿一份让位量把数字推进前一个音符的本体里。
             * 非空间优先路径不参与块级让位（时值优先按段居中 + 段首钳位，见 placeNoteAt 的 else 支）。
             */
            const ownLeadOfNote = noteLeftInk(t, m.noteSize, accInk)
            const leadInkOfNote =
              useSpace && !leadUsed.has(startBeatOfNote)
                ? Math.max(ownLeadOfNote, leftInkShift[barStartB + startBeatOfNote] ?? 0)
                : ownLeadOfNote
            leadUsed.add(startBeatOfNote)
            /** 本音符第 i 个覆盖拍的本体宽（i 从 0 起）——首拍 = 实让位量 + 本体宽刨掉自己的左伸量 */
            const beatBodyOfNote = (i: number): number =>
              (i === 0
                ? leadInkOfNote + headBodyW - ownLeadOfNote
                : i <= sd.augCount
                  ? augBodyW(m.noteSize)
                  : 0) + (i === spanN - 1 ? grTailBodyW : 0)
            // adj250：段 x 用拍级每拍宽累计（块内拍位），小节内拍位置从 0 起
            // adj479：拍内内容整体右移「拍首前置占位」markShift（独立标记的空位）；
            // 拍内落位 = max(本体游标, 拍内时值比例位置)——既保持「同拍纵向对齐」的时值比例口径，
            // 又保证本体宽（变音角标/倚音/滑音墨迹）不压到后一个元素（用户报滑音与音符重叠）。
            const segments: { x: number; perBeat: number; beats: number; el?: 'note' | 'aug' | 'dot' }[] = []
            {
              let pos = beatAcc
              let rem = dur
              while (rem > 1e-9) {
                const nearInt = Math.abs(pos - Math.round(pos)) < 1e-3
                const pp = nearInt ? Math.round(pos) : Math.floor(pos + 1e-9)
                const blockBeat = barStartB + pp
                const perBeat = bodyPerBeat[blockBeat] ?? bodyPerBeat[totalBeats - 1]
                const cursor = beatCursor.get(blockBeat) ?? 0
                const slotW = beatBodyOfNote(Math.min(spanN - 1, pp - startBeatOfNote))
                // adj1361 批 7：按拍展开的段也标注本拍属于哪类本体（首拍数字 / 增时线 / 附点）——
                // `noteTailInkRightX` 的尾墨要按「最后一段增时线的真实墨迹右缘」算，不能拿拍位当增时线起点。
                const el: 'note' | 'aug' | 'dot' =
                  pp - startBeatOfNote === 0 ? 'note' : pp - startBeatOfNote <= sd.augCount ? 'aug' : 'dot'
                // adj1361：保留「时值位置 × 拍宽」的时间比例定位（adj648）；游标里的槽宽已含
                // gridCeil10(本体 + INK_GAP) 的最小间隙，所以时间位置靠左时也不会零间隙相贴。
                const off = Math.max(cursor, (pos - pp) * perBeat)
                const piece = Math.min(rem, (nearInt ? Math.round(pos) : Math.floor(pos + 1e-9)) + 1 - pos)
                segments.push({
                  // 段 x = 拍起点累计 + 前置占位 + 拍内落位
                  x:
                    x +
                    BAR_PAD +
                    (useSpace ? (mspSegX[blockBeat] ?? 0) : ((beatStartX[blockBeat] ?? 0) - (beatStartX[barStartB] ?? 0))) +
                    markShift[blockBeat] +
                    off,
                  perBeat,
                  beats: piece,
                  // adj1361 批 7：无实测（Node/CLI/旧调用）不写 el——`fillWholeBarLongNotes` 的 `segW` 只认
                  // 段层段的 el，按拍段带上 el 会把 bodyW0 从回退值变成实际拍宽、改变撑满的分配比例（批 6 行为零变化）。
                  el: getInkMetrics() !== undefined ? el : undefined,
                })
                beatCursor.set(blockBeat, off + slotPitch(slotW))
                pos += piece
                rem -= piece
              }
            }
            // adj640/adj643：`leadInk` = 本音符**实际**左伸让位量（数字相对段起点右移多少）——
            // 本音符自己的左伸量；本拍第一个起步的音符取"该拍块级让位量"（保同拍纵向对齐）
            let space: {
              noteBodyW: number
              dotBodyW: number
              accW: number
              leftExt: number
              hasDot: boolean
              augW: number
              hxW: number
              leadInk: number
            } | undefined
            if (useSpace) {
              const accW = t.kind === 'note' && t.accidental ? accidentalBodyW(m.noteSize, t.accidental, accInk) : 0
              // adj396：inline/tail 拆分——尾部倚音占位接在增时线/附点之后（渲染同位置）
              const grW = t.kind === 'note' ? graceInlineW(t, m.noteSize) : 0
              const grTailW = t.kind === 'note' ? graceTailW(t, m.noteSize) : 0
              const gn = t.kind === 'note' ? t.gracenotes : undefined
              const leftExt = gn && !gn.after ? grW : 0
              space = {
                // adj479：滑音（&shy/&xhy）墨迹右伸量计入本体宽——附点段随之右移、色块覆盖到图形
                // 2027-01-01：节奏音 X 的右伸单独占宽（普通数字槽体只含数字真实墨迹）。
                noteBodyW: noteBodyW(m.noteSize, grW) + accW + slideWOf(t, m.noteSize) + (t.kind === 'rhythm' ? rhythmOverhangOf(m.noteSize) : 0),
                dotBodyW: t.dots > 0 ? dotBodyW(m.noteSize) * t.dots : 0,
                accW,
                leftExt,
                hasDot: t.dots > 0,
                // ★ adj319：增时线/hx 占宽累加进 noteRightX（与单声部 actualW 对齐）
                // adj396：尾部倚音占位一并累加（排在增时线/附点之后）
                augW: (t.kind === 'note' ? splitNoteDur(t).augCount * augBodyW(m.noteSize) : 0) + grTailW,
                hxW: t.kind === 'note' && t.symbols.includes('hx') ? hxBodyW(m.noteSize) : 0,
                // adj640/adj643：本音符的实让位量（自己的左伸 ∪ 本拍第一个起步时的块级让位量）
                leadInk: leadInkOfNote,
              }
            }
            const nIdxBefore = pages[pageIndex].notes.length
            const dur2 = placeNoteAt(t, segments, voiceY, pageIndex, p.groupIndex, p.voice, slotIndex, p.lyricMaps, geciSize, sp, beatAcc, b, measureIndexOfBlock[b] ?? 0, space, partKeys[vi]?.[b] ?? keySemitone)
            // adj394：记录本音符停靠点（数字槽中心 / 末时值元素右缘）
            const placedNote = pages[pageIndex].notes[nIdxBefore]
            dynAnchors.push({
              center: (placedNote?.x ?? x) + halfDigitW(m.noteSize),
              end: placedNote?.rightX ?? (placedNote?.x ?? x) + digitSlotW(m.noteSize),
            })
            beatAcc += dur2
            slotIndex++
          } else if (t.kind === 'bracket') {
            // adj479：独立标记（&zkh/&ykh/&hx）——按源码插位绘制。
            // 此前多声部块只把标记宽算进拍宽、**从不 push 到 page.brackets**，
            // 于是「写了记号却什么都不显示」而空位照留（用户报「&hx 不显示」）。
            const slot = markSlots.get(t)
            if (!slot) continue
            const kAbs = slot.beat
            const beatX =
              x +
              BAR_PAD +
              (useSpace ? (mspSegX[kAbs] ?? 0) : ((beatStartX[kAbs] ?? 0) - (beatStartX[barStartB] ?? 0)))
            let cx: number
            if (slot.lead) {
              // 拍首：记号排在该拍**前置占位**里（坐标相对拍起点；同拍多个记号依次并排）
              const run = leadCursor.get(kAbs) ?? 0
              cx = beatX + run + slot.w / 2
              leadCursor.set(kAbs, run + slotPitch(slot.w))
            } else {
              // 拍中：优先按时间位置（右缘对齐时值位置），但不能越过前一项的最小间隙。
              // adj596：落在小节末尾的记号仍停在内容右端；让位的是末小节线（endPad）。
              const cursor = beatCursor.get(kAbs) ?? 0
              const perBeat = bodyPerBeat[kAbs] ?? bodyPerBeat[totalBeats - 1] ?? 0
              const left = Math.max(cursor, slot.frac * perBeat - slot.w)
              cx = beatX + markShift[kAbs] + left + slot.w / 2
              beatCursor.set(kAbs, left + slotPitch(slot.w))
            }
            // yTop 与单声部一致：行顶 + 0.7×字号 = 数字视觉中心（renderBracket 按字形中心对齐）
            pages[pageIndex].brackets.push({
              code: t.code,
              dir: t.dir,
              x: r1(cx),
              yTop: r1(voiceY + m.noteSize * 0.7),
              width: r1(slot.w),
              voice: p.voice,
              group: p.groupIndex,
            })
          }
        }
        // 小节右端（下一小节起点）：本小节拍宽累计（去尾拍间距）+ 小节间距
        x += (useSpace ? (mspBarRelW[b] ?? 0) : ((beatStartX[barStartB + barBeats[b]] ?? 0) - (beatStartX[barStartB] ?? 0))) + (b < numBars - 1 ? gapSpaces[b] : 0)
      }
      // adj393/adj394：本声部行尾解析渐强/渐弱（起止取该声部所跟音符的停靠点；未写 `!` 者收尾于本声部行末）
      const dynY393 = voiceY + m.noteSize * 0.3 - (LAYER_GAP + DYN_HALF_H + SLUR_W / 2) * noteScaleOf(m.noteSize)
      for (const s of resolveHairpins(dynEvents, (i) => dynAnchors[i], blockStartX + BAR_PAD, x)) {
        pages[pageIndex].dynamics.push({ x1: r1(s.x1), x2: r1(s.x2), y: r1(dynY393), type: s.type, plus: s.plus })
      }
      // adj668：本声部推进 = 基础行高 + **段层墨迹伸出行底**的量（`up` 已在循环开头让出）
      voiceY += partBase[vi] + partSegDown[vi] + (vi < parts.length - 1 ? sp.shengbu : 0)
    }

    // adj249：小节线改为**每个声部单独绘制**（参考单声部：高度 = 该声部音符行高），
    // 不再上下贯穿整个多声部块与词部；且只在该声部实际有小节线的位置画线（不多出）。
    // 各声部 x 统一（块级小节对齐），y 取该声部行高（复用单声部小节线高度公式）。
    const bs = noteScaleOf(m.noteSize)
    const barX: number[] = []
    let xBar = blockStartX
    for (let b = 0; b < numBars; b++) {
      let bt: Extract<MusicToken, { kind: 'barline' }> | null = null
      for (const p of parts) {
        const s = p.segs[b]
        if (s?.bar) {
          bt = s.bar
          break
        }
      }
      const halfW = barlineTotalW(bt?.type ?? '|') / 2
      // 小节线按拍子累计位置：小节内容右端 = 小节起点 + BAR_PAD + 小节拍宽累计（去尾拍间距）
      // + 前面拍间距累计 + 空间/2（与单声部 bars 行一致）
      // 小节宽度 = 拍宽累计（含拍间距）；小节线在小节内容右端 + 空间/2（与音符段 x 一致）
      const barWb = useSpace ? (mspBarRelW[b] ?? 0) : ((beatStartX[barStartBeat[b] + barBeats[b]] ?? 0) - (beatStartX[barStartBeat[b]] ?? 0))
      // adj315：与 xBar 推进用同一 gapSpaces（barlinePad），小节线 = 小节内容右端 + 半间距
      // adj596：**末小节**改用「尾间隙」（末尾记号让位；无末尾记号时为 0，与旧行为一致）
      const barToNextGap = b < numBars - 1 ? gapSpaces[b] : lastTrailGap
      const lineX0 = xBar + BAR_PAD + barWb + barToNextGap / 2
      barX[b] = r1(
        Math.min(
          Math.max(lineX0, config.margin_left + halfW),
          pages[pageIndex].width - config.margin_right - halfW,
        ),
      )
      xBar += barWb + (b < numBars - 1 ? (b < gapSpaces.length ? gapSpaces[b] : 0) : 0)
    }
    /**
     * adj644（用户反馈"多声部的大括号与首个音符之间间距较大"）：**只把括号贴到音符一侧，音符不动**。
     *
     * 内容左端（`blockStartX + BAR_PAD`）由 `blockPad` 决定，而 `blockPad` 是 adj601 跨块
     * "小节线对齐"的基准 —— 曾经试过"不画序号时把 blockPad 调小"，结果"首小节带序号"的那一块
     * 整体右移 ≈7px、与上一组的线错开（adj601 的链式对齐断言当场失败）。
     * 所以改成：括号墨迹右缘离内容左端 `BRACE_CONTENT_GAP`（= 0.5×字号，与单声部
     * "内容左端 = 边距 + BAR_PAD"同一观感），其余一概不动。
     *
     * 块首要画小节序号时（adj625：序号画在括号与音符之间）括号**保持原位**，把那段空隙留给方框。
     */
    const BRACE_CONTENT_GAP = m.noteSize * 0.5
    const braceOldX = config.margin_left + labelPad + 2
    const braceYTop = voiceYTop[0] ?? blockY
    const braceYBottom = (voiceYTop[parts.length - 1] ?? blockY) + m.noteSize * 1.7
    const braceX =
      blockGapNeed > 0
        ? braceOldX
        : Math.max(
            braceOldX,
            blockStartX + BAR_PAD - BRACE_CONTENT_GAP - braceInkRightOffset(braceYTop, braceYBottom, m.noteSize),
          )
    // adj625：**块首那个序号**——多声部块的行首小节线同样不画（隐藏小节线），
    // 序号放在「**大括号与音符之间**」那条空隙里（用户口径），高度按**主声部**的小节线底缘算。
    /**
     * adj906（**用户定稿口径**）：「小节序号方块应放在小节线正下方……如果序号遇到临时多声部等
     * 与单声部旋律**不在同一水平线**的，标注在**主声部**的小节线下」。
     *
     * ⇒ 「主声部」= **`voice === 1`**（`Q:` / `Q1:` 那条主旋律），**不是 `parts[0]`**：
     * 源码里 `Q2:` 完全可能写在 `Q1:` 前面（多声部块的 parts 按**书写顺序**排），
     * 那时 `parts[0]` 是第二声部，序号就会挂到第二声部的线上 ✗。
     * 块内没有 voice 1 时退回**最小声部号**（仍比"盲目取第一个"更接近"主声部"）。
     */
    const mainVi = (() => {
      const i1 = parts.findIndex((p) => p.voice === 1)
      if (i1 >= 0) return i1
      let best = 0
      for (let k = 1; k < parts.length; k++) if ((parts[k]?.voice ?? 1) < (parts[best]?.voice ?? 1)) best = k
      return best
    })()
    {
      // 括号双线：左粗线在 braceX、右细线在 braceX + 3 ⇒ 可用空隙是 [braceX+3, blockStartX]，取中点
      const xGap = (braceX + BRACE_LINE_DX + blockStartX) / 2
      const yBottomTop = r1(voiceYTop[mainVi] + m.noteSize * 1.1 + 4.5 * bs)
      const fc = ord.findIndex((v) => v !== null)
      if (fc === 0 && isNumberedBar(ord[0])) {
        pushBarNumber(ord[0] as number, xGap, yBottomTop, parts[mainVi]?.voice ?? 1, parts[mainVi]?.groupIndex ?? 0)
      }
      /**
       * adj967：本块（= 一行）的**行末小节线**，写进 `prevRowEndLine` 供紧随其后的行使用 ——
       * y 取**主声部**那条线的底缘（与 `adj906`"序号挂在主声部小节线下"同一口径；`yBottomTop` 就是它）。
       */
      // adj970：同样带上这根线的 `marks` 与该块允许的方框顶上限（多声部块的行末线也可能带 `&ds`）
      prevRowEndLine =
        barX.length > 0
          ? {
              x: barX[barX.length - 1],
              y: yBottomTop,
              page: pageIndex,
              marks: barMarksAt(barX[barX.length - 1], pageIndex),
            }
          : null
    }
    for (let vi = 0; vi < parts.length; vi++) {
      const p = parts[vi]
      const vTop = voiceYTop[vi]
      const barNoteY = vTop + m.noteSize * 1.1
      const yTopBar = r1(barNoteY - 18.4 * bs)
      const yBottomBar = r1(barNoteY + 4.5 * bs)
      for (let b = 0; b < numBars; b++) {
        const seg = p.segs[b]
        if (!seg?.bar) continue
        if (b === 0 && seg.notes.length === 0 && seg.bar.type === '|') continue
        // adj625：**行中间**的小节序号只埋一次（取**主声部**那条小节线正下方；adj906 起按
        // `voice===1` 认主声部，见上面 `mainVi` 的说明）——
        // 这根收尾线正是「下一个算作小节的格」的左侧小节线；块首那格由上面的埋点负责。
        if (vi === mainVi) {
          const nc = nextCountedSeg(ord, b, numBars)
          // adj967b：同上 —— 幽灵末小节不画（`p` 就是主声部，用它自己的 segs 判"末尾空小节"）
          if (nc < numBars && isNumberedBar(ord[nc]) && !isGhostTrailingSeg(p.segs, nc)) {
            // adj970：同上（多声部块路径）——主声部这根线上有下方文本记号时，序号方框错开
            // （多声部块的 yTop / 歌词 / 间距都取主声部那一份）
            pushBarNumber(
              ord[nc] as number,
              barX[b],
              yBottomBar,
              p.voice,
              p.groupIndex,
              pageIndex,
              barNumberAvoid(ord[nc] as number, yBottomBar, seg.bar.marks),
            )
          }
        }
        const bid: LayoutId = { page: pageIndex, voice: p.voice, group: p.groupIndex, index: barCounter }
        pages[pageIndex].barlines.push({
          id: bid,
          type: seg.bar.type,
          marks: seg.bar.marks, // adj206
          voltaStart: seg.bar.voltaStart,
          voltaEnd: seg.bar.voltaEnd,
          voltaEndSlash: seg.bar.voltaEndSlash,
          voltaOnly: seg.bar.voltaOnly,
          comment: seg.bar.comment,
          // adj627：临时转调（`"d:..."`）
          keyChange: seg.bar.keyChange,
          ...(seg.bar.keyChange ? keyChangeFields(seg.bar.keyChange) : {}),
          x: barX[b],
          yTop: yTopBar,
          yBottom: yBottomBar,
          width: m.barlineWidth,
        })
        barCounter++
      }
    }

    pages[pageIndex].voiceBlocks.push({
      // adj275：括号在有效范围（margin_left 右侧）、顺延内推；adj276：按本组注释宽（labelPad）独立计算
      // adj644：不画小节序号时把括号**贴到音符一侧**（`braceX`，音符不动）
      x: r1(braceX),
      yTop: blockY,
      // adj271：yBottom = 最后声部曲部底。声部循环用 voiceHeights（含词行高）推进，
      // 第 2+ 声部位于词部下方；用纯曲 pureH 会偏上、括号没延伸到最后一曲部，
      // 故用 voiceYTop[last]（含词推进到的最后声部曲顶）+ 曲部高 noteSize*1.7
      yBottom: voiceYTop[parts.length - 1] + m.noteSize * 1.7,
      voices: blockVoices,
      // adj280：每声部曲部中心（音符数字垂直中心 = 曲顶 + 0.85×noteSize），注释与曲部垂直居中
      voiceCenters: voiceYTop.map((yt) => r1(yt + m.noteSize * 0.85)),
    })

    // adj601：记下本块每小节的**内容宽**，供下一组多声部块做"小节线对齐"的下限
    lastMultiBarW = Array.from({ length: numBars }, (_, b) =>
      useSpace
        ? (mspBarRelW[b] ?? 0)
        : ((beatStartX[barStartBeat[b] + barBeats[b]] ?? 0) - (beatStartX[barStartBeat[b]] ?? 0)),
    )
    // adj644：同时记下每小节线相对"内容右端"的偏移（对齐时补公式差用）
    lastMultiBarLineOff = Array.from({ length: numBars }, (_, b) =>
      ((b < numBars - 1 ? (gapSpaces[b] ?? 0) : lastTrailGap) / 2),
    )

    y = blockY + blockH
  }

  // ---- 构建排版单元序列（含分页标记） ----
  const events: ({ kind: 'unit'; unit: Unit } | { kind: 'pagebreak' })[] = []
  let cur: UnitGroup[] = []
  let curVoices = new Set<number>()
  const flush = () => {
    if (cur.length > 0) {
      events.push({ kind: 'unit', unit: { groups: cur, multi: curVoices.size > 1 } })
      cur = []
      curVoices = new Set()
    }
  }
  for (const line of result.lines) {
    if (line.kind === 'pagebreak') {
      flush()
      events.push({ kind: 'pagebreak' })
      continue
    }
    if (line.kind !== 'music') continue
    const groupIndex = result.groups.findIndex((g) => g.music === line)
    if (groupIndex === -1) continue
    const group = result.groups[groupIndex]
    const v = group.music.voice
    if (cur.length > 0 && curVoices.has(v)) flush()
    cur.push({ groupIndex, group })
    curVoices.add(v)
  }
  flush()

  /**
   * adj625：**全曲连续**的小节计数——每个 group 的起始小节序号。
   *
   * 口径（用户确认"全曲连续编号"）：
   *  · 从第 1 小节数到底，**换行/换曲部都不断号**；
   *  · 多声部块内各声部是**同一批小节**（纵向堆叠）⇒ 该块整体只推进一次，
   *    推进量取各声部小节数的**最大值**（与 `placeVoiceBlock` 的 `numBars` 同源）；
   *  · "小节数"按 `splitBars` 分段计，**组首空 seg（那是行首小节线）不算小节**。
   */
  const startBarOfGroup = new Map<number, number>()
  {
    let acc = 1
    for (const ev of events) {
      if (ev.kind !== 'unit') continue
      let unitBars = 0
      for (const { groupIndex, group } of ev.unit.groups) {
        unitBars = Math.max(unitBars, countMeasures(group.music.tokens))
        startBarOfGroup.set(groupIndex, acc)
      }
      acc += unitBars
    }
  }

  /**
   * adj1323：**按排版单元算“每小节生效调号”**。
   *
   * 旧实现 `effectiveKeysOf` 每组都从描述头调号起算 ⇒ 转调线写在上一行末尾时，下一行排版丢调号，
   * 而播放端走查是沿着 `seq` 连续带 `curKey` 的（实测 `C4,D4,E4,F4` vs `E4,F#4,G4`）。
   * 这里按单元统一：
   *  · 起始调号 = 上一单元该声部的结束调号；
   *  · 单元内任一声部写在同一小节边界上的 `d:` 都对整块生效（与播放端 mergeBarItems 同口径）；
   *  · 单元结束把所有声部更新到单元末调号；`[fenye]` 断单元但不重置调号。
   */
  {
    const lastKeyByVoice = new Map<number, number>()
    for (const ev of events) {
      if (ev.kind !== 'unit') continue
      const parts = ev.unit.groups.map(({ groupIndex, group }) => ({
        groupIndex,
        voice: group.music.voice,
        segs: splitBars(group.music.tokens),
      }))
      if (parts.length === 0) continue
      const start = lastKeyByVoice.get(parts[0].voice) ?? keySemitone
      const maxSegs = Math.max(...parts.map((p) => p.segs.length))
      const changeAt: ({ targetKey?: number; clear?: boolean } | undefined)[] = new Array(maxSegs)
      for (const p of parts) {
        for (let b = 0; b < p.segs.length; b++) {
          const kc = p.segs[b].bar?.keyChange
          if (kc && !changeAt[b]) changeAt[b] = kc
        }
      }
      const keys: number[] = []
      let cur = start
      for (let b = 0; b < maxSegs; b++) {
        keys.push(cur)
        cur = keyAfter(cur, changeAt[b], keySemitone)
      }
      for (const p of parts) {
        keysAtByGroup.set(p.groupIndex, keys.slice(0, p.segs.length))
        lastKeyByVoice.set(p.voice, cur)
      }
    }
  }

  /**
   * adj925（**用户裁定**）+ adj935（**收窄**）：**整份谱的最后一行**是哪个排版单元 —— 只有它才看
   * `align_min_bars` 阈值（非末行一律两端对齐撑满）。这里按"最后一个 `kind === 'unit'` 的事件"认：
   *  · 单声部单元 ⇒ 该单元**最后一行**才是末行（`placeGroup` 里按 `ri === rows.length - 1` 认）；
   *  · 多声部单元 ⇒ **一块即一行**（多声部块内部不折行）⇒ 整个块就是末行。
   * 末尾的 `pagebreak` 不影响（那是"翻页"，不是内容）。
   * ⚠ adj935：末行**只看这一条**（`isLastRowOfScore`）—— `adj925` 时那条"本曲部只有一行也算末行"
   * 已删除（见 `placeMusicRow` 的注释）。
   */
  const lastUnit: Unit | null = (() => {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (e.kind === 'unit') return e.unit
    }
    return null
  })()

  /**
   * adj935（用户裁定）：**整份谱一共几个排版单元** —— `placeGroup` 用它把 `adj421`
   * 「单行曲部按 `align_min_bars` 预分槽」的生效范围收窄成「**整份谱只有一行**」：
   * 只有一个排版单元（且该单元只有一行）时，"单行曲部"才等于"整份谱只有一行"。
   */
  const unitCount = events.reduce((n, e) => (e.kind === 'unit' ? n + 1 : n), 0)

  // ---- 按事件序列排版 ----
  for (const ev of events) {
    if (ev.kind === 'pagebreak') {
      pageIndex = pages.length
      startPage()
      y = m.bodyTopH // 后续页不占描述头区域
      lastMultiBarW = null // adj601：跨页不做小节线对齐
      lastMultiBarLineOff = null
      continue
    }
    const { unit } = ev
    // adj925：本单元是不是"整份谱最后一行"所在的那个单元（见 `lastUnit` 的说明）
    const isLastUnit = unit === lastUnit
    if (unit.multi) {
      placeVoiceBlock(unit, startBarOfGroup.get(unit.groups[0]?.groupIndex ?? -1) ?? 1, isLastUnit)
    } else {
      for (const { groupIndex, group } of unit.groups) {
        placeGroup(groupIndex, group.music.voice, group.music.tokens, group.lyrics, startBarOfGroup.get(groupIndex) ?? 1, isLastUnit)
      }
    }
  }

  // ---- 连音线后处理（M7c）----
  const notesByIndex = new Map<number, PlacedToken>()
  for (const p of pages) for (const n of p.notes) notesByIndex.set(n.id.index, n)

  /**
   * adj723q（用户报「`{dsb}` 行的连音线压在段层音符上」的**根因**）：
   * **段层音符的 `(y, 行)`** —— 主旋律连音线路径**不该**为段落`( … )`建线。
   *
   * 段层路径（`placeSegmentOverlays`）已经为段内 `( … )` 建了自己的线
   * （带 `layerBase`，按**段层**基线定位）。若主旋律路径**再建一份**，那一份是按
   * **行基线**定位的、随后又被 `shiftEnvelopeDown()` 当作"下层内容"再下移 `dy/2`
   * ⇒ 线段压到段层音符上（实测 `y=183.8` 而段层墨迹顶 `155.7`，两条线并存）。
   *
   * 判据：连音线两端音符的 `y` **都不等于所在行的基线**（段层音符被抬/降到别的 y）⇒ 段内线。
   * （主旋律音符恒等于行基线 `rows[rowA].y`。）
   */
  const segNoteKeys = new Set<string>()
  for (const n of pages.flatMap((p) => p.notes)) {
    if (n.parentY === undefined) continue // 段层/包络内音符都带 `parentY`
    segNoteKeys.add(`${n.y.toFixed(1)}`)
  }

  /**
   * adj973：**连音线配对已搬到 `parser/slurPairs.ts`**（唯一一份纯函数）——这里是**消费方**，
   * 不再自己配对。搬走的理由：① "哪几条连音线没画出来"要变成**告警**，而告警得进 `parseResult.errors`
   * 才能被应用/插件/CLI 同时看见；② 配对与几何无关（纯 token 逻辑），放在解析期更合适；
   * ③ 两处各写一份必然漂（本项目的老毛病）。
   */
  const slurPairs = result.slurPairs ?? []

  /**
   * `adj54`：每个音符索引对应的「音符单位数」——基础 1，增时线每根折算 +1、
   * 附点按 (1+0.5×附点数) 乘算（如 `1-` = 2、`1.` = 1.5、`1-.` = 3），供自动样式判断连音线长度。
   * （此前与配对挤在同一个循环里；配对搬走后这里单独走一遍，口径不变。）
   */
  const noteUnits: number[] = []
  for (const group of result.groups) {
    for (const t of group.music.tokens) {
      if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
        noteUnits.push((1 + t.augmentCount) * (1 + 0.5 * t.dots))
      }
    }
  }

  /** 连音线样式：0 自动（2-4 音符单位弧线、>4 平顶，adj54 增时线/附点折算）| 1 圆弧 | 2 平顶 */
  const slurStyleOf = (unitCount: number): 'arc' | 'flat' => {
    if (config.lianyinxian_type === 1) return 'arc'
    if (config.lianyinxian_type === 2) return 'flat'
    return unitCount <= 4 ? 'arc' : 'flat'
  }

  // 可视行分组（页内 y 相同 → 同一行；跨页按放置顺序编号），供跨行连音符判定
  const rows: { page: number; y: number; notes: PlacedToken[] }[] = []
  const rowOfNote = new Map<number, number>()
  for (const p of pages) {
    const byY = new Map<number, PlacedToken[]>()
    for (const n of p.notes) {
      const arr = byY.get(n.y)
      if (arr) arr.push(n)
      else byY.set(n.y, [n])
    }
    const ys = [...byY.keys()].sort((p1, p2) => p1 - p2)
    for (const y of ys) {
      const notes = byY.get(y)!.slice().sort((m, n) => m.x - n.x)
      const rowIdx = rows.length
      rows.push({ page: p.index, y, notes })
      for (const n of notes) rowOfNote.set(n.id.index, rowIdx)
    }
  }

  // 有效对（含跨行对）；同时统计每行最大嵌套深度 → 外层在上、内层向下错开
  interface SlurInfo {
    sp: (typeof slurPairs)[number]
    a: PlacedToken
    b: PlacedToken
    rowA: number
    rowB: number
    /** 渲染段（adj137：外层连音线被内层括号对分割，如 (1 (2) 3) → [1,2] 与 [2,3]） */
    segs: [number, number][]
  }
  /** 计算连音线渲染段：被范围内退化内层对（单音符，如 (1 (2) 3) 的 (2)）分割 */
  const segsOf = (sp: (typeof slurPairs)[number]): [number, number][] => {
    if (sp.start === sp.end) return [] // 退化对自身不渲染
    // adj137：仅退化内层对（p.start === p.end，范围在外部内部）打断外层；
    // 普通嵌套（内层多音符）保持整条（既有行为）
    const inner = slurPairs
      .filter((p) => p.depth > sp.depth && p.start === p.end && p.start > sp.start && p.end < sp.end)
      .sort((a, b) => a.start - b.start)
    if (inner.length === 0) return [[sp.start, sp.end]]
    const segs: [number, number][] = []
    let cur = sp.start
    for (const p of inner) {
      if (p.start < cur) continue
      if (p.start > cur) segs.push([cur, p.start])
      cur = Math.max(cur, p.end)
      if (cur >= sp.end) break
    }
    if (cur < sp.end) segs.push([cur, sp.end])
    return segs.length > 0 ? segs : [[sp.start, sp.end]]
  }
  const slurInfos: SlurInfo[] = []
  /**
   * adj1324：反复跳回的 wrap 线若与一条普通同行连音线**结束在同一音符**，
   * 普通线已经画了这段弧（如第 19 行 `(6/[5/] |: 6/)`）；不要再从行首补一条
   * 长横线，否则看起来像从左边距开始、实际重复。
   */
  const regularSlurEnds = new Set(
    slurPairs
      .filter(
        (p) =>
          !p.wrap &&
          !p.houseTie &&
          rowOfNote.get(p.start) !== undefined &&
          rowOfNote.get(p.start) === rowOfNote.get(p.end),
      )
      .map((p) => p.end),
  )
  /** 多个“前半段”跳回同一个后半段时，后半段只画一次 */
  const seenWrapEnds = new Set<number>()
  /** 只隐藏 wrap 的后半段，前半段仍要画（用户：25 行 `(6/[5/] :|` 要有前半段） */
  const suppressWrapRight = new Set<(typeof slurPairs)[number]>()
  for (const sp of slurPairs) {
    if (sp.wrap) {
      if (regularSlurEnds.has(sp.end) || seenWrapEnds.has(sp.end)) suppressWrapRight.add(sp)
      else seenWrapEnds.add(sp.end)
    }
    // adj137：同行外层才被退化内层打断；跨行外层保持整段（LIFO 跨行两半行为不变）
    const aAll = notesByIndex.get(sp.start)
    const bAll = notesByIndex.get(sp.end)
    const rowAllA = aAll ? rowOfNote.get(sp.start) : undefined
    const rowAllB = bAll ? rowOfNote.get(sp.end) : undefined
    const segs =
      rowAllA !== undefined && rowAllA === rowAllB && sp.start !== sp.end ? segsOf(sp) : sp.start === sp.end ? [] : [[sp.start, sp.end]]
    if (segs.length === 0) continue // 退化对不渲染
    for (const [s0, s1] of segs) {
      const a = notesByIndex.get(s0)
      const b = notesByIndex.get(s1)
      const rowA = a ? rowOfNote.get(s0) : undefined
      const rowB = b ? rowOfNote.get(s1) : undefined
      if (!a || !b || rowA === undefined || rowB === undefined) continue
      /**
       * adj723q：**段内连音线交给段层路径**（`placeSegmentOverlays` 会为它建带 `layerBase` 的线）。
       * 端点都落在段层音符上 ⇒ 主旋律路径不建，避免"两份、其中一份被误下移"。
       */
      if (segNoteKeys.has(a.y.toFixed(1)) && segNoteKeys.has(b.y.toFixed(1))) continue
      slurInfos.push({ sp, a, b, rowA, rowB, segs: [[s0, s1]] })
    }
  }
  // adj44：每对连音符的嵌套抬升 = 与其音符范围重叠的所有连音符的最大深度差 ×2
  // （多层嵌套每层抬 2px（adj95，原 7px 过疏）；独立连音符（无更深的连音符与之重叠）抬升 0，
  //  避免同排其他嵌套把它抬高——间距保持紧凑不虚大）
  // adj137：重叠判定用严格包含（相邻段如 [1,2] 与 [2,3] 端点相接不算重叠，保持等高）
  const nestedRaise: number[] = slurInfos.map((info) => {
    let maxOverlap = info.sp.depth
    for (const other of slurInfos) {
      if (other === info) continue
      const o = other.sp
      // 音符范围重叠（含跨行对）且深度更深 → 视为嵌套/包含关系
      if (o.depth > info.sp.depth && o.start < info.sp.end && info.sp.start < o.end) {
        maxOverlap = Math.max(maxOverlap, o.depth)
      }
    }
    return (maxOverlap - info.sp.depth) * 2
  })

  const highOf = (n: PlacedToken) =>
    n.token.kind === 'note' && n.token.octaveShift > 0 ? n.token.octaveShift : 0
  /**
   * 该行连音线基准 y（adj60 层级化）：线底距「数字顶（无高八度）或最高高八度点顶（有）」LAYER_GAP=2；
   * 线为 stroke（中心 y，宽 SLUR_W）→ 中心 = 元素顶 - LAYER_GAP - SLUR_W/2。
   * 高八度点层顶 = 基线 - 0.8×noteSize - LAYER_GAP - 2r - (hi-1)×INNER_GAP（octaveTopY）。
   * adj132：再上移 修饰符层数 ×（符号高 + 层距）；adj135：取消倚音自动避让
   * （影响所有连音线），改用 (+ 手动抬升。
   * 嵌套错开：外层线上移 raise（仅当确实包含内层线时，adj44）。
   *
   * adj689：`hi`/`symCount` 一律按**整行**给出（见 `rowSlurY`）——"线要避开其下所有音符的
   * 高八度点/修饰符"这条口径从"本条覆盖的区间"扩到"整行"。
   */
  const slurYFor = (y: number, hi: number, syms: readonly string[], raise: number) => {
    const s = noteScaleOf(m.noteSize)
    const topY = hi > 0 ? octaveTopY(y, hi, m.noteSize) : y - m.noteSize * DIGIT_HEIGHT_RATIO
    let base = topY - LAYER_GAP * s - (SLUR_W * s) / 2
    /**
     * adj723p（用户要求"把查表做了"）：每个"本音符修饰符"的让位高度**按符号查表**
     * （`markReserveRatio(sym) × s`），不再用整层 `10×s + LAYER_GAP×s`（`10×s` 是**符号字号**），
     * 也不用单值近似 `MARK_STACK_RATIO`——各符号的**墨迹高**差别很大
     * （实测 `sby` 3.31×s 而 `xhy` 8.84×s）。
     *
     * 波音与高八度点、其它上方修饰符**同等对待**（用户明确）。
     * 表面值由 `MODIFIER_GLYPHS[].box` 推导，同源；见 `spacing.ts` 的 `MARK_INK_H_RATIO`。
     */
    for (const sym of syms) base -= markReserveRatio(sym) * s
    return base - raise
  }
  /**
   * adj689（用户报「同一行连音线垂直错位，不有多处」）：**同一视觉行内所有连音线共用一条基准 y**。
   *
   * 原口径是"每条线按**自己覆盖的音符区间**取 `max(高八度点数)` 与 `max(修饰符层数)`"，
   * 于是同一行里两条**本应齐平**的连线会一高一低——用户原谱 `(1'// 7// 6//) (6// 6/)`：
   * 前者区间含 `1'` ⇒ 抬过一个高八度点（y=278.1），后者区间只含 `6// 6/` ⇒ 不抬（y=281.7），
   * 同一小节里差 **3.6px**；其它行里还有差到十几 px 的。
   *
   * 记谱惯例也是"同一行连音线同高"。所以改成按**整行**求"该行最高的元素顶"，
   * 行内共用；`raise`（嵌套错开 / `(+` `(-` 手动升降）仍在基准之上逐条叠加——那才是该错开的部分。
   */
  /**
   * ⚠ `adj723r`：`maxHiOfRow` / `maxSymListOfRow` / `rowSlurY` **已删除**——
   * 用户口径「**都就自己范围内的修饰符来定连音线高度，不要求整行的连音线水平对齐**」
   * 明确否掉了"行级取最大"。连音线一律走 `spanSlurY()`（按本线区间），跨行两半也一样。
   */

  /**
   * adj723i（用户口径）：「**以元素墨迹不重叠、不覆盖为原则，让层级间保持适当间距即可**」
   * ⇒ 连音线只需避开**自己下方**的元素，**能低就低**；不为了"整行齐平"而让全行都被无关音符抬高。
   *
   * ## 根因（实测）
   * `adj689` 为了让同行线齐平，把 `hi`（高八度点数）与 `sym`（上方修饰符层数）**都**扩到整行。
   * 于是行内**任意一个**音符带高八度点/修饰符，**全行每条线**都多抬：
   * ```
   * 一行里只有一个 `1'/` ⇒ 全行线多抬 1×3.6px
   * 一行里只有一个 `3//&sby` ⇒ 全行线多抬 10×s + LAYER_GAP×s ≈ 8.0px
   * ```
   * 实测（用户先后给的两批原谱，弧顶到数字墨迹顶的间隙）：
   * 修前中位 **8.42px / 最大 15.25px**；按本线区间后有 18/21 条落到 **2.95~4px**。
   *
   * ## 现行口径
   * · `hi` / `sym` **都按"本线覆盖的音符区间"**求（判据 `x ∈ [x1−2, x2+2]`，与旧实现同源）；
   * · 锚点 y 取**该行最低音符的 y**（行内各线共用基准，避免同行不同高）；
   * · **行内齐平**只保留 `alignRowSlurBaselines` 那一条路径（`{dsb}` 多段下移量不同时才需要）。
   *
   * ⚠ 权衡：行内若有**别的**音符带高八度点，而本线区间内没有，则本线可以更低（可能与那条点同高）。
   * 这是用户明确选择的方向（"不重叠即可、能低就低"）——`adj60` 那条"避让高八度点"的断言
   * 仍然成立，因为它用的用例里高八度点**就在本线区间内**。
   */
  const spanSlurY = (anchor: PlacedToken, rowIdx: number, x1: number, x2: number, raise: number): number => {
    /**
     * 区间判据：**音符槽中心**落在 `[x1−半槽, x2+半槽]`。
     *
     * 为什么用"中心 ± 半槽"而不是直接比 `n.x`：连音线端点相对音符中心是**内缩**的
     * （`x1 = 中心 + halfDig + s`、`x2 = 中心 − halfDig − s` ⇒ 每端内缩约 `halfDig + s ≈ 7.2px`）。
     * 直接比 `n.x` 会把**被点的那个音符本身**漏掉——实测 `1 ( 2' 3 ) 4` 里 `2'`（高八度点）
     * 就被漏掉，线不再避让高音点（`adj60` 断言 `y=142.2 expect=138.84`）。
     */
    const halfSlot = 4.5
    const cLo = Math.min(x1, x2) - halfSlot
    const cHi = Math.max(x1, x2) + halfSlot
    const rowNotes = rows[rowIdx]?.notes ?? []
    let hi = 0
    /** adj723p：让位量按符号查表 ⇒ 收集**本线区间内**的修饰符清单（取层数最多者） */
    let symList: string[] = []
    /**
     * 锚点 y：取**本线区间内**音符的最低 y（**不是**整行的最低）。
     *
     * adj723k（用户口径 b）：「**各线按自己区间定位、能低就低**」。
     * 原口径用"整行最低音符的 y"，于是行内只要有一个**低八度**音符（如 `6,/`），
     * 全行连线都被顶到那个低位置之上——实测用户原谱
     * `Q :|/["结束句" 2/ 1/ 2/ (1/ 1)- …]` 三条线全骑在 `y=142.2`，看着"整行偏高"。
     * 本线只该避开**自己下方**的音符（与"层级④跳房子在③连音线之上"配套）。
     */
    let baseY = Number.NaN
    /**
     * ⚠ 必须**限定在本行内**（`rowIdx`）！
     *
     * `rows` 是**整页/整组的所有行**，只按 x 过滤会把**别的行**同列的音符算进来——
     * 各行的行首 x 相同，于是本行的线会拿到第 1 行的 y，**整条线跳到第一行去**
     * （用户报「连音线没有在当前行，都跳到第一行了」）。
     * 上一版用 `rows[rowIdx].notes` 求行内最低 y，天然只在本行；改成"本线区间"时
     * 遍历了全部 `rows` 却漏了行过滤，这是那次改动的回归。
     */
    for (const r of [rows[rowIdx]].filter(Boolean)) {
      for (const n of r.notes) {
        const c = n.x + n.width / 2
        if (c < cLo || c > cHi) continue
        if (Number.isNaN(baseY) || n.y < baseY) baseY = n.y
        hi = Math.max(hi, highOf(n))
        if (n.token.kind === 'note') {
          /**
           * adj723m（用户**更正**口径，附例 `(1/ (1&sby)- | 1)`）：
           * 「波音与连音线**明显会重叠**，不符合元素墨迹不重叠不覆盖原则，
           *  这里的前后连音**都应该抬高**，**与高八度点或其它修饰符一样**」。
           *
           * ⚠ 本轮早前我按"波音在连音线**下方**"把波音类记号排除在避让高度之外，
           * 那是**理解错了**（那个说法原本指的是"波音应当被连音线让开"，不是"不用让"）。
           * 实测 `(1&sby)` 的波音墨迹顶与相邻连音线弧顶**相交**，必须计入。
           *
           * 故这里恢复"**所有上方修饰符都让位**"（只排除不占纵向的 `hx`）——
           * 与高八度点（`hi`）同等对待。
           */
          const above = n.token.symbols.filter((x) => x !== 'hx')
          if (above.length > symList.length) symList = [...above]
        }
      }
    }
    if (Number.isNaN(baseY)) baseY = rowNotes.length > 0 ? Math.min(...rowNotes.map((n) => n.y)) : anchor.y
    return slurYFor(baseY, hi, symList, raise)
  }
  /**
   * adj723l：同上，但**不含 `raise`**（= 该线"基础高度"）——供"同行齐平"只统一基础高度用。
   * 齐平后再把各条自己的 `raise` 加回去，嵌套错开（`adj95`）才不被抹平。
   */
  const spanSlurBaseY = (anchor: PlacedToken, rowIdx: number, x1: number, x2: number): number =>
    spanSlurY(anchor, rowIdx, x1, x2, 0)
  /** 行内跳房子线最低 y + 2s（adj134：连音线不得高于跳房子线，避免与其重叠） */
  const voltaFloorY = (rowIdx: number): number | null => {
    const r = rows[rowIdx]
    const barY = r.y - 18.4 * noteScaleOf(m.noteSize)
    let floor: number | null = null
    for (const b of pages[r.page].barlines) {
      if (Math.abs(b.yTop - barY) < 1 && b.voltaStart) {
        const vy =
          b.yTop - VOLTA_BAR_GAP - (b.voltaStart.plus ?? 0) * VOLTA_RAISE + (b.voltaStart.minus ?? 0) * VOLTA_RAISE
        if (floor === null || vy < floor) floor = vy
      }
    }
    return floor === null ? null : floor + 2 * noteScaleOf(m.noteSize)
  }

  /** 行首小节线中心 x（跨行连音符右半部从行首小节线处开始，adj106）；
   *  仅取「位于行首音符左侧」的小节线（行首真有节线才从其开始），否则 null 用边距 */
  const rowStartBarX = (rowIdx: number): number | null => {
    const r = rows[rowIdx]
    // adj216：小节线上端偏移 18.4×s（随音符字号）——固定 18.4 在 note_size≠18 时失配
    const barY = r.y - 18.4 * noteScaleOf(m.noteSize)
    const firstNoteX = r.notes[0]?.x ?? Infinity
    let minX: number | null = null
    for (const b of pages[r.page].barlines) {
      if (Math.abs(b.yTop - barY) < 1 && b.x < firstNoteX && (minX === null || b.x < minX)) minX = b.x
    }
    return minX
  }

  /**
   * adj651（用户要求）：**跳房子首音的起始小节线 x**（不是则 null）。
   *
   * 跨行连音线右半部原先一律从「行首小节线 / 页面左边距」接进来，落在跳房子首音上时
   * 会拉出一条横贯 `0 2 :|` 之类谱面内容的长线（用户报「跨跳房子时表现不对」）。
   * 现在改为从**该房子的起始小节线**接进来——线正好从房子线的左端起笔，接住房子首音。
   */
  const voltaStartBarX = (rowIdx: number, note: PlacedToken): number | null => {
    const r = rows[rowIdx]
    const barY = r.y - 18.4 * noteScaleOf(m.noteSize)
    let x: number | null = null
    for (const b of pages[r.page].barlines) {
      if (Math.abs(b.yTop - barY) >= 1) continue
      if (!b.voltaStart || b.x >= note.x) continue
      if (x === null || b.x > x) x = b.x
    }
    if (x === null) return null
    // 必须是**首音**：这根房子线与该音符之间不夹别的音符（线接的是房子开头）
    for (const n of r.notes) if (n.x > x && n.x < note.x) return null
    return x
  }

  /** 行末小节线 x（该行 x 最大的小节线；无则 null；adj199 自然宽行连音线左半终点） */
  const rowEndBarX = (rowIdx: number): number | null => {
    const r = rows[rowIdx]
    // adj216：同 rowStartBarX，随音符字号缩放
    const barY = r.y - 18.4 * noteScaleOf(m.noteSize)
    let maxX: number | null = null
    for (const b of pages[r.page].barlines) {
      if (Math.abs(b.yTop - barY) < 1 && (maxX === null || b.x > maxX)) maxX = b.x
    }
    return maxX
  }

  /**
   * adj1361（用户报「跨反复连音线画过了 `:|`」）：反复跳回线（`sp.wrap`）的左半部应当画到
   * **反复终点 `:|`**，而不是整行最后的小节线。第 7 个 Q 行 `(6,... :|["2." ...` 里 `:|` 在行中，
   * 旧逻辑用 `rowEndBarX` 会一直画到 2 房子/行末。取起点 `note` 之后**最近**的 `:|` / `:|:`。
   */
  const wrapEndBarX = (rowIdx: number, note: PlacedToken): number | null => {
    const r = rows[rowIdx]
    const barY = r.y - 18.4 * noteScaleOf(m.noteSize)
    let x: number | null = null
    for (const b of pages[r.page].barlines) {
      if (Math.abs(b.yTop - barY) >= 1) continue
      if (b.type !== ':|' && b.type !== ':|:') continue
      if (b.x <= note.x) continue
      if (x === null || b.x < x) x = b.x
    }
    return x
  }

  for (let si = 0; si < slurInfos.length; si++) {
    const { sp, a, b, rowA, rowB } = slurInfos[si]
    const noteCount = sp.end - sp.start + 1 // 覆盖的 token 数（tupletCount 标签用，adj43）
    // adj54：自动样式按「音符单位数」判断（增时线/附点折算进长度），>4 单位用平顶
    let unitCount = 0
    for (let i = sp.start; i <= sp.end; i++) unitCount += noteUnits[i] ?? 1
    const baseStyle = slurStyleOf(unitCount)
    // adj106：嵌套时外层连音线一律平顶（nestedRaise>0 = 被更深线包含/包裹），
    // 平顶线层次清晰不与内层圆弧交叉，保证美观
    const style = nestedRaise[si] > 0 ? 'flat' : baseStyle
    // adj140：跨行连音线统一平顶（用户要求跨行显示平顶线，非弧线——
    // 弧线跨行两端行高差大、且不易延伸到行末小节线；嵌套外层同平顶）
    const crossRowStyle: 'arc' | 'flat' = 'flat'
    // adj108：连音线端点 = 数字槽中心 ± 1px×s（原固定 6.58/4.58，字号变化时端点错位）
    const sSlur = noteScaleOf(m.noteSize)
    const halfDig = halfDigitW(m.noteSize)
    // adj44 嵌套抬升 + adj135：(+ 抬升 / adj136：(- 下降（每级 2px，与跳房子类似）
    const raise = nestedRaise[si] + (sp.plus ?? 0) * VOLTA_RAISE - (sp.minus ?? 0) * VOLTA_RAISE
    if (rowA === rowB) {
      // adj723i：端点先算出来，供"按本线区间求基准 y"使用
      const sx1 = r1(a.x + halfDig + sSlur)
      const sx2 = r1(b.x + halfDig - sSlur)
      pages[a.id.page].slurs.push({
        // 起点=开始音符数字槽中心右 1px×s、终点=结束音符数字槽中心左 1px×s
        x1: sx1,
        x2: sx2,
        // adj689：同行线**齐平**（由 `alignRowSlurBaselines` 收成一条）；
        // adj723i：但基准改按**本线自己覆盖的音符区间**求——不再被行内**无关**音符的
        // 高八度点/修饰符抬高（用户报「连音线离音符太远」，实测多抬 3.6~8.7px）
        // adj723l：`y` 只按**本线自身区间**算（不含跳房子下限钳制——那一步在齐平之后做，
        // 否则 `baseYNoRaise`/`raise` 会被钳制量污染，齐平就算错了）
        y: r1(spanSlurY(a, rowA, sx1, sx2, raise)),
        // adj723l：基础高度（不含 `raise`）——"同行齐平"只统一它，之后再各自加回 `raise`
        baseYNoRaise: r1(spanSlurBaseY(a, rowA, sx1, sx2)),
        // adj723l：本行的跳房子下限（`voltaFloorY`）——齐平之后再统一钳制（见 `alignRowSlurBaselines`）
        voltaFloor: voltaFloorY(rowA) ?? undefined,
        depth: sp.depth,
        style,
        // 仅平均连音组 (y...) 标数字（普通连音线 (…) 不加，adj43）
        tupletCount: sp.tuplet ? noteCount : undefined,
        // adj689/adj689b：带上归属行号与行顶——段层下移、行基准统一落地都要用
        row: rowA,
        rowTop: r1(rows[rowA].y),
      })
    } else if (rowB === rowA + 1 || sp.houseTie || sp.wrap) {
      // 相邻行：上一行左半部（开始 → 行末小节线）、下一行右半部（边距 → 结束）；
      // 行首/行末均为连音符最高点；相隔多行视为误输入，不渲染
      //
      // adj651b（用户真实谱面）：**跨跳房子的延续线不受"相邻行"限制**——原谱里房子 1 的跨线连音
      // 在第 1 行、房子 2 / 结束句的首音在第 3 行（中间还隔着整行音符），隔了 2 个视觉行就一条都不画了。
      // 延续线的语义本来就是"前面接过来了"，本来也不需要那一行紧邻 ⇒ 允许跨任意行，
      // 只在**终点所在行**画「该房子起始小节线 → 首音」那半条弧。
      const rA = rows[rowA]
      // adj143：撑满行左半横线延伸到**页面右边距**（原连到行末小节线，效果不理想）；
      // adj199：自然宽行（未撑满，≤3 小节/最后一行）左半到行末小节线即可，不延伸到右边距
      const rowAEndBar = rowEndBarX(rowA)
      // adj1361：反复跳回线的左半到 `:|` 为止（`:|` 之后的 2 房子/下一段不属于这半条线）
      const wrapEndBar = sp.wrap ? wrapEndBarX(rowA, a) : null
      const xEndA =
        wrapEndBar !== null
          ? wrapEndBar
          : rowAEndBar !== null && rowAEndBar < pages[rA.page].width - config.margin_right - 10
            ? rowAEndBar
            : pages[rA.page].width - config.margin_right
      // adj106：下一行始端 = 行首小节线（有则从其开始）否则从左边距开始
      // adj651：终点落在跳房子首音时，改为从**该房子的起始小节线**接进来（见 voltaStartBarX）
      const xStartB = voltaStartBarX(rowB, b) ?? rowStartBarX(rowB) ?? config.margin_left
      // adj651：跨跳房子的延续线只画右半部——左半部若照画，会从上一行的 5 拉出一小截短线，
      // 与「房子 1 的显式连线」叠在一起（用户参考图里上行是干净的一条弧）
      if (!sp.houseTie) {
        /**
         * adj723r（用户报「最后一个跨行连音线抬得过高」）：**左半部也按自己区间定高**。
         *
         * 原用 `rowSlurY(rowA, a, raise)`——**行级** `maxHiOfRow`/`maxSymListOfRow`，
         * 于是同行的**任一**音符带高八度点/修饰符，这条跨行线就被抬上去（与用户
         * 「都就自己范围内的修饰符来定连音线高度」相悖）。
         * 其"区间" = `a.x` → 行末（`xEndA`），故按该区间求 `hi`/`sym`。
         */
        const sx1 = r1(a.x + halfDig + sSlur)
        pages[rA.page].slurs.push({
          x1: sx1,
          x2: r1(xEndA),
          y: r1(Math.max(spanSlurY(a, rowA, sx1, xEndA, raise), voltaFloorY(rowA) ?? -Infinity)),
          depth: sp.depth,
          style: crossRowStyle,
          tupletCount: sp.tuplet ? noteCount : undefined,
          half: 'l', // 左半部：从最低处到行末最高点，右侧开口
          row: rowA, // adj689：归属行（下移筛选用）
          rowTop: r1(rows[rowA].y), // adj689b：行基准统一落地用
        })
      }
      /**
       * adj723r：右半部同理——"区间" = 行首（`xStartB`）→ `b.x`。
       */
      const sx2 = r1(b.x + halfDig - sSlur)
      if (!(sp.wrap && suppressWrapRight.has(sp))) {
        pages[rows[rowB].page].slurs.push({
          x1: r1(xStartB),
          x2: sx2,
          y: r1(Math.max(spanSlurY(b, rowB, xStartB, sx2, raise), voltaFloorY(rowB) ?? -Infinity)),
          depth: sp.depth,
          style: crossRowStyle,
          tupletCount: sp.tuplet ? noteCount : undefined,
          half: 'r', // 右半部：从行首最高点到最低处，左侧开口
          row: rowB, // adj689：右半部画在终点行
          rowTop: r1(rows[rowB].y), // adj689b
        })
      }
    }
  }

  // adj71：每行歌词按 x 排序后计算相邻最小间距（gapL），供渲染判断两侧是否密集会重叠
  for (const p of pages) {
    const byY = new Map<number, PlacedLyric[]>()
    for (const l of p.lyrics) {
      const arr = byY.get(l.y) ?? []
      arr.push(l)
      byY.set(l.y, arr)
    }
    for (const list of byY.values()) {
      list.sort((a, b) => a.x - b.x)
      list.forEach((l, i) => {
        const dPrev = i > 0 ? l.x - list[i - 1].x : Infinity
        const dNext = i < list.length - 1 ? list[i + 1].x - l.x : Infinity
        l.gapL = Math.min(dPrev, dNext)
      })
    }
  }

  // adj303：显示乐器名——@乐器名 / @@（切回默认）后第一个音符上方标注乐器名（仅在 showInstrument 开启时）
  // adj354：@@ 的默认乐器名与播放端（buildPlaySequence）一致——有 Y 用该声部 Y 乐器名；
  // 无 Y 用调用方传入 defaultInstrumentRef（试听音色列表第一启用音色）；再空回退『第一音色库第一音色（钢琴）』。
  // 直接用 parseInstrumentRef(...).instrument（纯乐器名），避免 resolveInstrument 只映射固定 6 种、漏掉 GM 音色名。
  // adj908：**未写 Y 的声部**这一条与播放端**共用同一个纯函数** `voiceDefaultInstrumentRef`
  // （此前两边各写一份 ⇒ 口径一变就会出现"标注的音色 ≠ 实际演奏的音色"）。
  // 新口径：voice ≥ 2 且没写 Y 时，取调用方「启用音色列表」第 (voice-1) 项（用户要求"各声部音色要不同"）。
  if (config.showInstrument === true) {
    const yInst = result.header.instruments
    const nameOfVoice = (voice: number): string =>
      parseInstrumentRef(
        voiceDefaultInstrumentRef({
          voice,
          yInstruments: yInst,
          defaultInstrumentRef,
          enabledInstrumentRefs,
        }) || INSTRUMENT_LIB_NAMES.piano,
      ).instrument
    for (const group of result.groups) {
      // 该声部默认乐器（按 Y 顺序；没写 Y 时按启用音色列表顺延、缺省回落全局默认）——@@ 恢复名用
      const voiceDefaultName = nameOfVoice(group.music.voice)
      let pending: string | null = null
      for (const tk of group.music.tokens) {
        if (tk.kind === 'instrument') {
          pending = tk.name != null ? tk.name : voiceDefaultName
        } else if (tk.kind === 'note' || tk.kind === 'rest' || tk.kind === 'rhythm') {
          if (pending !== null) {
            for (const page of pages) {
              const placed = page.notes.find((n) => n.token === tk)
              if (placed) {
                placed.instrumentLabel = pending
                break
              }
            }
            pending = null
          }
        }
      }
    }
  }

  /**
   * adj673（用户要求）：「`"p:4/4" 6--- ||` 小节线后面的空白过大」——把"独占小节的多拍长音"的
   * 块撑到小节内容右界（只改块宽/段位，不动 x）。
   *
   * adj905v：**这一趟必须排在 `placeSegmentOverlays` 之前**。它虽然"不动 x"，但会**重写
   * `n.segments`（格列）**，而段层落位（`beatToX`）正是按主旋律的**格列**算的 ——
   * 排在后面 ⇒ 段层对齐到的是**旧格**，长音被撑开之后整段错位。实测（首页「铃儿响叮当」末小节
   * `3 - - -` 独占一个小节，空间优先路径）：段层落在 `439.7 / 467.9 / 496.1`，
   * 而最终格列是 `451.0 / 480.6 / 510.1` ⇒ 末拍差 `14px` ✗。
   * 它自己的小节线过滤只取**非段层**小节线（`!b.segment`）⇒ 提前跑不影响"小节线已就位"。
   */
  fillWholeBarLongNotes(pages, config)

  // ---- adj427：临时段（`{bz … }` / `{dsb … }`）叠加层后处理 ----
  // 为什么放在**最后**：段是「叠加」——不占主旋律拍位、不改既有排版结果。
  // 在此一次性把段内容追加到 page.notes / page.barlines / page.segmentBrackets，
  // 完全不触碰前面 2500 行的放置逻辑，把扰动面压到最小（连音线/跳房子等后处理已跑完，
  // 不会把段内音符误纳入主旋律的连音配对与行高计算）。
  placeSegmentOverlays(pages, result, config, keySemitone, keysAtByGroup)

  /**
   * adj723q（用户报「`{dsb}` 行的连音线压在段层音符上」）：
   * **删掉主旋律路径为"段内连音线"重复建的那一份。**
   *
   * ## 现象与根因
   * 段层路径（`placeSegmentOverlays`）已为段内 `( … )` 建了**带 `layerBase`** 的线
   * （按段层基线定位，位置正确）。但主旋律路径（更早跑）**也**为同一段 token 建了一份
   * 不带 `layerBase` 的线——那份按**行基线**定位，随后被 `shiftEnvelopeDown()`
   * 当作"下层内容"又下移 `dy/2` ⇒ **线段压到段层音符上**
   * （实测 `y=183.8` 而段层墨迹顶 `155.7`；两条线同时存在）。
   *
   * ## 判据（"同 x 区间 + 段层线存在"）
   * 主旋律线若与某条**段层线**（`layerBase !== undefined`）的 x 区间实质重合
   * （两端各容差 `2px`）⇒ 它就是那一条的重复，删除。
   *
   * 为什么不在建线时就跳过：`slurInfos` 在**段层叠加之前**就建好了，那时
   * `pages[].notes` 里还没有段层音符，"端点是否属段层"判不出来（实测该判据不生效）。
   */
  for (const p of pages) {
    const segSlurs = p.slurs.filter((s) => s.layerBase !== undefined)
    if (segSlurs.length === 0) continue
    p.slurs = p.slurs.filter((s) => {
      if (s.layerBase !== undefined) return true
      /**
       * adj723s（用户报「主声部的连音线给修没了」）：判据必须**同时看 x 与纵向**。
       *
       * 只比 x 会误删：实测最小复现
       * `Q: 6// 0/ 5/ | {dsb (3// 2// 1//) 1// } (1'// 7// 6//) 6// 0/ 5/ |`
       * 里主路径那条是 `(1'// 7// 6//)`（端点 `y=181.9` ⇒ 线 `y=182.0`），
       * 段层那条是 `(3// 2// 1//)`（`y=154.0`）——**两条完全不同的线，x 恰好重合**
       * （`[208.4,240.0]`），按只看 x 的判据把主旋律那条删掉了。
       *
       * 真正的"重复"是**同一条线被两条路径各建一份** ⇒ 除 x 相同外，
       * **纵向也应吻合**（都是按同一条线的音符算出来的；差异只在"段层线跳过
       * `shiftEnvelopeDown` 的位移"这点上）。故要求 `|Δy| ≤ 4`（远小于 28 的两线间距，
       * 又足以容纳段层线未随包络下移的那点偏差）。
       */
      const dup = segSlurs.some(
        (g) => Math.abs(g.x1 - s.x1) <= 0.5 && Math.abs(g.x2 - s.x2) <= 0.5 && Math.abs(g.y - s.y) <= 4,
      )
      return !dup
    })
  }

  /**
   * adj689（用户口径）：**同组词部与曲部的间距，以上面曲部最低的那个声部的位置为曲部的基线**。
   *
   * 放在段层叠加**之后**：`{dsb}` 把包络内的主旋律下移 `dy/2`（下层 = 最低的那个声部），
   * 这个位移只有叠加完才知道；而歌词是按本行行顶那个音符排的，于是会落在已下移的声部里面。
   */
  alignLyricsToLowestVoice(pages, config)

  /**
   * adj905v：`fillWholeBarLongNotes` 已**前移**到 `placeSegmentOverlays` 之前 —— 它会重写主旋律的
   * **格列**，而段层落位正是按格列算的（排在后面必然错位，见那里的实测）。
   */

  /**
   * adj672/adj682（用户要求）：「歌词注释也要**不与歌词重叠**」+「**不占音符位**」+
   * 「**同一个 C 行的歌词应显示在同一水平线上**（含临时多声部）」+「两字较宽时靠近后字，
   * 容不下时**移到后字的上/下位置**」。放在最末：避让需要知道同一行全部歌词的最终 x。
   */
  // adj1358 + adj1361 批 7：实测字体墨迹先落进布局（消费入口设的同一份 InkMetrics），
  // 小节线避让与播放色块都消费同一份边界。
  refineNoteInkByFont(pages, config)
  keepBarlinesOutOfInk(pages, config)
  anchorKeyChangeLabels(pages, config)
  avoidLyricComments(pages, config)

  /**
   * adj689b：把**同一视觉行的连音线**统一落到"行顶 + 整行下移量"算出的那一条基准线上。
   *
   * 为什么还要这一步：`{dsb}` 是叠加后处理，同一行里可能有多段、**各段下移量不同**
   * （本轮实测 15.77 / 16.74 / 15.77）。连音线只按本段位移搬的话，同行的线就停在
   * 各自段落的位移上（实测同属第 3 行的两条差 0.9px）。
   */
  alignRowSlurBaselines(pages)

  /**
   * adj1008（**用户 2026-10-21 最终口径**）：「如果会压到歌词就放左边，否则放下边」。
   *
   * `barNumberAvoid` 只产出两个候选（`yDrop` 下移 / `xShift` 左移）。到这里，歌词已经全部落位，
   * 就按**这一格下面实际的歌词墨迹**二选一：
   *  · 下移后的方框**不与任何歌词墨迹相交** ⇒ 保留下移（小节线 → 修饰符 → 序号，垂直放）；
   *  · 会相交（压歌词）⇒ 改用左移。
   *
   * 为什么不在埋点时判：那时只有"整行有没有歌词"的信息（旧 `barNumberMaxTop` 按第一行歌词的 y 算），
   * 行里别处有歌词、**这一格空着**时也会被误判成"会压歌词"⇒ 用户看到的"下面没有歌词却放左边"。
   */
  {
    const ns = m.noteSize
    const bh = barNumberBoxH(ns)
    const gs = config.geci_size
    /** 歌词墨迹宽（保守：CJK 取满字身、其余 0.55em；只用于"会不会压到"的判据） */
    const textW = (t: string): number => {
      let w = 0
      for (const ch of t) w += (ch.codePointAt(0) ?? 0) > 127 ? gs : gs * 0.55
      return w
    }
    const overlap = (
      a: { x0: number; x1: number; y0: number; y1: number },
      b: { x0: number; x1: number; y0: number; y1: number },
    ): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1
    for (const page of pages) {
      const lyrics = page.lyrics.map((l) => ({
        x0: l.x,
        x1: l.x + textW(`${l.char.text}${l.char.trailing ?? ''}`),
        y0: l.y - gs * 0.9,
        y1: l.y + gs * 0.2,
      }))
      for (const bn of page.barNumbers) {
        // 两个候选都产出才需要二选一（没有线下方记号时两个都没有）
        if (bn.yDrop === undefined || bn.xShift === undefined) continue
        const bw = barNumberBoxW(bn.n, ns)
        const top = bn.yBarBottom + BAR_NUMBER_BOTTOM_GAP
        const down = {
          x0: bn.x - bw / 2,
          x1: bn.x + bw / 2,
          y0: top + bn.yDrop,
          y1: top + bn.yDrop + bh,
        }
        if (lyrics.some((l) => overlap(down, l))) delete bn.yDrop
        else delete bn.xShift
      }
    }
  }

  const configKey = JSON.stringify(config)
  // adj1361 批 7：排版结束清除实测度量，避免残留到下一次不传 fontMeta 的调用（Node/语料/旧调用）。
  setInkMetrics(undefined)
  // adj651c：延续类连音线（跳房子孤立 `)`）随排版结果交给播放端——演奏上要并成一个长音
  // adj973：这份清单由解析期的 `pairSlurs()` 一并产出（`result.continuationTies`），布局只是转交
  return {
    pages,
    config,
    configKey,
    continuationTies: result.continuationTies ?? [],
    // adj1323：每组全局起始小节号（播放 / 标记段 / flattenScoreNotes 的唯一口径）
    groupStartBar: result.groups.map((_, gi) => startBarOfGroup.get(gi) ?? 1),
  }
}

/**
 * adj689b（用户报「连音线错位问题」仍未完全解决）：把**同一视觉行的连音线**统一落到
 * "行顶 + 整行下移量"算出的那一条基准线上。
 *
 * ## 现象与根因
 * 同一行里可能有**多段 `{dsb}`**，各段下移量由"该段内容有多密"决定，实测
 * **15.77 / 16.74 / 15.77** 三种。连音线在段层叠加时只按"本段是否覆盖它"搬各自的量，
 * 于是同属一行的线停在不同的高度上——用户原谱第 3 行里
 * `(1'// 7// 6//)`（落在下移 16.74 的段里）y=352.1，
 * `(3// 2// 1//) (1// 1/)` 与 `(6// 6/)`（落在下移 15.77 的段里）y=353.0，差 0.9px。
 *
 * ## 口径（一行一个下移量）
 * `下移量 = 整行最低声部 − 行顶`（与该行被 `{dsb}` 下移的量同源），
 * 行内**所有**连音线（不管落哪一段、甚至落包络外）都落到
 * `行顶 + 下移量` 算出的那一条基准线上 ⇒ 一行之内绝对齐平。
 *
 * 只在"该行最低声部确实低于行顶"（即真的被 `{dsb}` 下移过）时才动；
 * 没有 `{dsb}` 的行位移为 0，一字不动。
 */
function alignRowSlurBaselines(pages: ScorePage[]): void {
  /**
   * adj723o（用户口径，**取代 `adj689`/`adj689b`/`adj723l` 的全部"同行齐平"**）：
   * 「第一个连音线偏高了，是因为要就后面带高八度占的连音线高度吗？
   *  **之前就有要求都就自己范围内的修饰符来定连音线高度，不要求整行的连音线水平对齐**」。
   *
   * ⇒ **每条线只按自己区间内的修饰符定高**，不再有任何"行内统一"。
   *
   * 被删掉的两段及其副作用（均为用户否掉的口径）：
   * · `p.rowSlides` 那段：把被 `{dsb}` 下移过的行统一到 `min(y)`；
   * · `adj723l` 那段：把**所有**行的基础高度统一到行内最低者。
   */
  for (const p of pages) {
    for (const sl of p.slurs) {
      if (sl.layerBase !== undefined) continue
      // `voltaFloor`（跳房子下限）仍钳制（`adj134`：线不得高于跳房子线）
      if (sl.voltaFloor !== undefined) sl.y = r1(Math.max(sl.y, sl.voltaFloor))
    }
  }
}

/**
 * adj689（用户口径）：**同组词部与曲部的间距，以上面曲部最低的那个声部的位置为曲部的基线**。
 *
 * ## 是什么问题
 * `{dsb}` 会把包络内的主旋律下移 `dy/2` —— 它就是"最低的那个声部"。而歌词行原本挂在
 * **行顶那个音符**之下（`lyricRowY` ≈ 行顶 + `1.7×字号` + quci）；行顶那个音符**不一定在包络里**，
 * 于是歌词停在"未下移"的位置，被已下移的声部（数字底 / 双层减时线底 / 连音线）压住。
 *
 * ## 做法（只一条规则，不动行高、不动小节线、不动段层）
 *  · 逐行（视觉行）求出该行的**最低声部位置** `low`：行内所有音符的最大 `y`
 *    （段层音符按 `parentY` 归到它所属的行；被下移的下层声部因此被算进来）；
 *  · 该行的歌词目标基线 = `low + 1.7×字号 + quci`（与 `lyricRowY` **同一套常数**）；
 *  · 把该行的**每一条歌词行**整体挪 `目标基线 − 实际基线`——行内所有字同量 ⇒ 仍同一水平线（adj684），
 *    行间相对间距不变（多条 `C:` 行时不会挤在一起）。
 *
 * 没有 `{dsb}` 的行 `low` 就是行顶本身 ⇒ 目标位置 = 原位置，**位移恒为 0**（老谱面一字不动）。
 */
function alignLyricsToLowestVoice(pages: ScorePage[], config: PageConfig): void {
  const ns = config.note_size
  for (const p of pages) {
    /**
     * 每行的**行顶** = 该行**未带 `parentY` 的主旋律音符**的 `y`
     * （带 `parentY` = 已被 `{dsb}` 下移的下层声部，它是"最低声部"、不是行顶）。
     */
    const rowTops = [...new Set(p.notes.filter((n) => !n.segment && n.parentY === undefined).map((n) => n.y))].sort(
      (a, b) => a - b,
    )
    if (rowTops.length === 0) continue
    /** 每行的最低声部位置（初值 = 行顶）；以及该行有没有 `{dsb}` */
    const lowOfRow = new Map<number, number>()
    const dsbOfRow = new Map<number, boolean>()
    for (const rowTop of rowTops) {
      lowOfRow.set(rowTop, rowTop)
      dsbOfRow.set(rowTop, false)
    }
    for (const n of p.notes) {
      // 只有"带 parentY"的音符（下层声部 / 段层）才参与"最低声部"计算
      if (n.parentY === undefined) continue
      const rowTop = rowTops.find((v) => Math.abs(v - n.parentY!) < 0.5)
      if (rowTop === undefined) continue
      lowOfRow.set(rowTop, Math.max(lowOfRow.get(rowTop) as number, n.y))
      // 只有 `{dsb}`（临时多声部）才有"上下两声部"；`{bz}` / `{tp}` 不改变最低声部
      if (n.segment?.type === 'dsb') dsbOfRow.set(rowTop, true)
    }
    /**
     * **本谱的曲词间距**：由"第一行的行顶 → 该行第一条歌词"的**实测**距离反推
     * （`lyricRowY` = 行顶 + `noteSize×1.7` + `quci`；`quci` 是谱面级设置，
     * 这里不重复它的取值逻辑、直接量出来 ⇒ 任何 set 值都自适应）。
     */
    const firstLyricY = p.lyrics.length > 0 ? Math.min(...p.lyrics.map((l) => l.y)) : Number.NaN
    const firstRowTop = rowTops[0]
    const baseGap = Number.isFinite(firstLyricY) ? firstLyricY - firstRowTop : ns * 2.15
    /** 末行行顶——歌词归属判据用（歌词必在所属行**最低声部之下**、下一行行顶之上） */
    /** 逐条歌词行：先归行，再按"最低声部为基线"定目标 */
    const lines = new Map<number, PlacedLyric[]>()
    for (const l of p.lyrics) {
      const key = Math.round(l.y * 10) / 10
      const arr = lines.get(key)
      if (arr) arr.push(l)
      else lines.set(key, [l])
    }
    for (const arr of lines.values()) {
      const y0 = arr[0].y
      /**
       * 归行：歌词必在所属行**全部声部之下** ⇒ 取"最后一个行顶不高于它的行"。
       * （不能用节层/段层的 y 当行顶候选：那些已被下移，会把归属判错。）
       */
      let rowTop = rowTops[0]
      for (const rt of rowTops) {
        if (y0 >= rt - 1e-6) rowTop = rt
      }
      // 本行没有临时多声部（`{dsb}`） ⇒ 最低声部就是行顶，目标位置 = 原位置（零位移）
      if (!dsbOfRow.get(rowTop)) continue
      /**
       * 用户口径：「临时多声部的曲部与词部间距，应用与（普通）声部曲部与词部**相同的间距**大小」
       * ⇒ 目标基线 = **最低声部**的位置 + **本谱实测的那个间距**。
       */
      const target = r1((lowOfRow.get(rowTop) as number) + baseGap)
      const dy = r1(target - y0)
      if (dy === 0) continue
      for (const l of arr) {
        l.y = r1(l.y + dy)
        // 歌词注释与本字同基线（adj677/adj678）——一起搬
        if (l.noteY !== undefined) l.noteY = r1(l.noteY + dy)
      }
    }
  }
}

/**
 * adj427：把临时段（`{bz … }` / `{dsb … }`）作为**叠加层**追加到已排版页面。
 *
 * 规则（用户规范 + 图 1/图 2 反推验证）：
 *  - 段对该曲行的主旋律时间轴贡献 **0 拍**，因此段内内容不改变主旋律任何几何；
 *  - **包络** = `[段所在拍位, 段所在拍位 + 段自身总拍数)`，由 `computeSegments` 给出；
 *  - 段内容与段内小节线**按拍位映射**到包络范围内：`拍位 b → x = beatToX(包络起点 + b)`，
 *    其中 `beatToX` 在**主旋律已放置音符的 x/宽**上做线性插值——这样同时满足
 *    「按比例映射到该宽度内」与「上下两层同一拍位垂直对齐」；
 *  - 段内容画在主旋律**上方**（用户规范：「将伴奏写在主旋律的上方」），
 *    `y = 行音符 y − note_size × 1.7`。
 *
 * 已知局限（后续可完善）：段内容层是**叠加**而非重新回流行间距——若上方行距很紧，
 * 段层可能与上一行靠近；跨行断行的段只在首行内映射（`x` 钳制在行右边界）。
 */
/**
 * 歌词 → 槽位映射（每行词独立）：标点不占槽位；`@`（`skip`）**消耗一个槽位**。
 *
 * adj658：提到**模块级**——`placeSegmentOverlays`（替谱层的歌词落位）也要用同一张表，
 * 否则两处各写一份"槽位怎么数"，早晚漂。
 */
function buildLyricMaps(lyrics: LyricLine[]): Map<number, LyricChar>[] {
  return lyrics.map((line) => {
    const map = new Map<number, LyricChar>()
    let slot = 0
    let lastSlot = -1 // 最近放置的字（标点挂其后，adj40）
    for (const ch of line.chars) {
      if (ch.punctuation) {
        // 标点不占音符位，紧跟前面的字（跨 @ 占位也跟前面的字）
        if (lastSlot >= 0) {
          const cur = map.get(lastSlot)
          map.set(lastSlot, cur ? { ...cur, trailing: (cur.trailing ?? '') + ch.text } : { ...ch, skip: false, trailing: ch.text })
        }
        continue
      }
      if (ch.skip) {
        slot++
        continue
      }
      map.set(slot, { ...ch }) // 保留解析期挂载的 trailing（adj35：标点紧跟本字渲染）
      lastSlot = slot
      slot++
    }
    return map
  })
}

/**
 * adj675（**用户 2026-10-15 实报**：「2 已经回到主旋律了，已不在替谱范围了，此处的词对齐音符就对错了位置」）：
 * **把替谱段（`{tp … }`）的音接进"这一遍的发声音序列"**。
 *
 * ## 为什么要有这一步
 *
 * 替谱段替换掉的**只是它覆盖的那几个主旋律音**（由它的拍跨度决定），而它自己的音数可以不同
 * ——用户谱面：替谱 `(3/ 2//) (2// 2/) 1/` 有 **5** 个音，只覆盖 **4** 个主旋律音（拍位 8→10）。
 * 旧口径是"按槽位把字挪到替谱音上、替谱有几个音就占几个槽" ⇒ **多吃一个槽位**：
 * 本该落在主旋律那个音上的字被抢到替谱最后一个音上，而那个主旋律音**空着没有字**
 * （实测：红 `2`（槽位 17 / 拍位 10）无字，`曾` 被抢到替谱第 5 音，`经` 顺延到下一个音）。
 *
 * ## 新口径（与全局歌词口径同源）
 *
 * 歌词的全局口径是「**第 k 个字 = 第 k 个发声音**」（`@` 跳空照占一槽 = 跳过一个**发声音**）。
 * 那么替谱段的音就该**接进这个序列**、替换掉它覆盖的那几个主旋律音；字仍按槽位对到第 k 个发声音。
 * 上面那例：发声音序列 = …、替谱 5 个音、主旋律从槽位 17 起的音… ⇒ `曾`（槽位 17）落在替谱第 5 音、
 * `经`（槽位 18）落回**主旋律槽位 17 那个红 `2`** ✓、其余字依次左移一位 ✓。
 *
 * @param slots 主旋律"槽位 → 音"（调用方的 `placed`，与 `spans` 一一对应）
 * @param tps 该歌词行的替谱段（按锚点槽位升序）：`at` = 锚点槽位、`covered` = 它覆盖的主旋律音数、`notes` = 段内音
 */
function spliceTpNotes(
  slots: (PlacedToken | undefined)[],
  tps: { at: number; covered: number; notes: PlacedToken[] }[],
): PlacedToken[] {
  const out: PlacedToken[] = []
  let k = 0
  for (const tp of tps) {
    const at = Math.min(Math.max(tp.at, 0), slots.length)
    const covered = Math.max(tp.covered, 0)
    for (; k < at; k += 1) {
      const n = slots[k]
      if (n) out.push(n)
    }
    // 它不是空的：替谱自己的音就是这一段要唱的音（有几个唱几个）
    for (const n of tp.notes) out.push(n)
    /**
     * ⚠ **替谱音比它替换掉的主旋律音少**时（`adj658` 的真实谱面就有这种：`{tp 4 音}` 覆盖 5 个主旋律音），
     * 多出来的那几个主旋律音**仍然是这一段的"字位"**（旧口径的原话是"多出来的字保持原位"）。
     * 少了这一步，整行的可用字位会凭空少几个 ⇒ 末尾的字没地方放（`adj658` 的 `可做` 就是这么丢的）。
     */
    for (let m = at + tp.notes.length; m < at + covered; m += 1) {
      const n = slots[m]
      if (n) out.push(n)
    }
    k = at + covered
  }
  for (; k < slots.length; k += 1) {
    const n = slots[k]
    if (n) out.push(n)
  }
  return out
}

function placeSegmentOverlays(
  pages: ScorePage[],
  result: ParseResult,
  config: PageConfig,
  keySemitone: number,
  keysAtByGroup?: Map<number, number[]>,
): void {
  /**
   * adj689：**视觉行号索引**（`页|y` → 行号）——与 `layoutScore` 给连音线编号的 `rows` 分组
   * **同一口径**（页内按 y 去重升序），供 `shiftEnvelopeDown` 精确筛选"本行的连音线"
   * （group+voice 不足以区分同组同声部的多行）。
   */
  const rowIdxOfPageY = new Map<string, number>()
  for (const p of pages) {
    const ys = [...new Set(p.notes.map((n) => n.y))].sort((a, b) => a - b)
    ys.forEach((y, i) => rowIdxOfPageY.set(`${p.index}|${Math.round(y * 10)}`, i))
  }
  for (let gi = 0; gi < result.groups.length; gi++) {
    const group = result.groups[gi]
    const tokens = group.music.tokens
    const segs = computeSegments(tokens)
    if (segs.length === 0) continue
    const spans = mainSpans(tokens)
    if (spans.length === 0) continue
    // adj627/adj1323：本组“每小节生效调号”——段层音符（`{bz ...}`）也要按当下调号定音高；
    // 优先用 layoutScore 按单元预计算的共享调号（跨行/多声部同一口径）
    const segKeys = keysAtByGroup?.get(gi) ?? effectiveKeysOf(splitBars(tokens), keySemitone)

    // 该曲行的全部已放置音符（按 页 → y → x 排序）——与 spans 顺序**一一对应**
    // （段不产生主旋律音符，故两侧次序天然一致）
    const placed: { note: PlacedToken; page: number }[] = []
    for (let pi = 0; pi < pages.length; pi++) {
      for (const n of pages[pi].notes) {
        if (n.segment) continue // 跳过已放置的段层音符（幂等保护）
        if (n.id.group === gi && n.id.voice === group.music.voice) placed.push({ note: n, page: pi })
      }
    }
    const cnt = Math.min(placed.length, spans.length)
    if (cnt === 0) continue
    placed.sort((a, b) => a.page - b.page || a.note.y - b.note.y || a.note.x - b.note.x)

    /** 音符占位右端（`rightX` = 本体宽 + 两侧分配留空；缺省回退本体右缘） */
    const noteRightOf = (n: PlacedToken): number => n.rightX ?? n.x + n.width
    /**
     * 拍位 → x：**在音符「自身」范围内插值**（adj433 修正）。
     *
     * 两条互相约束的规则：
     *  ① **同拍位垂直对齐**：拍位正好落在某音符**起点**时必须精确返回该音符的 `x`
     *     （否则上下两层对不齐——adj427 实测偏差 13px ≈ 一个 note_size）。
     *  ② **音符内部**的拍位只能在该音符**自己的横向范围**内插值，**不得跨到下一个音符**：
     *     相邻音符之间夹着**小节线占宽 + 槽间留白**，跨音符插值会把这些"视觉空隙"
     *     也算成时值宽（实测把 2 拍的 `6,-` 映射到宽 58.5px 的区间，而它本身只占 27.9px）；
     *     段层拿着虚大的映射总宽去做比例适配（adj430 的 `segScale`）就会被**整体压缩**
     *     ⇒ 段内音与主旋律**拍位错位**（用户报「bz/dsb 上下层拍子没对齐，之前还好好的」）。
     *
     * 做法：先按 `spans[k]` 定位拍位归属的音符；若拍位在音符内部，**优先用该音符的拍段
     * `segments`**（layout 已按拍给出每段的 x/perBeat，含增时线/附点分段）——这是最精确的
     * 「同拍位」几何；没有拍段信息时退化为在 `[note.x, 该音符占位右端]` 内线性插值。
     */
    const beatToX = (beat: number): number => {
      if (beat <= spans[0].startBeat) return placed[0].note.x
      // 定位所属音符：**半开区间** `[startBeat, startBeat+beats)`——拍位正好落在两个音符的
      // 交界处时归**后一个**音符（否则会把上一音的右缘当成本拍位，段层整体左移一个音符宽）。
      let k = -1
      for (let j = 0; j < cnt; j++) {
        const s = spans[j]
        if (beat >= s.startBeat - 1e-9 && beat < s.startBeat + s.beats - 1e-9) {
          k = j
          break
        }
      }
      if (k < 0) {
        // 落在末音右端或之后：按末音自身时值线性延伸到其占位右端
        const lastNote = placed[cnt - 1].note
        const b0 = spans[cnt - 1].startBeat
        const b1 = b0 + spans[cnt - 1].beats
        const t = b1 > b0 ? (beat - b0) / (b1 - b0) : 1
        return lastNote.x + Math.min(1, Math.max(0, t)) * (noteRightOf(lastNote) - lastNote.x)
      }
      const s = spans[k]
      const n = placed[k].note
      // ① 恰好落在音符起点（含浮点容差）→ 精确对齐该音符**数字位置** `n.x`
      if (beat <= s.startBeat + 1e-9) return n.x
      /**
       * adj905v（**【用户裁定 ①】**：`docs/ALIGNMENT-PRINCIPLES.md` §五之四）：
       * 「**① 逐拍对齐主旋律的格，拍宽按最大本体宽度为基准**」。
       *
       * 实现式：`beatToX(拍) = 主旋律该拍的格 segments[j].x + off`，
       * 其中 `off = n.x − segments[0].x` = 「**数字在格内的偏移**」。
       *
       * 为什么这个写法能同时满足两类不变量：
       *  · **第 0 拍** ⇒ `segments[0].x + off = n.x` ⇒ 仍等于**数字位**，
       *    `adj435`/`AL1`/`O4` 守的"上下层数字逐个相等、不许 11px 跳变"**自动满足**；
       *  · **其余各拍** ⇒ **步进自动等于主旋律的格**（不再被"本音块宽 ÷ 本音时值"摊平）
       *    ⇒ 逐拍不再累积漂移。
       *
       * 修前实测（`DUR_CFG`，例 1 `{bz 1, 3, 5, 3,} 3 - - -`）：主旋律拍列步进 `29`、
       * 段层拍列步进 `25`（25 = 本音块宽 99.8 ÷ 4，不含拍间隙 `NOTE_GAP`）⇒ 越往后越偏；
       * 改后段层拍列 `62.5, 91.5, 120.4, 149.4`（步进 `29 / 28.9 / 29`）== 主旋律 ✓。
       *
       * 格的**右缘**按原则 §三 取「**下一个格的左缘**」；**末格**取本音符自己的收尾 `zoneEnd`
       * （与下面那条旧口径同一个点：含增时线/附点/尾倚音，**不含**小节线预留区）——
       * 这样"段层末小节右端 / 占宽"等既有不变量不被牵动。
       *
       * ⚠ 这是**替换**原"在 `[n.x, zoneEnd]` 内按本音时值线性插值"的口径：那条口径把段层锁死在
       * 本音**块宽**里（块宽不含 `NOTE_GAP`），在「段层时值 ≠ 主旋律时值」时**数学上不可能**
       * 与"逐拍对齐格"同时成立。只有 `segments` 缺失（理论上不应发生）时才回落到它。
       */
      /**
       * 本音符的**收尾 x**（`zoneEnd`）—— 格映射与兜底插值共用。
       *
       * adj444：**右端 = min(下一个音符的 x, 下一个小节线的 x)**。只用 `nextNote.x` 会**跨过小节线**：
       * 小节线另一侧的音符可能远在 ~35px 之外，使本音符内部的拍位被整体拉宽
       * （实测 `6, -` 的 `beatToX(+1)` = 261.4 而非 244.9），段层内容随之溢出内容区右缘
       * ⇒ **末音被钳成 0 宽而丢弃**（用户报 `{bz 8 &zkh @手风琴@ 2'/ 3'/ }` 只显示到 `2'/`）。
       */
      const nextBarXOf = (x0: number): number => {
        let best = Number.POSITIVE_INFINITY
        for (const a of mainBarAnchors) if (a.x > x0 + 1e-3 && a.x < best) best = a.x
        return best
      }
      const nextNote = k + 1 < cnt ? placed[k + 1].note : null
      const ownSpanEnd = n.x + n.width
      /**
       * adj905i（用户口径「**每个拍子上下是要对齐的**」）：**不能把小节线预留区算成时值**。
       *
       * 实测（首页「铃儿响叮当」，`{bz 1, 3, 5, 3, | …}` 对 `3 3 3 - | …`）：
       *   · 音符 `3` 占 **2 拍**，`x = 119.9`、`width = 49.5`（= 2 × 24.8）⇒ 真实跨度终点 **169.4**；
       *   · 而旧式 `zoneEnd = min(下个音 186.5, 小节线 175.7) = 175.7` —— **多算了 6.3px**
       *     （那是小节线自己的预留区，不是这个音的时值宽）。
       */
      // adj1361：`nextNote` 只有在**同一视觉行内、在本音右侧**时才是"下一音"；
      // 行末音在 `placed`（页→y→x 排序）里的下一条是**下一行行首**（x 远小于本音），
      // 若仍取 `min(…, nextNote.x, …)` 会把收尾压到 0 宽、末音内部拍位全部塌到数字位
      // （久别 duration 的 bz 实测：`beatToXEndOf(8)`=511.9 而非 548.7，段右界=左界）。
      const zoneEnd = nextNote && nextNote.x > n.x + 1e-6
        ? Math.min(ownSpanEnd, nextNote.x, nextBarXOf(n.x))
        : Math.min(ownSpanEnd, noteRightOf(n))
      const cells = n.segments ?? []
      if (cells.length > 0) {
        const off = n.x - cells[0].x
        let acc = s.startBeat
        for (let ci = 0; ci < cells.length; ci++) {
          const c = cells[ci]
          const cellEndBeat = acc + c.beats
          if (beat < cellEndBeat - 1e-9 || ci === cells.length - 1) {
            // 格右缘 = 下一格左缘（§三）；末格 = 本音收尾。`zoneEnd` 是"数字位"坐标，换算回格坐标
            const rawRight = ci + 1 < cells.length ? cells[ci + 1].x : zoneEnd - off
            const right = Math.max(c.x, rawRight) // 退化数据也不许反序
            const tc = c.beats > 1e-9 ? Math.min(1, Math.max(0, (beat - acc) / c.beats)) : 0
            return c.x + tc * (right - c.x) + off
          }
          acc = cellEndBeat
        }
      }
      // ② 兜底（`segments` 缺失，理论上不应发生）：从**该音符数字位置 `n.x`** 线性过渡到 `zoneEnd`。
      //
      // adj435：两处必须一起改，否则子拍宽忽宽忽窄：
      //  ⓐ **基准用 `n.x` 而非 `n.segments[].x`**——`segments[].x` 是**拍槽左缘**，
      //     而 `n.x` 是**数字位置**（数字在槽内居中，二者相差 ≈ (槽宽−数字宽)/2 ≈ 11px）；
      //     混用会在"音符起点"处产生 11px 跳变（实测段层第 1 子拍被压成 5.9px、
      //     第 3 个被拉成 16.1px，用户报「音符挤在一起」）。
      //  ⓑ **端点取 `min(占位右端, 下一个音符的 x)`**——包络边界处半开区间取的是
      //     "下一个音符的数字位置"，若内部端点用 `rightX`（可能比它更靠右 3px），
      //     最后一个子拍就会被算短（实测 5.2px，本应 7.7px）。两端同口径后，
      //     各子拍宽 = `(zoneEnd − n.x) × (子拍时值 / 音符时值)`，均匀且无跳变。
      // adj441：该拍的**视觉跨度 = 本音数字位置 → 下一个音的数字位置**（"数字到数字"）。
      // 不能取 `min(占位右端, next.x)`：`rightX`（含分配留白）常常**小于**下一个音的 x
      // （实测小 6.9px），此时内部插值止于 `rightX` 而边界取 `next.x` ⇒ **最后一个子拍被算宽**
      // （实测 `1/ 2// 3//` = 11.10 / 5.50 / **12.50**，合计 29.10 但该拍跨度 22.2+6.9）——
      // 用户要求「多声部同一拍的总占宽要一致」，故两端统一口径。
      const t = s.beats > 1e-9 ? (beat - s.startBeat) / s.beats : 0
      return n.x + Math.min(1, Math.max(0, t)) * (zoneEnd - n.x)
    }
    /**
     * adj656（用户报「替谱段的音符过密导致重叠」）：**替谱层用"锚点 + 拍格内均匀"映射**。
     *
     * 两条要求同时成立：
     *  ① adj629k（用户要求）**同拍同位**——某拍起点正好有主旋律音时，替谱音就用**那个音的数字位置**
     *     （若整拍都均匀铺，替谱会与主旋律在 0.5/0.75 这种拍位上错开，用户报过「上下拍子没对齐」）；
     *  ② 本拍之外的**细分**（该拍主旋律没有音）在**本拍格内均匀分布**——不能像 `beatToX` 那样
     *     从主旋律某个音线性过渡到下一个音（那会让替谱音**继承主旋律各音的宽窄**：主旋律那里音窄，
     *     替谱同一拍里的 16 分就被挤到一起，实测只有 6.5px、看着重叠）。
     */
    const mainXAtBeat = (beat: number): number | null => {
      for (let j = 0; j < cnt; j++) if (Math.abs(spans[j].startBeat - beat) < 1e-6) return placed[j].note.x
      return null
    }
    const beatToXTp = (beat: number): number => {
      const direct = mainXAtBeat(beat)
      if (direct !== null) return direct
      /**
       * adj659b（用户报「替谱里 `7,// 1//` 过密、歌词重叠」）：**在"覆盖该拍位那个主旋律音的槽"
       * 内按相位插值**，槽右端取"下一个音的 x"（末音取 `x + width`）。
       *
       * 两个坑都在这条上：
       *  ① 旧的 `beatToX(p+1)` 在行末会退化成"末音的**墨迹**右缘"（`noteRightOf`，数字墨迹宽、
       *     **不含音间距**）⇒ 主旋律 `7,/` 的槽宽 17px、墨迹只有 8.5px，替谱两个 16 分被压进 8.5px
       *     （实测 5.2px，与歌词重叠）；
       *  ② 一拍里可能有**多个**主旋律音（`3/ 7,/`）⇒ 必须按"覆盖该拍位的那个音"分段插值，
       *     不能整拍线性插值（会把后面的音算到前一个音的槽里，替谱音跑到左边去）。
       */
      // adj1361：替谱拍位必须落在主旋律自己的拍格上，不能把整颗长音均分。
      // 主旋律长音的 `segments` 已按拍（并由 `segAddAug` 针对段层密度补宽）分好；
      // 旧写法在整颗音内均匀插值，等于无视这些拍格：渡口 `3 - -` 的第 3 拍已补到 22.4px，
      // 替谱第 2 拍却仍按 3 等分落在 83.5（实际拍格起点 74.7），两个 16 分只剩 16.7px。
      // 改用 `beatToX`：整拍边界走 `segments[].x`，拍内细分在该拍格内线性；没有 segments 时
      // 仍退回“本音范围内线性插值”。锚点仍由上面的 `mainXAtBeat` 直接返回，保证同拍同位。
      return beatToX(beat)
    }
    /**
     * adj433：**包络终点**用的 x —— `beat` 正好落在音符边界时取**前一个音符的右缘**
     * （"包络覆盖到的最后一个音的结束"语义），而不是像 `beatToX` 那样取下一个音符的起点。
     *
     * 为什么必须分开：段层包络右界 = 段覆盖的主旋律最后一音的**结束**；若用 `beatToX(envEnd)`
     * 会拿到**下一小节音符**的 x（跨过小节线），使段层映射总宽虚大 ⇒ 被 `segScale` 压缩
     * ⇒ 段内拍位全部错位（用户报「上下层拍子没对齐」）。
     */
    const beatToXEndOf = (beat: number): number => {
      const eps = 1e-6
      if (beat - eps <= spans[0].startBeat) return placed[0].note.x
      return beatToX(beat - eps)
    }
    /**
     * adj670：**原始行 y 快照**。`shiftEnvelopeDown` 会把包络内的主旋律下移，后续段再问
     * "这个音符在哪一行"时必须用**未被动过**的 y，否则会把"已下移的下层声部"当成另一行。
     */
    const origY = placed.map((p) => p.note.y)
    /**
     * 拍位所在**行**（同页同 y 的一组音符）——取行音符 y 与行右边界。
     *
     * adj670：区间改**半开**（`beat < start + beats`，与 `beatToX` 同一口径）——
     * 旧写法用**闭区间**，段起点正好落在两音符交界处（`{dsb}` 紧跟小节线时必然如此）会取到
     * **前一个**音符；而那个音符已被前一个段下移过 ⇒ 本段拿到的行 y 是"下移后的值"，
     * `|note.y − row.y| ≤ 0.5` 对谁都不成立 ⇒ **整段静默失效**（两层完全重合，E-2026-352）。
     * 同时 y 取**原始快照** `origY`，不再读可能已被改过的 `note.y`。
     */
    const rowOf = (beat: number): { y: number; right: number; page: number; row: number } => {
      let idx = cnt - 1
      for (let k = 0; k < cnt; k++) {
        if (beat < spans[k].startBeat + spans[k].beats - 1e-9) {
          idx = k
          break
        }
      }
      const p = placed[idx]
      let right = p.note.x + p.note.width
      for (let m = 0; m < cnt; m++) {
        const q = placed[m]
        if (q.page === p.page && Math.abs(origY[m] - origY[idx]) < 0.5) right = Math.max(right, q.note.x + q.note.width)
      }
      // adj689：视觉行序号（与连音线带的 `row` 同一套编号）——段层下移时据此精确筛选
      const row = rowIdxOfPageY.get(`${p.page}|${Math.round(origY[idx] * 10)}`) ?? -1
      return { y: origY[idx], right, page: p.page, row }
    }

    /**
     * 主旋律**小节线**锚点：拍位 → 小节线 x。
     *
     * 为什么必须单独一套：`beatToX` 只锚定**音符**，把「小节线所在拍位」映射成了
     * 「小节线**之后**那个音符」的 x；而小节线自身有占宽（线宽 + 两侧间距 ≈ 15.6px），
     * 于是段内小节线与包络右缘都会**右偏一个小节线占宽**：
     *   - 段内 `|` 对不上主旋律 `|`（实测 315.3 vs 299.6）；
     *   - 右括号/`&ykh` 越出主旋律小节线（477.7 vs 462.1）。
     * 小节线拍位由**几何反推**：该小节线右侧第一个音符的起拍（同一曲行内）。
     */
  const mainBarAnchors: { beat: number; x: number; type: BarlineType; comment?: string }[] = []
    {
      const totalBeatsOfRow = spans[cnt - 1].startBeat + spans[cnt - 1].beats
      for (const p of pages) {
        for (const b of p.barlines) {
          if (b.segment || b.id.group !== gi || b.id.voice !== group.music.voice || b.voltaOnly) continue
          let beat = totalBeatsOfRow
          let anchored = false
          for (let k = 0; k < cnt; k++) {
            if (placed[k].page === p.index && placed[k].note.x > b.x + 1e-6) {
              beat = spans[k].startBeat
              anchored = true
              break
            }
          }
          // adj1361：**别页**的小节线不能回退到“本组行末拍位”——否则末音之后的
          // 下一页行首线会拿到同一个拍位，`beatToBarX(envEnd)` 取到跨页远处的 x，
          // `xEndBoundary` 被压到 71px，整段 bz 内容右界变 0、每音只剩 2px（久别 duration 实报）。
          if (!anchored && p.index !== placed[cnt - 1].page) continue
          mainBarAnchors.push({ beat, x: b.x, type: b.type, ...(b.comment !== undefined ? { comment: b.comment } : {}) })
        }
      }
      mainBarAnchors.sort((a, b) => a.beat - b.beat)
    }
    /** 拍位 → x：该拍位**有主旋律小节线**时用小节线自身 x（精确对齐）；否则回落音符锚点 */
    const beatToBarX = (beat: number, fallback: 'start' | 'end' = 'start'): number => {
      let best: number | null = null
      for (const a of mainBarAnchors) {
        if (Math.abs(a.beat - beat) > 1e-6) continue
        // adj694：同一拍位可能有**多根**小节线（"该线之后本行已无音符"时都回退成行末拍位）。
        // 取**最靠右**的一根——段层的包络右界在行内总是靠后，取最左会把内容区压成 0 宽
        // （实测 `xContent1` 被钳到等于 `xContent0`，段内每个音块只剩最小占宽 2px，
        // 末音 `1-` 的增时线因此挤在数字边上）。
        if (best === null || a.x > best) best = a.x
      }
      return best ?? (fallback === 'end' ? beatToXEndOf(beat) : beatToX(beat))
    }

    /**
     * adj707（用户口径：「计算占宽，应该也是按**墨迹宽度**来计算更准确」）：
     * 数字墨迹右缘用**逐数字的实测墨迹宽** `digitInkW(digit, ns)`，而不是"数字槽宽"估算
     * （`digitSlotW = 0.62em`）。实测差值可观：`1` 墨迹 0.35em vs 槽 0.62em（多算 0.27em ≈ 3.5px
     * @13px）、`4` 墨迹 0.60em（几乎等于槽）。用槽宽会把墨迹右缘**右推**，把可用空档算小。
     */
    const noteInkRight = (n: PlacedToken): number => {
      const sp2 = splitNoteDur(n.token)
      const hasTail = sp2.augCount > 0 || sp2.dotDur > 0
      if (hasTail) return n.rightX ?? n.x + n.width
      const tk = n.token as { kind: string; pitch?: number }
      const digit = tk.kind === 'note' ? String(tk.pitch ?? '') : tk.kind === 'rhythm' ? '9' : '0'
      return n.x + Math.min(n.width, digitInkW(digit, config.note_size))
    }

    // ---- adj667：段层大括号的**墨迹边界**辅助（用户口径「布局不得重叠，除非明确要重叠」）----
    /**
     * 一个已放置音符的**墨迹右缘**。
     *
     * 为什么不能直接用占位块右端 `rightX`：空间优先布局给每个音符分配到的块**尾部是留白**
     * （例 `3//` 块宽 11.6，数字墨迹只有 8.06）——段层大括号正是要靠进这段留白才不压到邻居；
     * 按块边界算会把"可用空档"算成 0，括号只能外扩压人（用户报图 1 右括号压后续音符）。
     * 有附点/增时线的音符尾部确实有墨迹，此时退回整块右端（保守）。
     */
    const inkRightOfNote = (n: PlacedToken): number => noteInkRight(n)
    /** 一个已放置音符的**墨迹左缘**（变音角标在数字左侧，按其锚点保守左推） */
    const inkLeftOfNote = (n: PlacedToken): number => n.x + Math.min(0, n.accidentalGeo?.penDx ?? 0)
    /** 与 `[from, to)` 有交集的**最后一个 / 第一个**主旋律音符下标（限定在某页；-1 = 无） */
    const coveredIdxRange = (from: number, to: number, pageIdx: number): { first: number; last: number } => {
      let first = -1
      let last = -1
      for (let k = 0; k < cnt; k++) {
        const sp2 = spans[k]
        if (placed[k].page !== pageIdx) continue
        if (sp2.startBeat >= from - 1e-9 && sp2.startBeat < to - 1e-9) {
          if (first < 0) first = k
          last = k
        }
      }
      return { first, last }
    }

    /**
     * adj629e：**本视觉行内**替谱层的纵向几何（与歌词放置处同一算法 `tpGeometry`）——
     * 只统计"锚点落在这一行"的替谱段，所以两处必然一致。
     */
    const rowTpGeom = (row: { y: number; page: number }, lyricCount: number): { extras: number[]; ys: Map<number, number> } => {
      const own = segs.filter((s2) => {
        if (s2.type !== 'tp') return false
        const r2 = rowOf(s2.startBeat)
        return r2.page === row.page && Math.abs(r2.y - row.y) <= 0.5
      })
      return tpGeometry(own, config, config.note_size, spacingFor(config, row.page), lyricCount, row.y - config.note_size * 1.1)
    }

    for (const seg of segs) {
      if (seg.beats <= 0) continue
      const envStart = seg.startBeat
      const envEnd = seg.startBeat + seg.beats
      const row = rowOf(envStart)
      const page = pages[row.page]
      if (!page) continue
      const ns = config.note_size
      /**
       * adj693（用户口径）：「临时多声部的**第一声部高度不再压缩，显示为正常高度**」。
       *
       * `{bz}`（临时伴奏）/ `{tp}`（替谱）仍是"另一层 / 另一遍"，继续压扁到 2/3
       * （`SEGMENT_LAYER_YSCALE`，adj629b 的既有口径，渲染端用 `<g scale(1,k)>` 以层基线为基准压）；
       * **`{dsb}` 的第一声部按正常高度渲染**——它是"两个声部上下叠"，压扁会让第一声部
       * 看着比下面的声部矮一头、也看不出声部分层（`docs/SYNTAX.md` §2.12「层高」已同步该口径）。
       *
       * 布局照常算"未压扁"的坐标：`k = 1` 时渲染端不加 `<g>` 包装（见 `segmentYScaleWrap`），
       * 所以这里只需把 `{dsb}` 的 `k` 置 1，其余几何一字不动。
       */
      const segYScale = seg.type === 'dsb' ? 1 : SEGMENT_LAYER_YSCALE
      // ---- 段层括号（`&zkh` / `&ykh`）：占宽 = 本体宽 + **非时值元素标准间距** ----
      // 段内写了就用用户写的；没写则**合成一对**。两种情况都走与全项目一致的
      // `renderBracket`（真实文本括号字形）——不用手绘弧线，保证与数字**同高、基线对齐**。
      const segBrackets = seg.tokens.filter((t): t is BracketTok => t.kind === 'bracket')
      const leadBrackets: BracketTok[] = []
      const tailBrackets: BracketTok[] = []
      {
        // adj430：lead/tail 划分基于**用户源码顺序**（bracket 在哪个 note 前后），而非 hidden rest 位置。
        // 原逻辑 `seenNote = true` 一旦遇到 rest 就视为"已发声"，但 `{bz 8 &zkh 2'/ 3'/}` 的 `8`
        // 是隐藏休止符（不画、不发声），用户意图是 `&zkh` 仍是 lead bracket（紧贴 2'/ 之前）。
        // 修复：用 `isDurational(t) && !(t.kind === 'rest' && t.hidden)` —— hidden rest 不算"已发声"。
        let seenPlayedNote = false
        const isPlayedNote = (t: MusicToken): boolean => {
          if (t.kind === 'note') return true
          if (t.kind === 'rhythm') return true
          if (t.kind === 'rest') return !(t as { hidden?: boolean }).hidden
          return false
        }
        for (const t of seg.tokens) {
          if (isPlayedNote(t)) seenPlayedNote = true
          else if (t.kind === 'bracket') (seenPlayedNote ? tailBrackets : leadBrackets).push(t)
        }
      }
      const wOf = (bs: BracketTok[]): number => bs.reduce((a, t) => a + markBodyW(t.code, ns), 0) // adj629b：段层括号按 2/3 字号
      // 括号与相邻音符之间要留出**非时值元素标准间距**（nonDurGap = 0.5×字号）：
      // 此前把括号本体宽直接贴在音符左缘，渲染出来是 `(1` 紧贴、无间距（用户报「间距要调整」）。
      const bgap = nonDurGap(ns) // adj629b：段层间距随 2/3 字号
      /**
       * adj629l（用户要求）：「`{bz … }` 是伴奏部分，**主曲部上的伴奏部分不要强加两侧括号**」。
       *
       * `{bz … }` 是"主旋律**上方**同时加一层伴奏"，它本身就是"哪些音属于伴奏层"的记号，
       * 再套一对圆括号是多余的；只有**用户自己写了** `&zkh`/`&ykh` 时才按他写的位置画。
       * （`{tp … }` 仍自动画一对——替谱层画在歌词区、离主旋律远，需要括号圈出"这一遍弹这些"；
       * `{dsb … }` 保留原有"大括号 + 圆括号"的上下层块画法。）
       * 附带收益：不再为这对括号预留 `barInset + 间距 + 括号宽` 的尾部空间，
       * 段内容可以用满到小节线，**末音不会被挤没**（用户报「伴奏最后面的 `5/` 没有显示出来」）。
       */
      const isBz = seg.type === 'bz'
      /**
       * adj709（用户口径）：「`{dsb}` **并不需要添加额外的圆括号**」。
       *
       * `{dsb}` 已经有那对**大括号**把上下两个声部圈起来了，再套一对圆括号是多余的，
       * 而且它还要占掉 `leadW + bgap`（≈11.5px）——这段让位会顶在左大括号内侧，
       * 使"大括号 → 首音"看起来留白偏大（用户截图对比：有大括号内圆括号的两处明显偏大，
       * 只有 `"p:2/4"` 那处没有圆括号、留白正常）。
       *
       * 所以 `{dsb}` **不再自动合成**圆括号（与 `bz` 同口径）；
       * 用户**显式写的** `&zkh` / `&ykh` 仍然照画。
       */
      const leadW = segBrackets.length > 0 ? wOf(leadBrackets) : isBz || seg.type === 'dsb' ? 0 : markBodyW('zkh', ns)
      const tailW = segBrackets.length > 0 ? wOf(tailBrackets) : isBz || seg.type === 'dsb' ? 0 : markBodyW('ykh', ns)
      // adj431：定位第一个 / 最后一个**真正发声**的段内 token（跳过 hidden rest）——
      // 段头/段尾括号应当排在它们**之前 / 之后**，而不是排在 xContent0 之前（xContent0 是
      // 包络起点拍位的 x，可能落在 hidden rest 上）。例：`{bz 8 &zkh 2'/ 3'/}` 的 `&zkh`
      // 应该紧贴 `2'/`（= 第一个发声音），而不是紧贴 `8`（= xContent0）。
      // 这里只算**绝对拍位**（firstPlayedBeatAbs / lastPlayedEndBeatAbs），实际 x 在
      // 段内音按比例缩放之后用 segScale 一起折算（避免段内压缩后括号仍贴拍位映射位置）。
      const isPlayedToken = (tk: MusicToken): boolean => {
        if (tk.kind === 'note' || tk.kind === 'rhythm') return true
        if (tk.kind === 'rest') return !(tk as { hidden?: boolean }).hidden
        return false
      }
      let firstPlayedBeatAbs = -1
      let lastPlayedEndBeatAbs = -1
      {
        let bAcc = 0
        for (const tk of seg.tokens) {
          if (tk.kind === 'barline' || tk.kind === 'bracket') continue
          if (!isDurational(tk)) continue
          const tkDur = tokenDuration(tk)
          if (firstPlayedBeatAbs < 0 && isPlayedToken(tk)) firstPlayedBeatAbs = envStart + bAcc
          if (isPlayedToken(tk)) lastPlayedEndBeatAbs = envStart + bAcc + tkDur
          bAcc += tkDur
        }
      }

      // 内容左缘 = 包络起点处主旋律音符的 x（段首音与主旋律同拍位精确对齐，**固定不动**）
      const xContent0 = beatToX(envStart)
      // 包络右界 = 包络终点处的**主旋律小节线 x**（不再用其后音符的 x，否则越线）
      // adj1361：行末拍位的兜底必须取**覆盖到该拍位那一音的收尾**（`beatToXEndOf`），
      // 不能用 `beatToX(envEnd)`——拍位正好落在音符右端时它会落到 k<0 分支、拿**全组末音**
      // 的 x 当映射（久别 duration：envEnd=8 映到组末音 71.4，xEndBoundary 被压小、
      // 整段 bz 右界=左界、每音只剩 2px）。
      const xEndBoundary = Math.min(beatToBarX(envEnd, 'end'), row.right)
      // 包络两端的主旋律小节线锚点（若有）——大括号/圆括号一律排在小节线**内侧**
      const barAtStart = mainBarAnchors.find((a) => Math.abs(a.beat - envStart) < 1e-6)
      const barAtEnd = mainBarAnchors.find((a) => Math.abs(a.beat - envEnd) < 1e-6)
      const isDsb = seg.type === 'dsb'
      // adj629：替谱段（层画在所属歌词行上方；只在第 `pass` 遍替代主旋律）
      const isTp = seg.type === 'tp'
      // adj629k（用户要求）：替谱层两端括号与音符的间距（比通用 nonDurGap 大，见 TP_BRACKET_GAP）
      const gapB = isTp ? TP_BRACKET_GAP(ns) : nonDurGap(ns)

      /** 大括号横向占宽（无时值元素）——渲染端 `renderSegmentBracket` 取同一公式 */
      const braceW = isDsb ? Math.max(3, ns * 0.32) : 0

      /**
       * adj427：段层「无时值占宽元素」排布——**大括号与圆括号同 `&zkh/&ykh` 同级**：
       * 只占宽、不占拍，依次排在「小节线内侧」与「内容边」之间：
       *   左侧：小节线 → 大括号 → 圆括号 → 内容左缘（= xContent0，与主旋律同拍位对齐）
       *   右侧：内容右缘 → 圆括号 → 大括号 → 小节线
       * 从而**左大括号在小节线右侧、右大括号在小节线左侧**（用户要求），
       * 且不会被画到小节线外面去（此前按 `x ± bulge` 外扩，正好越线）。
       */
      const leftItems: { kind: 'brace' | 'bracket'; w: number }[] = []
      if (braceW > 0) leftItems.push({ kind: 'brace', w: braceW })
      if (leadW > 0) leftItems.push({ kind: 'bracket', w: leadW })
      const rightItems: { kind: 'brace' | 'bracket'; w: number }[] = []
      if (tailW > 0) rightItems.push({ kind: 'bracket', w: tailW })
      if (braceW > 0) rightItems.push({ kind: 'brace', w: braceW })
      /** 把 items 依次排进 [from, to)（左→右），间距取 min(nonDurGap, 均分)，放不下则压缩 */
      /**
       * adj427：**边界净距**——括号（大括号/圆括号）与小节线之间必须留出
       * 「小节线半宽 + barlinePad」，否则括号会**贴到/压在小节线上**。
       *
       * 用户观察到的现象正是这个：左 `(` 距左小节线 ~30px，而右 `)` 距右小节线只有 ~7px
       * （右侧括号的右缘原本正好落在 `xEndBoundary` = 小节线**中心**）——左右明显不对称。
       * 用户给的模型：把下一行两侧小节线**向上延伸**，段内容 `&zkh … &ykh` 在这两条线**内部**排布。
       */
      const barInset = barlineTotalW('|') / 2 + barlinePad(ns)
      // bz：无大括号，括号与音符之间留 nonDurGap；**外加**与小节线的净距（barInset）。
      // dsb：大括号 + 圆括号按槽位均分排布在小节线内侧 ~ 内容边之间。
      const segGapRaw = isDsb
        ? /**
           * adj695（用户口径）：「临时多声部**也应按多声部的布局排列**」——
           * 横向仍**逐拍与主旋律同 x**（用户确认保留），纵向间距改用**常规多声部
           * （`V:` 多行曲部）那一套**。
           *
           * 常规多声部的层间距（`placeVoiceBlock`：`voiceY += partBase[vi] + partSegDown[vi] + sp.shengbu`）
           * = **上一个声部的自然行高 + `height_shengbu`**；这里的"上一个声部"就是包络内的主旋律
           * （下层）。无歌词的曲部行自然高 = 音符基线上下各 `noteSize × 1.1` ⇒ 取 `2 × noteSize × 1.1`。
           *
           * **谱面显式设了 `segmentRowGap.dsb` 时以它为准**（那是用户自己定的间距，
           * 不能被"多声部口径"盖掉——E4/E5 两条断言守的就是这个）；
           * 用默认值时回落到"多声部那套"，再与"两层放得下"的最小值取 max（adj670 的保护不丢）。
           */
          (() => {
            const userGap = config.segmentRowGap?.dsb
            if (userGap !== undefined) return userGap
            return ns * 1.1 * 2 + (config.height_shengbu ?? 0)
          })()
        : (config.segmentRowGap?.bz ?? SEGMENT_ROW_GAP_DEFAULT.bz)
      /**
       * adj670（用户口径「连音线不该翻到下面」）：`{dsb}` 的层间距取
       * `max(用户设置, 放得下"上层减时线 + 下层连音线"所需的最小值)` ——
       * "不重叠"优先于"把间距调小"（调大仍生效，它只是**下限**）。
       * 与 `segmentRowExtra`（算本行高度预算）用的是**同一个纯函数** ⇒ 两处的 dy 必然一致。
       */
      const dy = isDsb ? Math.max(segGapRaw, segmentMinGap(seg, tokens, ns, SEGMENT_LAYER_CLEARANCE)) : segGapRaw
      let leftSlots: { kind: 'brace' | 'bracket'; x: number; w: number }[] = []
      let rightSlots: { kind: 'brace' | 'bracket'; x: number; w: number }[] = []
      let xContent1 = xContent0 // 兜底初值（bz/dsb 分支会覆盖）
      /** adj667：大括号的**墨迹左缘**（左 / 右）与**墨迹宽**；`null` = 本段不画大括号 */
      let braceLeftInk: number | null = null
      let braceRightInk: number | null = null
      let braceInkW = 0
      /** adj707：让位区间两端的墨迹边界（供导出 `availL/availR`，断言按墨迹口径判定用） */
      let leftLimitDump = 0
      let rightLimitDump = Number.POSITIVE_INFINITY
      /** adj686：本段**下层**（包络内主旋律）的 token —— 供大括号下端"到最后一个声部的下沿" */
      let braceLowerTokens: MusicToken[] = []
      if (isDsb) {
        /**
         * adj667/adj669/adj674/adj676/adj681/adj686：大括号的横向布局。
         *
         * 用户口径（多轮收敛）：
         *  · 括号墨迹**各向外让 `w/2`**（左边 `[内容左缘 − 1.5w, 内容左缘 − w/2]`、
         *    右边 `[内容右缘 + w/2, 内容右缘 + 1.5w]`）；宽度**恒为理想值**（不压缩）；
         *  · 段与**左侧元素**（小节线 / 临时节拍符 / 音符）之间的间距 = **`2w`**，
         *    括号**居中**于其中 ⇒ 括号左缘 = `内容左缘 − 1.5w`（`segmentBracePads` 负责预留 `2w`）；
         *  · **绝不允许**越进邻居墨迹（布局第一原则：除非明确要求，元素不得重叠）。
         */
        const idealBraceW = Math.max(SEGMENT_BRACE_MIN_W, /* segH 见下 */ 0)
        const cov = coveredIdxRange(envStart, envEnd, row.page)
        braceLowerTokens = cov.first >= 0 ? placed.slice(cov.first, cov.last + 1).map((q) => q.note.token) : []
        /**
         * adj692（用户口径「两端各留 **2 倍大括号宽度的墨迹留白**，大括号**在留白中居中**」）：
         * 让位区间的两端必须用**段内内容的实际墨迹边界**来量，而不是包络的拍位映射端点。
         *
         * 为什么：`xContent0` 是"包络起点的拍位映射 x"，而段内首音因为拍内相位/槽宽，
         * 常常还要**再偏右二十多像素**（本轮实测 `xContent0 = 212.5` 而首音墨迹左缘 `238.0`）。
         * 用包络端点当"内容左缘"，可用区间就被算小三四十像素 ⇒ 括号被顶到贴着拍号/小节线
         * （实测左留白被钳到只剩 2.7px），"居中于留白"根本无从谈起。
         *
         * 这里按"段内音符（上层）+ 包络内主旋律（下层）"两类音符的墨迹外沿取内容边界；
         * 段内还没放置音符时回退到包络端点。
         */
        /**
         * 段内**上层**音符此刻还没放置（本函数是"段层音符循环"之后的独立循环），
         * 而上下两层**同一拍位逐音符对齐**（每拍同一 x）⇒ 用**下层**（包络内的主旋律，
         * 已放置的 `placed`）的墨迹边界代表内容边界，与上层等价。
         */
        const segLowerInk = cov.first >= 0 ? placed.slice(cov.first, cov.last + 1).map((q) => [q.note.x, inkRightOfNote(q.note)] as const) : []
        /**
         * adj710：内容左缘必须用**首音的真实墨迹左缘**，不能只用 `xContent0`（包络起点的拍位映射 x）。
         *
         * `xContent0 = beatToX(envStart)` 取的是"包络起点那一拍的**音符** x"，
         * 而当段首音落在**拍内**（如 `4.5` 拍）时，真实首音比它更靠右（实测 81.4 vs 69.9，差 11.5px）
         * ⇒ 左大括号被放在 65~70，离首音还有 ~11px 空白（用户截图：「左大括号右侧留白明显较大」）。
         *
         * 取 `min(段内音符 x, xContent0 − 圆括号让位)`：既有圆括号时仍从圆括号左缘算，
         * 没有圆括号（adj709 起 `{dsb}` 不再合成）时就直接贴首音。段内此刻还没排（用下层等价）。
         */
        const contentL =
          Math.min(segLowerInk.length > 0 ? Math.min(...segLowerInk.map(([l]) => l)) : xContent0, xContent0) -
          (leadW > 0 ? leadW + bgap : 0)
        const contentR =
          (segLowerInk.length > 0
            ? Math.max(...segLowerInk.map(([, r]) => r))
            : cov.last >= 0
              ? inkRightOfNote(placed[cov.last].note)
              : xContent0) + (tailW > 0 ? tailW + bgap : 0)
        // 左：包络起点的小节线内侧（**含临时节拍符占宽**）→ 包络前一个音符的墨迹右缘 → 行内容左界
        // adj675：临时节拍 `"p:2/4"` 画在小节线**右侧**、要占掉约一个字宽——不算进来的话
        // "贴左"的括号会正好压在拍号上（用户截图报「临时节拍符与左括号重叠」）。
        /**
         * adj716~adj718（用户看图定标）：
         * 「左大括号左侧的留白区 `a`、右侧的留白区 `b`，整体占宽 `a+b`」→
         * 「缩小 `a`，按 6:6」→「整体 `a+b` 进一步减少，然后等分」→「**`a+b` 调为 15**」。
         *
         * 关键：`a` 的基准必须与用户所见**同源**——用户的红线画在**小节线中心**，
         * 所以这里**不加 `barInset`**（它是"线中心 → 线内侧"的 3.75px）。
         * 之前保留 `barInset` 时，引擎算出的 `a+b` 比观感小 3.75px
         * （实测引擎 15.7 而观感 19.4、引擎 25.7 而观感 29.5，一直对不上）。
         * 不加之后 `a` 就是"从红线量到括号左缘"，`a+b` 与用户读数一致。
         *
         * 仍然保留"临时节拍符占宽"（`meterGapRight`）：否则"贴左"的括号会压在拍号上（adj675）；
         * 并且**不会压到小节线墨迹**——由下面的硬下限 `leftLimit + w/2` 保证（本次实测该下限未触发，
         * 因为 `a` 目标远大于 `w/2`）。
         */
        const leftLimit = barAtStart
          ? barAtStart.x + (meterGapRight(barAtStart.comment ?? '', ns) ?? 0)
          : cov.first > 0
            ? inkRightOfNote(placed[cov.first - 1].note)
            : config.margin_left
        // 右：包络终点的小节线内侧 → 包络后一个音符的墨迹左缘 → 行内容右缘
        const rightLimit = barAtEnd
          ? barAtEnd.x - barInset
          : cov.last >= 0 && cov.last + 1 < cnt
            ? inkLeftOfNote(placed[cov.last + 1].note)
            : row.right
        /**
         * adj694/adj703：`{dsb}` 的内容右界（`xContent1`）——**必须显式赋值**
         * （`bz` 分支的 `xContent1` 只走 bz，不赋值会让段内容宽度 = 0）。
         *
         * 取"本段内容的**自然终点**"（`beatToXEndOf(envEnd)`，与主旋律同源），
         * 但**给右括号留出它的槽位**——自然终点若越过右括号墨迹左缘就钳回该处。
         *
         * ⚠️ 旧写法固定扣 `barInset + (3w + ns)`（≈30px）⇒ 跨拍的末音被钳成 `8.6px`
         * （同拍位主旋律 `6-` 是 `37.8px`）、增时线挤在数字边上
         * （用户报「`6-` 占宽比单声部大」「`1-` 的增时线没和 `6-` 对齐」）。
         */
        if (isDsb) xContent1 = Math.max(xContent0, xContent1)
        /** adj675：左括号与左侧元素之间的最小净距 */
        leftLimitDump = leftLimit
        rightLimitDump = rightLimit
        const gapL = LAYER_GAP * noteScaleOf(ns)
        const availL = Math.max(0, contentL - leftLimit - gapL)
        const availR = Math.max(0, rightLimit - contentR)
        /**
         * adj679（用户口径「**临时多声部的大括号宽度不压缩**」）：括号墨迹宽**恒为理想值**
         * （段高 × `SEGMENT_BRACE_ASPECT`，下限 `SEGMENT_BRACE_MIN_W`）——它就是"段层有多高"的
         * 视觉标志，被钳窄之后"上下两层"看起来不像一个整体。代价由**占宽预留**买单
         * （`segmentBracePads`：左侧 `2w`、右侧 `2w`）。时值优先路径没有硬预留机制，保留旧口径。
         */
        const segH0 = dy + ns * 1.45
        const ideal = Math.max(SEGMENT_BRACE_MIN_W, segH0 * SEGMENT_BRACE_ASPECT)
        braceInkW =
          config.noteSpaceLayout === 'duration' ? Math.min(ideal, (availL * 2) / 3, (availR * 2) / 3) : ideal
        if (braceInkW < SEGMENT_BRACE_MIN_W) {
          braceInkW = Math.min(ideal, Math.max(availL, SEGMENT_BRACE_MIN_W))
        }
        void idealBraceW
        if (braceInkW > 0.01) {
          const w = braceInkW
          const halfGap = w / 2
          /**
           * adj692（用户口径）：「临时多声部块**两端各留 2 倍大括号宽度的墨迹留白**
           * （即与两端的小节线 / 临时节拍符 / 音符等元素的墨迹间距），大括号**在留白中居中**」。
           *
           * 几何（以左端为例）：让位区间 = `[左邻居, 段内容左缘]`，括号居中于其中，
           * 于是两侧净距各 `(可用宽 − w)/2`；`segmentBracePads` 预留 `2w` 时正好各 `w/2`：
           * ```
           *   [左邻居]  ←w/2→  [ { ]  ←w/2→  [段内容]
           *    leftLimit        braceLeftInk        contentL
           * ```
           *
           * **硬下限**（布局第一原则「除非明确，元素不得重叠」）：括号与段内容的净距 ≥ `w/2`，
           * 与两侧邻居的净距也 ≥ `w/2`。空间不足时**先保"贴内容那侧半个括号宽"**
           * （宁可离邻居更近，也绝不压音符），再按可用宽居中。
           */
          /**
           * adj704（用户口径）：「小节线 / 临时节拍 / 跳房子起点在左，然后临时多声部的左括号，
           * 再来才是临时多声部主体；左右两段以**墨迹**算，中间留 **2 倍左括号宽度**，
           * 左括号在这个宽度里**居中**」。
           *
           * 即：让位区间 = `[左邻居墨迹右缘, 段内容墨迹左缘]`，括号**居中于其中**
           * ⇒ 两侧净距各 `(可用宽 − w) / 2`；可用宽够 `2w` 时正好各 `w/2`。
           * 硬下限：不压左邻居、不压段内容。
           *
           * 行首（`|["1." {dsb … }`）的"左邻居"就是那根小节线（`barAtStart`）。
           */
          /**
           * adj711/adj712（用户口径演进）：
           * adj709b「图1图2 的左大括号**右侧留白明显较大** ⇒ 适当减少」→
           * adj711「左括号从 `2w` 降到 `w` 试试」→ adj712「**但这时左留白变大了**」。
           *
           * ⇒ 结论：不能只把括号往右推（左留白会被顶大），也不能一味居中
           * （右半边那 `(availL−w)/2` 又太大）。取**按比例分**：
           * 括号**靠内容侧**（右侧留白取 `(availL−w) × 0.38`，钳到 `[w/2, 2w]`），
           * 剩下的自然归左侧 ⇒ 左侧不会被顶大、右侧也不至于太大。
           *
           * 硬下限：不压左邻居（`leftLimit + w/2`）、不压段内容（`contentL − w/2 − w`）。
           */
          const availL2 = Math.max(0, contentL - leftLimit)
          const capL = contentL - halfGap - w
          /**
           * adj716/adj717（用户口径，看图定标，最终）：
           * 「左大括号左侧的留白 `a`、右侧的留白 `b`，整体 `a+b`……
           *  希望**缩小 `a`**，按 **6:6**」→「希望**整体留白 `a+b` 进一步减少**，然后**等分**」。
           *
           * `a` 与 `b` **相等**（6:6 = 等分），且**总额受封顶**——宽区间里这两条只有靠封顶才能同时成立：
           * 区间很宽时若一味"居中"，`a` 会随区间一起变大（实测 12.8 / 12.9、合计 25.7，用户仍嫌大）。
           *
           * ```
           *   half = min( (availL2 − w) / 2 , 1.5w )     ← 封顶：两侧各最多 1.5w（合计 ≤ 3w）
           *   a = b = half
           * ```
           * 目标：`a = b` 且 `a + b ≈ 15px`（用户点名）⇒ `half ≈ 7.5`，本档 `1.5w = 7.85` 正好落在这里。
           * 窄区间自然变小时不封顶、仍等分；硬下限两侧各 `w/2`（不压邻居、不压内容）。
           */
          const half = Math.max(halfGap, Math.min((availL2 - w) / 2, 1.5 * w))
          braceLeftInk = r1(Math.max(leftLimit + halfGap, Math.min(contentL - half - w, capL)))
          /**
           * adj704 右侧同口径：括号居中于 `[段内容墨迹右缘, 右邻居墨迹左缘]` 之间。
           * 只给右邻居留 `w/2` 的硬下限（不压它），不再额外扣一份让位宽。
           */
          const availR2 = Math.max(0, rightLimit - contentR)
          braceRightInk = r1(
            Math.min(rightLimit - halfGap - w, Math.max(contentR + (availR2 - w) / 2, contentR + halfGap)),
          )          /**
           * adj703/adj704：`{dsb}` 的内容右界**在右括号落点确定之后再定**。
           *
           * 括号居中于 `[内容右缘, 右邻居]` 之后，内容**不许越过括号墨迹左缘**（否则压括号）；
           * 再与"内容自然终点"取小。
           */
          xContent1 = Math.max(xContent0, Math.min(beatToXEndOf(envEnd), braceRightInk - halfGap))
        } else {
          braceInkW = 0
        }
      }
      // adj431：括号锚点用 **firstPlayedX / lastPlayedRightX**（跳过 hidden rest）——
      // 例：`{bz 8 &zkh 2'/ 3'/}` 的 `&zkh` 紧贴 `2'/`（= firstPlayedX）而不是 `8`（= xContent0）。
      // 这里只在拍位映射**未压缩**时（segScale=1）准确；若 segScale<1，下方 segScale 块后会重新计算。
      let firstPlayedX = firstPlayedBeatAbs >= 0 ? beatToX(firstPlayedBeatAbs) : xContent0
      let lastPlayedRightX = lastPlayedEndBeatAbs >= 0 ? beatToX(lastPlayedEndBeatAbs) : xContent1
      if (isDsb) {
        // `xContent1` 已在上面（算 `rightLimit` 之后）赋好；此处不再重复。
        // dsb 大括号/括号使用上面的 leftSlots/rightSlots（仍以 xContent0/xContent1 为锚点），
        // 跳过 `else` 里的 firstPlayedX 覆盖逻辑（dsb 的"内容左缘"= xContent0 是包络的拍位映射起点）。
      } else {
        // bz 路径：用 firstPlayedX/lastPlayedRightX 重写 leftSlots/rightSlots（让括号紧贴发声音而不是 hidden rest）
        const innerL2 = barAtStart ? barAtStart.x + barInset : Number.NEGATIVE_INFINITY
        /**
         * adj629k（用户要求「替谱两端的括号与音符之间要留一点间距，不紧贴」）：
         * **替谱层的左括号允许越到小节线左侧**（`barAtStart.x − leadW`）。
         *
         * 替谱段多半正好从**小节线**起：锚点音距小节线只有 `barInset`（≈3px）的余量，
         * 按常规"小节线内侧"钳制，括号会被推回去压在数字上（实测左括号右缘越过首音左缘 1.7px）。
         * 替谱层独占一行（曲行之下、歌词行之上），往左越出小节线不会压到任何内容，
         * 因此这里放宽下限、优先保证"括号与音符之间有间距"。
         */
        const minLeft = isTp && barAtStart ? barAtStart.x - leadW : innerL2
        const innerR2 = barAtEnd ? barAtEnd.x - barInset : Number.POSITIVE_INFINITY
        const tailPad = tailW > 0 && barAtEnd ? barInset + gapB + tailW : tailW > 0 ? gapB + tailW : 0
        xContent1 = Math.max(xContent0, xEndBoundary - tailPad)
        leftSlots = leadW > 0
          ? [{ kind: 'bracket', x: Math.max(firstPlayedX - gapB - leadW, minLeft), w: leadW }]
          : []
        rightSlots = tailW > 0
          ? [{ kind: 'bracket', x: Math.min(lastPlayedRightX + gapB, innerR2 - tailW), w: tailW }]
          : []
      }
      /**
       * adj694：**`{dsb}` 的内容右界必须显式赋值**——它没有"两侧圆括号"要预留，
       * 所以不走上面 `bz` 分支的那段；而 `xContent1` 的兜底初值是 `xContent0`，
       * 不赋值就会让"段内容宽度 = 0"：段内每个音的块被下面的最小占宽兜底压成 2px，
       * 长音（`1-`）的增时线因此紧贴在数字边上、完全看不出时值（用户报「`1-` 显示不对」）。
       *
       * 右界取"包络终点的主旋律小节线内侧"，与 `bz` 口径一致（只是不扣圆括号的预留）。
       * （`{dsb}` 的 `xContent1` 已在上面算 `rightLimit` 之后赋好，此处不重复。）
       */
      const braceLeftX = leftSlots.find((s) => s.kind === 'brace')?.x
      const braceRightX = rightSlots.find((s) => s.kind === 'brace')?.x
      // 段层整体横向范围（供小节线过滤/范围记录）：从最左元素到最右元素右缘
      const x0 = braceLeftInk ?? (leftSlots.length > 0 ? leftSlots[0].x : xContent0)
      const lastR = rightSlots[rightSlots.length - 1]
      const x1 = braceRightInk !== null ? braceRightInk + braceInkW : lastR ? lastR.x + lastR.w : xContent1
      if (!(x1 > x0)) continue

      // 层间距：bz 段画在主旋律上方；dsb 段**上下两层整体下移**使整块与主旋律居中
      // （用户要求「大括号里的整体与其它主声部部分居中对齐」）——
      // 做法：包络内的主旋律整体下移 dy/2、段层抬高 dy/2，两层中线落在行基线上。
      // adj428：行间距可调——`PageConfig.segmentRowGap.{bz,dsb}`（单位 px，缺省 22，
      // 与 adj427 原硬编码 ≈`note_size × 1.7` 一致 → 旧谱零回归）。
      // adj629e（用户要求）：tp（替谱段）——**主旋律不动**，层挂在"上方内容"之下：
      //   第 1 行替谱挂在曲行下方、其余挂在上一行歌词下方，纵向位置由 `segmentRowGap.tp` 决定
      //   ⇒ **拖替谱虚线动的是替谱层自己**（歌词不动）；该行歌词被推到"层底 + 小间距"之后
      //   ⇒ 有替谱时歌词行间距 = A（cici）+ B（替谱层高），没替谱时 = A。
      //   `rowTpGeom` 与歌词放置处用的是同一个 `tpGeometry`。
      const tpGeom = isTp ? rowTpGeom(row, seg.tpLine !== undefined ? seg.tpLine + 1 : 1) : null
      const yUpper = isTp
        ? (tpGeom?.ys.get(seg.openIndex) ?? row.y)
        : isDsb
          ? row.y - dy / 2
          : row.y - dy
      // adj629d：**替谱段**（写歌词行、解析期注入）用**源码可推导**的 id 命名空间
      // （组号 + 歌词行号 + 行内第几个 {tp} + 段内时值序号）——否则"点谱面跳脚本 / 点音符跳过去试听"
      // 两条路都复现不出"注入后的段头下标"。其余段型仍用段头 token 下标。
      const idBase =
        seg.type === 'tp' && seg.tpLine !== undefined
          ? tpNoteIndexBase(gi, seg.tpLine, seg.tpVariant ?? 0)
          : segmentNoteIndexBase(gi, seg.openIndex)
      const barIdBase =
        seg.type === 'tp' && seg.tpLine !== undefined
          ? tpNoteIndexBase(gi, seg.tpLine, seg.tpVariant ?? 0) - SEG_TP_NOTE_ID_BASE + SEG_BAR_ID_BASE
          : segmentBarIndexBase(gi, seg.openIndex)
      // adj445：段内时值序号 `durSeq` = token 在**段内时值 token 的源码次序**（先取自增，再判是否放得下）——
      // 使 id **只由源码决定**，与排版压缩/挤不下被跳过无关。光标联动（cursorMap）在编辑器端
      // 用同一套「源码次序」推算 id，才能与渲染出的 `data-notepos` 对上（旧写法只在 push 时自增，
      // 一旦某个音被跳过，其后所有段内音 id 全部错位）。
      let durSeq = 0
      let barSeq = 0

      if (isDsb) shiftEnvelopeDown(pages, gi, group.music.voice, spans, placed, cnt, envStart, envEnd, row, dy / 2)

      // ---- 段内音符 ----
      /**
       * adj427：段内拍位 → **覆盖它的主旋律音符**（播放用）。
       *
       * 为什么要复制锚点坐标：`sequence.ts` 的 `atMs` 是**由布局坐标算出来的**
       * （`groupStartMs[g] + barStartMsInGroup[g][barIndex] + beatPos×beatMs`）。
       * 段层音符只要带上"它所覆盖的那个主旋律音符"的 `barIndex`/`beatPos`，
       * 现有事件循环就会让两者**同刻发声**，且 `passMs`（反复遍次）天然一致 ⇒ 反复/跳房子下也同步。
       */
      const anchorOf = (beatAbs: number): { note: PlacedToken; spanStart: number } | null => {
        for (let k = 0; k < cnt; k++) {
          const s = spans[k]
          if (beatAbs >= s.startBeat - 1e-9 && beatAbs < s.startBeat + s.beats - 1e-9) {
            return { note: placed[k].note, spanStart: s.startBeat }
          }
        }
        return null
      }
      let beat = 0
      /** adj629c：上一个成功解析的播放锚点（段内拍位越出主旋律跨度时据此外推，避免时间掉回曲首） */
      let lastAnc: { note: PlacedToken; spanStart: number } | null = null
      // 当**拍位自然映射总宽 > xContent1 − xContent0** 时整体按比例缩放到段宽内，
      // 让段内音**不丢失**（用户实测 `2'/ 3'/` 不显示的根因）。
      // adj433：**终点**用 `beatToXEndOf`（取"覆盖到的最后一音的结束"）——用 `beatToX(envEnd)`
      // 会拿到**下一小节音符**的起点，使自然映射总宽虚大 ⇒ 被 segScale 压缩 ⇒ 段内拍位错位
      // （用户报「bz/dsb 上下层拍子没对齐，之前好好的」）。
      const segNaturalTotalBeat = seg.beats
      const segNaturalXStart = beatToX(envStart)
      // adj441：包络右界**不可能超过主旋律小节线**——adj441 把"音符终点"改成"下一个音的 x"后，
      // 包络**末音**的终点会跳到包络**之外**那个音的 x（越线），使 `segNaturalW` 虚大 ⇒ `segScale`
      // 又被触发压缩（空间优先实测漂移 39px）。钳到 `xEndBoundary` 后 `naturallyCrossesBar` 判假、
      // `scale = 1`，各拍恢复精确对齐。
      const segNaturalXEnd = Math.min(beatToXEndOf(envStart + segNaturalTotalBeat), xEndBoundary)
      const segNaturalW = segNaturalXEnd - segNaturalXStart
      const segContentW = xContent1 - xContent0
      /**
       * adj629i（用户报「替谱行只压了高度、上下拍子没对齐」）：
       * **替谱层不做整体压缩**（`segScale` 恒为 1）——它是"同一遍的替代"，必须与主旋律**逐拍对齐**；
       * 一旦整体缩放，越靠后的拍偏得越多（与 bz/dsb 的 adj437 同理）。
       * 代价是段末可能略微越过"尾括号预留区"，用下面的"最小占宽 + 钳到小节线"兜住（**不丢音**）。
       */
      const segScale = isTp
        ? 1
        : (() => {
            const bracketReserve = tailW > 0 ? barInset + bgap + tailW : 0
            const naturallyCrossesBar = segNaturalXEnd > xEndBoundary + bracketReserve + 0.5
            return naturallyCrossesBar && segNaturalW > 1e-6 ? Math.min(1, segContentW / segNaturalW) : 1
          })()
      /**
       * adj437：缩放因子——**只有"真正越过小节线"时才整体压缩**。
       *
       * adj433 修好 `beatToX`（音符内部插值不再跨音符）之后，`segNaturalW` 已经≈主旋律覆盖区
       * 的真实宽度；此时剩下的"溢出"通常只是 `tailPad`（尾括号预留区：`barInset + nonDurGap + 括号宽`）
       * ——**这不是越界，而是本该留给 `)` 的空间**。此前一律压缩，于是段层逐拍漂移
       * （用户报 `{dsb 1 2 3 4 | 5 6 7 1' }` 上下层拍子不对齐：实测每拍偏 1.95px、末拍偏 13.6px，
       * 因为 scale=0.9435 把 8 拍整体压缩了 5.65%）。
       *
       * 判据：自然映射的右端若仍**落在主旋律小节线之内**（`≤ xEndBoundary`，允许 `tailPad` 余量），
       * 就取 `scale = 1` 保证**逐拍精确对齐**，只把最后一个音的右缘钳到 `xContent1`
       * （数字墨迹远在占位右端左侧，观感不受影响）；真的越线时才整体压缩。
       */
      /** 段内已放置的音符（源码顺序）——段内连音线配对用 */
      const segNoteOrder: { tok: DurationalToken; note: PlacedToken }[] = []
      /** 替谱层：最后一个音的**墨迹右缘**（括号贴它，见 `inkWOf`） */
      let tpInkEnd: number | null = null
      /** adj629i：替谱层的音符右界放宽到**小节线**（尾括号可以与末音重叠一点，但不能丢音） */
      // adj1361：右界取小节线左缘再留 inkGap（不是线中心），末音不压线、也不被线夹窄。
      const tpEndLimit = barAtEnd ? barAtEnd.x - barlineTotalW(barAtEnd.type) / 2 - inkGap() : xEndBoundary
      const noteClampRight = isTp ? tpEndLimit : xContent1
      /**
       * adj1361：替谱拍格内按“每音最小墨迹占宽 + 时值权重”分配。
       *
       * 此前拍格内按主旋律拍位等比例映射：一个 0.5 拍长音拿半格、两个 16 分拿后两格，
       * 但最后一格只剩几 px，16 分墨迹被压到 3px，反而贴住前音。
       * 拍格总宽足够时，先给每个音 `minNoteW(ns, 0)`，剩余部分再按时值权重分；
       * 总宽不足时仍走原等比例映射（不把拍格撑出右界）。
       * 起音仍在拍格锚点，与主旋律同拍左缘对齐不变。
       */
      const tpSlotX = new Map<number, { x0: number; x1: number }>()
      // adj1361（用户口径）：空间优先下替谱不按“拍位比例”把首音撑宽，而是取**同一小节
      // 主声部里相同时值音符的占宽**（同时值同宽）；拍宽不够再由最小时值间隙兜底。
      // 时值优先仍按拍位比例分配。
      const compactTp = config.noteSpaceLayout !== 'duration'
      let tpLastItem: { seq: number; beatAt: number; t: DurationalToken; ownLead: number } | null = null
      if (isTp) {
        // 同一小节的主声部时值→占宽/步进。`w` 让 tp 的块宽与主声部同时值一致；
        // `step` 至少要保证“数字墨迹 + inkGap”，否则 16 分按主声部宽度直接排会贴住下一音。
        const tpDurW = new Map<number, number>()
        const tpDurStep = new Map<number, number>()
        let tpBarIdx = -1
        for (let k = 0; k < cnt; k++) {
          if (envStart >= spans[k].startBeat - 1e-9 && envStart < spans[k].startBeat + spans[k].beats - 1e-9) {
            tpBarIdx = placed[k].note.barIndex
            break
          }
        }
        if (tpBarIdx >= 0) {
          for (let k = 0; k < cnt; k++) {
            const nn = placed[k].note
            if (nn.barIndex !== tpBarIdx) continue
            const key = Math.round((nn.duration ?? 0) * 100)
            if (!tpDurW.has(key)) tpDurW.set(key, nn.width)
            if (!tpDurStep.has(key)) {
              const nxt = k + 1 < cnt && placed[k + 1].note.barIndex === tpBarIdx ? placed[k + 1].note.x - nn.x : nn.width + inkGap()
              tpDurStep.set(key, nxt)
            }
          }
        }
        const groups = new Map<number, { seq: number; beatAt: number; dur: number; minW: number; w: number; step: number; tailInk: boolean; t: DurationalToken; ownLead: number }[]>()
        let tb = 0
        let tseq = 0
        for (const t of seg.tokens) {
          if (t.kind === 'barline' || t.kind === 'bracket' || !isDurational(t)) continue
          const d = tokenDuration(t)
          const gb = Math.floor(tb + 1e-6)
          const arr = groups.get(gb)
          // adj1361：替谱音的最小宽按“墨迹 + 最小间隙”且计入倚音/变音/滑音右伸，
          // 否则单尾音或带附加墨迹的 16 分仍会贴住前音。
          const extra = t.kind === 'note' || t.kind === 'rhythm' ? noteExtraW(t, ns) : 0
          const spT = splitNoteDur(t)
          // 附点属于数字、占数字之后的墨迹：紧凑槽宽要含「数字→附点」与附点后各一个最小间隙，
          // 否则附点右侧余量小于左侧，会被密时居中规则拉离数字（adj982）。
          const dotW = spT.dotDur > 0 ? 2 * DOT_AFTER_DIGIT_GAP(ns) + dotBodyW(ns) * Math.max(1, t.dots) : 0
          // 末拍以增时线/附点收尾时，主音拍格把墨迹贴在格右端（格内只剩 1.6px），
          // 下一拍若没有主音锚点，必须再让出一个 inkGap，否则相邻拍墨迹不足 2px。
          const tailInk = spT.augCount > 0 || spT.dotDur > 0
          const baseMin = minNoteW(ns, extra) + dotW
          // 只让“八分及更短”的音继承主声部占宽：长音在密集替谱里本来就会跨拍压缩，
          // 若也照抄主声部四分音符的整拍宽，会把段末推出小节线（adj629 实测 418.7 > 413）。
          const shortDur = d <= 0.5 + 1e-9
          const mainW = compactTp && shortDur ? tpDurW.get(Math.round(d * 100)) : undefined
          const mainStep = compactTp && shortDur ? tpDurStep.get(Math.round(d * 100)) : undefined
          // 带变音/倚音/滑音的 tp 音不能用主声部普通音的窄宽，否则角标会越出槽位。
          const w = compactTp
            ? Math.max(mainW ?? baseMin, extra > 0 ? baseMin : 0)
            : baseMin
          const step = compactTp
            ? Math.max(w, mainStep ?? 0, extra > 0 ? baseMin : digitSlotW(ns) + inkGap())
            : w
          const item = { seq: tseq, beatAt: tb, dur: d, minW: baseMin, w, step, tailInk, t, ownLead: extra }
          tpLastItem = { seq: tseq, beatAt: tb, t, ownLead: extra }
          if (arr) arr.push(item)
          else groups.set(gb, [item])
          tseq++
          tb += d
        }
        const xOfTp = (b: number): number => xContent0 + (beatToXTp(envStart + b) - segNaturalXStart)
        // adj1361：锚点音（与主音同拍）自己按拍位映射占一部分拍宽；它后面的细分音必须从
        // 锚点音的**自然右缘**起排，不能用「锚点 + 最小占宽」，否则 `5/ 5,// 6,//`
        // 里 8 分音（0.5 拍）的宽度会被后面的 16 分音盖掉，出现「占宽倒挂」。
        const xOfTpEnd = (b: number): number => xContent0 + (beatToXEndOf(envStart + b) - segNaturalXStart)
        let prevLast: { tailInk: boolean } | null = null
        for (const arr of groups.values()) {
          // 同拍同位：落在主旋律音起点上的替谱音，x 必须与主旋律完全一致（adj629k）。
          // 只有当拍尾“最后一个主旋律锚点之后”还有细分音时，才在锚点之后重新分配。
          /**
           * adj1361：把拍内音符分成“主旋律锚点 + 锚点之间的细分音”。
           *
           * 旧逻辑只处理“最后一个锚点之后”的 tail，于是：
           * - 可能 `3/ 2// 2//`（锚点在 0、0.75）：中间的 0.5 拍音被漏掉，墨迹只差 0.74px；
           * - 追光者 `7,/ 6,// 5,//`（锚点在 1.0、1.5）：1.75 的单尾音被 `tail.length<2` 跳过。
           * 锚点必须与主旋律同位；锚点之间的音和末尾的音，都在“锚点墨迹右缘 + 最小间隙”
           * 到下一个锚点（或拍尾）之间按最小时值占宽分配，剩余宽度再按时值分。
           */
          const anchors: number[] = []
          for (let i = 0; i < arr.length; i++) {
            if (mainXAtBeat(envStart + arr[i].beatAt) !== null) anchors.push(i)
          }
          if (compactTp) {
            for (const ai of anchors) {
              const ax = xOfTp(arr[ai].beatAt)
              tpSlotX.set(arr[ai].seq, { x0: ax, x1: ax + arr[ai].w })
            }
          }
          // 本组第一个音没有主音锚点时，才在上一组以增时线/附点收尾后补一个 inkGap；
          // 锚点音仍必须咬住主音数字位（同拍同位）。
          const freeStart = xOfTp(arr[0].beatAt) + (prevLast?.tailInk ? inkGap() : 0)
          const runs: { from: number; to: number; start: number; end: number; minStart?: number }[] = []
          if (anchors.length === 0) {
            runs.push({ from: 0, to: arr.length, start: freeStart, end: Math.min(xOfTp(arr[arr.length - 1].beatAt + arr[arr.length - 1].dur), noteClampRight) })
          } else {
            const before = anchors[0]
            if (before > 0) {
              runs.push({ from: 0, to: before, start: freeStart, end: xOfTp(arr[before].beatAt) })
            }
            for (let k = 0; k < anchors.length - 1; k++) {
              const a = anchors[k]
              const b = anchors[k + 1]
              if (b - a > 1) {
                runs.push({
                  from: a + 1,
                  to: b,
                  // 锚点音自身块宽可能大于最小占宽（如 8 分音符占半拍）；从它的自然右缘起排，
                  // 但也不能小于「锚点 + 最小占宽」，否则短锚点会贴住下一音。
                  start: compactTp ? xOfTp(arr[a].beatAt) + arr[a].step : xOfTpEnd(arr[a].beatAt + arr[a].dur),
                  minStart: compactTp ? undefined : xOfTp(arr[a].beatAt) + arr[a].minW,
                  end: xOfTp(arr[b].beatAt),
                })
              }
            }
            const lastA = anchors[anchors.length - 1]
            if (lastA + 1 < arr.length) {
              const last = arr[arr.length - 1]
              runs.push({
                from: lastA + 1,
                to: arr.length,
                start: compactTp ? xOfTp(arr[lastA].beatAt) + arr[lastA].step : xOfTpEnd(arr[lastA].beatAt + arr[lastA].dur),
                minStart: compactTp ? undefined : xOfTp(arr[lastA].beatAt) + arr[lastA].minW,
                end: Math.min(compactTp ? xOfTp(last.beatAt + last.dur) : xOfTpEnd(last.beatAt + last.dur), noteClampRight),
              })
            }
          }
          for (const run of runs) {
            const notes = arr.slice(run.from, run.to)
            const sumMin = notes.reduce((s, n) => s + n.minW, 0)
            // 紧凑 tp 按“主声部同时值占宽/步进”排；可用区间至少要不小于步进总和，否则退回自然拍位映射。
            const sumNeed = compactTp ? notes.reduce((s, n) => s + n.step, 0) : sumMin
            // 锚点后的细分拍：自然拍界放不下时，可在「锚点+最小占宽」与自然右缘之间向左借位，
            // 把本组最小占宽完整放进拍内（例：带变音角标的 tp 音比自然拍格宽 1px）。
            if (run.minStart !== undefined && run.end - run.start + 1e-6 < sumNeed) {
              run.start = Math.max(run.minStart, run.end - sumNeed)
            }
            const avail = run.end - run.start
            if (avail + 1e-6 < sumNeed) continue
            const sumDur = notes.reduce((s, n) => s + n.dur, 0)
            const leftover = avail - sumMin
            let cur = run.start
            for (const n of notes) {
              const w = compactTp ? n.w : n.minW + (leftover * n.dur) / sumDur
              tpSlotX.set(n.seq, { x0: cur, x1: cur + w })
              cur += compactTp ? n.step : w
            }
            const lastSlot = tpSlotX.get(notes[notes.length - 1].seq)
            if (lastSlot && !compactTp) lastSlot.x1 = run.end
          }
          prevLast = arr[arr.length - 1]
        }
        // adj1361：空间优先的紧凑播放里，末音若带附点，槽宽收到“附点实际墨迹右缘”为止；
        // 它后面只剩右括号/小节线，不会再压到下一个音，右括号才能贴住末音（adj657）。
        if (compactTp && tpLastItem && tpLastItem.t.dots > 0) {
          const lastInfo = tpLastItem
          const s = tpSlotX.get(lastInfo.seq)
          if (s) {
            const anchored = mainXAtBeat(envStart + lastInfo.beatAt) !== null
            const dotWLast = dotBodyW(ns) * Math.max(1, lastInfo.t.dots)
            s.x1 = s.x0 + (anchored ? 0 : lastInfo.ownLead) + digitSlotW(ns) + DOT_AFTER_DIGIT_GAP(ns) + dotWLast
          }
        }
      }
      /**
       * adj1361：`bz` 段内按拍最小墨迹宽重分配。
       *
       * 长音主音的拍格可能不均分（数字相对 segments 起点有 `off`），段层若完全跟着主音拍格走，
       * 前半拍拿得过多、后半拍不够（实测 慌 bar0：bp2 拿 48.8、bp3 只剩 36.9，而四个 16 分
       * 至少要 44.8）。这里只在“某拍自然格宽 < 该拍段层最小宽”时启用：每拍先保最小宽，
       * 富余按原富余比例分；若会移动带主音锚点的拍起点，则整体放弃，保持原对齐口径。
       */
      const bzSlotX = new Map<number, { x0: number; x1: number }>()
      const mixDottedBeats = new Set<number>()
      {
        let tb0 = 0
        for (const t of seg.tokens) {
          if (t.kind === 'barline' || t.kind === 'bracket' || !isDurational(t)) continue
          const d0 = tokenDuration(t)
          if ((t.kind === 'note' || t.kind === 'rest') && (t.dots ?? 0) > 0 && tb0 - Math.floor(tb0) + d0 < 1 - 1e-9) {
            mixDottedBeats.add(Math.floor(tb0 + 1e-6))
          }
          tb0 += d0
        }
      }
      // adj1361（用户拍板 B）：空间优先同样需要按"每音最小占宽"重排拍内，否则 `3/. 2//` 中
      // 末音按比例仍只分到 7px；两种模式共用这一套。
      if (seg.type === 'bz' && (config.noteSpaceLayout === 'duration' || mixDottedBeats.size > 0)) {
        const items: { seq: number; beatAt: number; dur: number; minW: number }[] = []
        let tb = 0
        let tseq = 0
        let hasAug = false
        for (const t of seg.tokens) {
          if (t.kind === 'barline' || t.kind === 'bracket' || !isDurational(t)) continue
          const d = tokenDuration(t)
          const sp0 = splitNoteDur(t)
          if (sp0.augCount > 0) hasAug = true
          const extra = t.kind === 'note' || t.kind === 'rhythm' ? noteExtraW(t, ns) : 0
          // 附点占宽与 segBeatNeedsOf 的 sumMin 同口径（数字右缘到附点的固定间隙 + 附点本体）；
          // 休止符的附点同样占位，漏掉会把 `0/. 5//` 的 5// 挤到 0 间隙。
          const dotW = sp0.dotDur > 0 ? DOT_AFTER_DIGIT_GAP(ns) + dotBodyW(ns) * Math.max(1, t.dots) : 0
          const minW = minNoteW(ns, extra) + dotW
          items.push({ seq: tseq, beatAt: tb, dur: d, minW })
          tseq++
          tb += d
        }
        if (!hasAug && items.length > 0) {
          const groups = new Map<number, typeof items>()
          for (const it of items) {
            const gb = Math.floor(it.beatAt + 1e-6)
            const arr = groups.get(gb)
            if (arr) arr.push(it)
            else groups.set(gb, [it])
          }
          const gs = [...groups.entries()].sort((a, b) => a[0] - b[0])
          const xOf = (b: number): number => xContent0 + (beatToX(envStart + b) - segNaturalXStart) * segScale
          const totalSpan = xContent1 - xContent0
          const info = gs.map(([g, arr]) => {
            const natStart = xOf(g)
            const natEnd = Math.min(xContent1, xOf(g + 1))
            // 拍内“自然比例宽 < 该音最小宽”的拍也要重排：这正是 `3/. 2//`、`0/. 5//` 这类
            // 附点/长音后接 16 分的场景（拍总宽够，但末音按比例只分到 7px）。
            const anyNarrow = mixDottedBeats.has(g) && arr.some((it) => {
              const a = xOf(it.beatAt)
              const b = xOf(it.beatAt + it.dur)
              return b - a + 1e-6 < it.minW
            })
            return {
              g,
              arr,
              natStart,
              naturalW: Math.max(0, natEnd - natStart),
              minSum: arr.reduce((s, n) => s + n.minW, 0),
              anchored: mainXAtBeat(envStart + g) !== null,
              anyNarrow,
            }
          })
          const sumMin = info.reduce((s, x) => s + x.minSum, 0)
          const sumNat = info.reduce((s, x) => s + x.naturalW, 0)
          const slack = totalSpan - sumMin
          // adj1361：末拍内部细分（如 `3/. 2//`）按原网格映射时，末音起点可能越过 xContent1
          // （没烦恼 duration：beat3 锚点 451.1，3.75 拍到 547.1 > 544.8，bz 被兜底压成 2px 并右溢）。
          // 这种“自然拍尾越过右界”同样属于拍格不足，必须让本拍在 [xContent0, xContent1] 内重分配。
          // adj1361：只有“某个段层音的**起点**已经越过内容右界”才是真正的拍格不足。
          // 不能拿拍尾/末音终点比 xContent1：xContent1 已扣掉小节线内缩与尾括号，
          // 正常贴到小节线/括号的 bz（如 AJ2）拍尾天然略大于 xContent1，
          // 那样会误触发重分配，把 2:1:1 子拍比拉坏。
          const naturalOverflow = items.some((it) => xOf(it.beatAt) > xContent1 + 0.01)
          /**
           * adj1361：**末拍单独补足**——段层收在小节线时，末拍的自然映射终点常停在
           * 主旋律本音符的墨迹右缘（`beatToXEndOf(envEnd)`），而小节线内侧（`xContent1`）还有余量。
           * 此时前面各拍自然格已够，只有末拍不足（敕勒歌 20.6<22.4、望月 18.4/32.8<22.4/33.6）。
           * 不动任何拍起点：只把**末拍**的宽度补到 `minSum`（末拍起点保持自然 beat 锚点），
           * 这样既不改“同拍位对齐”，也不去挪前面的拍。
           */
          const lastInfo = info[info.length - 1]
          /**
           * adj1361（用户拍板 B）：空间优先只重排“附点长音后接同拍短音”的拍。
           * 这类拍按各音最小占宽之和定宽，拍起点仍锚在主音数字位；拍内先给每个音最小占宽，
           * 余量再按时值分。不做整段重分配（那会因后续锚点拍起点不动而 abort）。
           */
          if (config.noteSpaceLayout !== 'duration') {
            for (const inf of info) {
              if (!mixDottedBeats.has(inf.g)) continue
              const start = inf.natStart
              const targetEnd = Math.min(xContent1, Math.max(inf.natStart + inf.minSum, xOf(inf.g + 1)))
              const beatW = Math.max(0, targetEnd - start)
              const leftover = Math.max(0, beatW - inf.minSum)
              const sumDur = inf.arr.reduce((s, n) => s + n.dur, 0)
              let c = start
              for (const n of inf.arr) {
                const w = n.minW + (sumDur > 1e-9 ? (leftover * n.dur) / sumDur : 0)
                bzSlotX.set(n.seq, { x0: c, x1: c + w })
                c += w
              }
            }
          }
          const lastNaturalEnd = Math.min(
            xContent1,
            xContent0 + (beatToXEndOf(envStart + segNaturalTotalBeat) - segNaturalXStart) * segScale,
          )
          const lastNaturalW = lastNaturalEnd - lastInfo.natStart
          if (
            lastNaturalW + 1e-6 < lastInfo.minSum &&
            lastInfo.natStart + lastInfo.minSum <= xContent1 + 1e-6 &&
            info.slice(0, -1).every((x) => x.naturalW + 1e-6 >= x.minSum)
          ) {
            const lastStart = lastInfo.natStart
            let cur = lastStart
            for (const n of lastInfo.arr) {
              bzSlotX.set(n.seq, { x0: cur, x1: cur + n.minW })
              cur += n.minW
            }
          } else
          if (config.noteSpaceLayout === 'duration' && (naturalOverflow || info.some((x) => x.naturalW + 1e-6 < x.minSum || x.anyNarrow)) && slack >= -0.01 && sumNat > 1e-6) {
            const weights = info.map((x) => Math.max(0, x.naturalW - x.minSum))
            const wsum = weights.reduce((a, b) => a + b, 0)
            const widths = info.map((x, i) => x.minSum + (wsum > 1e-9 ? (slack * weights[i]) / wsum : (slack * x.naturalW) / sumNat))
            const starts: number[] = []
            let ok = true
            let cur = xContent0
            for (let i = 0; i < info.length; i++) {
              const inf = info[i]
              const st = i === 0 ? xContent0 : inf.anchored ? inf.natStart : cur
              if (inf.anchored && Math.abs(st - inf.natStart) > 0.01) { ok = false; break }
              starts.push(st)
              cur = st + widths[i]
            }
            if (ok && Math.abs(cur - xContent1) <= 0.75) {
              for (let i = 0; i < info.length; i++) {
                const inf = info[i]
                const start = starts[i]
                const end = i + 1 < info.length ? starts[i + 1] : xContent1
                const leftover = end - start - inf.minSum
                if (leftover < -0.01) { ok = false; break }
                const sumDur = inf.arr.reduce((s, n) => s + n.dur, 0)
                let c = start
                for (const n of inf.arr) {
                  const w = n.minW + (sumDur > 1e-9 ? (leftover * n.dur) / sumDur : 0)
                  bzSlotX.set(n.seq, { x0: c, x1: c + w })
                  c += w
                }
              }
              if (!ok) bzSlotX.clear()
            }
          }
        }
      }
      for (const t of seg.tokens) {
        if (t.kind === 'barline' || t.kind === 'bracket') continue
        if (!isDurational(t)) continue
        const seq = durSeq++
        const dur = tokenDuration(t)
        const beatAt = beat
        const isLastInSeg = beatAt + dur >= segNaturalTotalBeat - 1e-9
        // bx0/bx1 = 拍位映射（替谱层 segScale 恒为 1 ⇒ **逐拍与主旋律对齐**）
        // adj656：替谱层改用"锚点 + 拍格内均匀"映射（见 `beatToXTp`——修"替谱音继承主旋律宽窄⇒过密重叠"）
        const mapX = isTp ? beatToXTp : beatToX
        const mapXEnd = isTp ? beatToXTp : beatToXEndOf
        let bx0 = xContent0 + (mapX(envStart + beatAt) - segNaturalXStart) * segScale
        // adj433：末音的右缘取"覆盖到的最后那个音的**结束**"（`beatToXEndOf`），与包络终点同口径
        const naturalX1 = isTp ? mapXEnd(envStart + beatAt + dur) : isLastInSeg ? beatToXEndOf(envStart + beatAt + dur) : beatToX(envStart + beatAt + dur)
        let bx1 = xContent0 + (naturalX1 - segNaturalXStart) * segScale
        /**
         * adj905v：**撤销 adj705 的"末音相位夹紧"**（用户裁定 ① 之后它既多余、又相冲）。
         *
         * adj705 当年要解决的是"段内按**本音块宽均分**摊拍、主旋律按**它自己的拍段**摊"
         * ⇒ 只能给**末音**按"主旋律那一段的相位"重算右缘，好让两层增时线落同一列
         * （用户报 `1-` 的 `-` 画在 169.3 vs 主旋律 174.4）。
         *
         * 现在**普通音与末音走同一套格列映射**（`beatToX` → 主旋律 `segments[]`）：段内每个音的
         * 左右缘都落在主旋律的**格**上 ⇒ "增时线对齐"是这套映射的**推论**，不需要另算。
         * 而那条夹紧用的是"线性相位 × 包络跨度"（与格不同源），实测会把末音**切短**：
         * `{bz 8 &zkh 2'/ 3'/ } 6, -` 的 `3'/`（0.5 拍）本应到格右缘 `304.3`，夹紧后只到 `294.5`
         * ⇒ 段层占宽比包络跨度少 `9.8px`（`Y3` 因此红灯）。
         */
        // 右缘钳制（替谱层钳到**小节线**，不与尾括号挤）
        bx1 = Math.min(bx1, noteClampRight)
        const tpSlot = tpSlotX.get(seq)
        if (tpSlot) {
          bx0 = tpSlot.x0
          bx1 = tpSlot.x1
        }
        const bzSlot = bzSlotX.get(seq)
        if (bzSlot) {
          bx0 = bzSlot.x0
          bx1 = bzSlot.x1
        }
        beat += dur
        /**
         * adj629i/k：**段内的音一个都不能丢**——挤到 0 宽时给最小占宽，而不是 `continue` 掉。
         *
         * 旧行为（bz/dsb）是"挤不下就跳过"，于是段内**最后的音静默消失**（用户报
         * 「伴奏最后面的 `5/` 没有显示出来」；替谱那边则表现为"那一拍完全无声"）。
         * 排版上宁可让它略微压到尾部预留区，也不能把用户写的音弄丢。
         */
        if (bx1 <= bx0 + 0.5) {
          bx1 = Math.min(Math.max(bx0 + Math.max(2, ns * 0.5), bx1), Math.max(bx0 + 2, noteClampRight))
        }
        /**
         * adj1361（用户报 `追光者` 的 tp `#5` 升调号压住前一个 `6`）：
         * 段层音符此前把拍格左缘 `bx0` 直接当数字位，变音角标画在数字左侧（`accidentalPenDx`），
         * 角标墨迹就落到拍格之外、压住前音。主旋律的 `placeNoteAt` 有 `leftInkTime`/`leadInk`
         * 预留；段层必须同口径：**非锚点音在拍格内右移 `ownLead`**，让角标墨迹左缘落回 `bx0`。
         *
         * 锚点音（与主旋律同拍）数字位置不能动；其角标向左伸出，这里把最左墨迹写进
         * `inkLeftX`。现有 72 份语料没有“锚点段层变音”样本；若以后出现，须在
         * `tpSlotX`/`bzSlotX` 的前一组终点预留 `ownLead`（本轮未改锚点口径）。
         * 宽的来源仍是 `noteExtraW`（`minW` 已包含），这里不新增占宽，也不事后夹紧。
         */
        const ownLead =
          t.kind === 'note'
            ? (t.accidental ? accidentalBodyW(ns, t.accidental) : 0) + graceInlineW(t, ns) + slideWOf(t, ns)
            : 0
        const anchoredToMain = mainXAtBeat(envStart + beatAt) !== null
        /**
         * adj1361 批 7（宽字体墨迹回灌）：段层拍格左缘 `bx0` 仍是槽左缘，数字锚点整体右移实测左伸
         * `dLead`（无实测=0，旧位置零变化）——与主旋律 `digitLeft = blockX + 左伸 + lead` 同口径，
         * 段层墨迹左缘落回槽左缘，不再压住前一个段内音/括号。`w` 仍按槽左缘起算（占位块宽）。
         */
        const dLead = inkDigitLead(ns)
        const slotX = anchoredToMain || ownLead <= 0 ? bx0 : bx0 + ownLead
        const digitX = slotX + dLead
        const noteInkLeftX =
          ownLead > 0 ? Math.min(slotX, digitX - ownLead) : dLead > 0 ? slotX : undefined
        // 覆盖坐标（播放用）：锚点 = 覆盖「段内该拍」的主旋律音
        /**
         * adj629c（用户报「演奏时第一个 6, 跳到第一次重复里的 6,，像跳音」）：
         * 替谱音的**播放时刻**由 `(barIndex, beatPos)` 决定（见 `sequence.ts` 的 `atMs`）。
         * 段内拍位若落在**主旋律跨度之外**（段比该行剩余音符长、或跨到下一行），`anchorOf` 会返回 null，
         * 旧的兜底 `barIndex = 0` 直接把音符时间算到**曲首第一遍** ⇒ 听感就是"跳回第一遍 / 跳音"。
         * 现在的兜底：沿用**上一个已解析锚点**外推（时间仍落在本段所在的小节区间内）；
         * 一个锚点都没有（段超出本组所有音符）时才退回包络起点音符。
         */
        const anc: { note: PlacedToken; spanStart: number } | null =
          anchorOf(envStart + beatAt) ?? lastAnc ?? anchorOf(envStart)
        if (anc) lastAnc = anc
        const playBarIndex = anc ? anc.note.barIndex : 0
        const playMeasureIndex = anc ? anc.note.measureIndex : 0
        /**
         * adj629k（用户报「替谱演奏完，第三拍的 1 没演奏到」）：
         * 拍位**不能用 `r1` 圆到 1 位小数**——`1.25 → 1.3`、`0.75 → 0.8` 会让替谱末音的时间区间
         * 越过它的真实终点（`1.3 + 0.75 = 2.05 > 2.0`），把**紧接其后**、起点正好落在 2.0 的
         * 主旋律音（第 3 拍的 `1-`）也算进覆盖区间里静音掉。这里只做 1e-6 级的去抖。
         */
        const playBeatPos = anc
          ? rb6(anc.note.beatPos + (envStart + beatAt - anc.spanStart))
          : rb6(beatAt)
        // 拍段：音符块 + 每条增时线 + 附点，按各分量的实际 x 位置给出
        const sp = splitNoteDur(t)
        const w = Math.max(0, bx1 - slotX)
        const bodyDur = sp.noteDur
        const augTotal = sp.augCount * sp.augDur
        const dotTotal = sp.dotDur
        const total = bodyDur + augTotal + dotTotal
        const segList: { x: number; perBeat: number; beats: number; el?: 'note' | 'aug' | 'dot' }[] = []
        if (total > 0) {
          /**
           * adj905j（用户口径）：**段层音符的"内部"每拍边界也要走拍位栅格**。
           *
           * 用户原话：「**插间隙的只针对多声部/伴奏的情况，单声部不在内**，因为多声部/伴奏本就
           * 考虑到以**最小本体占宽**来计算可用留空（即间隙）了，这个间隙就是为了填充在
           * 音符块之间以**保证同时值点的音符块左边界对齐**，只是**这一块内容之间没做到/做好**」。
           *
           * 改法：内部各分量（音符块 / 每条增时线 / 附点）的 x 一律用**与 `bx0`/`bx1` 同一套**
           * 的拍位映射 `gridX()` 求出，不再"按渲染宽 `w` 等比切分"——
           * 等比切分让内部边界落在 `w` 的比例点上，而"同时值点"的 x 由 `mapX` 决定，
           * 两者不等 ⇒ 内部各拍的左边界对不齐（段层与主旋律、段层自身都对齐不了）。
           *
           * ⚠ **只动段层这一处**：单声部的音符内部布局（`layout/index.ts:2383` 一带）**不动** ——
           * 用户明确"单声部不在内"。
           */
          const gridX = (beatAbs: number): number =>
            xContent0 + (mapX(beatAbs) - segNaturalXStart) * segScale
          /**
           * adj982（**用户截图实报**）：替谱段 `{tp …}` 里**附点偏靠右、贴上 `&ykh` 右括号**。
           *
           * 根因：下面给各分量取 x 时**一律走拍位栅格** `gridX(该分量的拍位)` —— 附点那 0.5 拍
           * 落在数字之后、被段层的拉伸推开，于是离数字越来越远，最后顶到右括号上 ✗。
           *
           * 口径：**附点属于数字**，必须贴紧数字右缘 —— 与主旋律同一个间隙
           * `DOT_AFTER_DIGIT_GAP`（主旋律见上面 `space.hasDot` 那一段）。
           * 其余分量（增时线）照旧走栅格：它们本来就该落在各自的拍位上。
           * ⚠ 只改**附点**这一种分量，`bx0`/`bx1` 与段层对齐口径**一点不动**
           * （段层与主旋律的同拍左缘对齐是 `adj435`/AL1/O4 那条铁律）。
           */
          const dotW982 = dotBodyW(ns) * Math.max(1, t.dots)
          let dotHugX982 = digitX + digitSlotW(ns) - dLead + DOT_AFTER_DIGIT_GAP(ns) + dotW982 / 2
          /*
           * adj1361（用户 2026-12-30 口径）：段层同理——音符较密、附点右侧余量小于左侧时，
           * 附点在「数字墨迹右缘」与「段内容右缘 bx1」之间居中，避免固定间距把附点顶到后一项。
           */
          const ndr982 = digitX + digitSlotW(ns) - dLead
          // 空间优先替谱是紧凑排：附点槽宽已按“数字→附点 + 附点”预留，固定贴数字（用户 adj982 口径）；
          // 只有时值优先的拉伸/密拍才进入“余量不足时居中”。
          if (!(isTp && compactTp) && bx1 - (dotHugX982 + dotW982 / 2) < dotHugX982 - dotW982 / 2 - ndr982) {
            // 居中不能吃掉左侧最小墨迹间隙：以「数字右缘 + INK_GAP + 半附点」为下限。
            dotHugX982 = Math.max(ndr982 + INK_GAP + dotW982 / 2, (ndr982 + bx1) / 2)
          }
          const parts: { beats: number; el: 'note' | 'aug' | 'dot'; hugX?: number; hugW?: number }[] = [
            { beats: bodyDur, el: 'note' },
          ]
          for (let a = 0; a < sp.augCount; a++) parts.push({ beats: sp.augDur, el: 'aug' })
          if (sp.dotDur > 0) parts.push({ beats: sp.dotDur, el: 'dot', hugX: dotHugX982, hugW: dotW982 })
          let off = 0
          for (let pi = 0; pi < parts.length; pi++) {
            const pt = parts[pi]
            const isLast = pi === parts.length - 1
            // 首分量用块左缘 `bx0`；其余用拍位栅格。末分量右缘仍取 `bx1`（它可能被钳到段内容右界）
            const xsRaw = pi === 0 ? bx0 : pt.hugX !== undefined ? pt.hugX : gridX(envStart + beatAt + off)
            const xeRaw =
              pt.hugW !== undefined ? xsRaw + pt.hugW : isLast ? bx1 : gridX(envStart + beatAt + off + pt.beats)
            // 映射在段内容之外时会越界/反序 ⇒ 钳回 [bx0, bx1] 且保证非递减
            const xs = Math.min(Math.max(xsRaw, bx0), bx1)
            const xe = Math.min(Math.max(xeRaw, xs), bx1)
            segList.push({
              x: r1(xs),
              perBeat: r1((xe - xs) / Math.max(pt.beats, 1e-6)),
              beats: pt.beats,
              el: pt.el,
            })
            off += pt.beats
          }
        }
        page.notes.push({
          id: { page: row.page, voice: group.music.voice, group: gi, index: idBase + seq },
          token: t,
          x: r1(digitX),
          y: r1(yUpper),
          width: r1(w),
          rightX: r1(bx1),
          ...(noteInkLeftX !== undefined ? { inkLeftX: r1(noteInkLeftX) } : {}),
          ...(t.kind === 'note' && t.accidental ? { accidentalGeo: accidentalGeometry(ns, t.accidental) } : {}),
          duration: dur,
          beatPos: playBeatPos,
          barIndex: playBarIndex,
          measureIndex: playMeasureIndex,
          segments: segList,
          audioPitch: isPlayableNote(t)
            ? pitchToName(t.pitch, t.octaveShift, t.accidental, segKeys[playBarIndex] ?? keySemitone)
            : null,
          playable: isPlayableNote(t),
          segment: { type: seg.type, layer: 'upper', ...(seg.pass !== undefined ? { pass: seg.pass } : {}) },
          // adj689：记下所属视觉行的行顶——段层是"叠加后处理"，按行对齐歌词/推移都要靠它反查
          parentY: r1(row.y),
          // bz：段内容 = 伴奏声部；
          // adj722（用户口径翻转）：**dsb 段内容 = 副声部（`second`）**——包络外的主旋律才是主声部
          // （演奏音色/色块随单声部）。**显示不变**：dsb 仍是两行、与单声部居中对齐。
          // adj629 tp：替谱段 = **该遍的主旋律本体**（音色/力度与主旋律一致，色块同色）
          playVoice: isTp ? 'main' : isDsb ? 'second' : 'accomp',
          // adj629b：段层**纵向压扁到 2/3**（字号不变；渲染端以本音基线为不动点做 scale(1,k)）
          layerScale: segYScale,
        })
        // 段内音符顺序表（连音线配对用）+ 替谱层的墨迹右缘（括号贴它）
        segNoteOrder.push({ tok: t, note: page.notes[page.notes.length - 1] })
        if (isTp) tpInkEnd = r1(digitX + inkWOf(t, ns))
      }

      /**
       * adj675：替谱段的歌词对齐改成**整组一次算**（见本函数末尾的"替谱段歌词对齐"那段 +
       * `spliceTpNotes` 的注释）——原来这里"逐段把字挪到替谱音上"的口径已废弃：
       * 它按"替谱有几个音就占几个槽位"排，替谱音数与它替换掉的主旋律音数不等时会**多吃槽位**，
       * 把本该落在主旋律音上的字抢走、让那个音空着（用户 2026-10-15 实报的那处错位）。
       */

      // ---- adj629b：段内连音线（`( … )`）----
      // 段内音符自成一组（不参与主旋律的 `gNote` 计数），因此主旋律那套配对看不到它们：
      // 这里按段内源码顺序 LIFO 配对，并用**段层自己的字号**算弧线位置（紧贴段内音符上方）。
      {
        const s2 = noteScaleOf(ns)
        const halfDig2 = halfDigitW(ns)
        const stack: { start: number; plus: number; minus: number }[] = []
        let lastIdx = -1
        const pairs: { a: number; b: number; plus: number; minus: number }[] = []
        for (const t of seg.tokens) {
          if (isDurational(t)) {
            const k = segNoteOrder.findIndex((e) => e.tok === t)
            if (k >= 0) {
              for (const st of stack) if (st.start < 0) st.start = k
              lastIdx = k
            }
            continue
          }
          if (t.kind !== 'slur') continue
          if (t.dir === 'open') stack.push({ start: -1, plus: t.plus ?? 0, minus: t.minus ?? 0 })
          else {
            const st = stack.pop()
            if (st && st.start >= 0 && lastIdx > st.start) pairs.push({ a: st.start, b: lastIdx, plus: st.plus, minus: st.minus })
          }
        }
        for (const pr of pairs) {
          const na = segNoteOrder[pr.a]?.note
          const nb = segNoteOrder[pr.b]?.note
          if (!na || !nb) continue
          const hi = Math.max(
            0,
            ...segNoteOrder.slice(pr.a, pr.b + 1).map((e) => (e.tok.kind === 'note' && e.tok.octaveShift > 0 ? e.tok.octaveShift : 0)),
          )
          const topY = hi > 0 ? octaveTopY(na.y, hi, ns) : na.y - ns * DIGIT_HEIGHT_RATIO
          const ySlur = topY - LAYER_GAP * s2 - (SLUR_W * s2) / 2 - (pr.plus - pr.minus) * VOLTA_RAISE
          page.slurs.push({
            x1: r1(na.x + halfDig2 + s2),
            x2: r1(nb.x + halfDig2 - s2),
            y: r1(ySlur),
            depth: 0,
            style: config.lianyinxian_type === 2 ? 'flat' : 'arc',
            layerScale: segYScale, // 弧线随整层纵向压扁
            layerBase: r1(na.y),
          })
        }
      }

      // ---- 段层圆括号：统一走文本括号字形（`renderBracket`），与数字同高、基线对齐 ----
      // 纵向：`renderBracket` 以 yTop 为**字形中心**（dominant-baseline=central），
      //       而数字中心 = 基线 − 0.4×字号（DIGIT_HEIGHT_RATIO=0.8 的一半）——
      //       此前传的是 基线 − 0.7×字号，括号比数字**高了 0.3×字号（≈4px）**（用户报「垂直位置」）。
      // 横向：位置由上面的 `leftSlots/rightSlots` 槽位给出（与相邻音符留间距、且都在小节线内侧）。
      // adj629b（用户要求）：段层字号缩到 2/3；**替谱层的右括号改贴"最后一个音的墨迹右缘"**——
      //   原来按包络拍位映射取右端，末音是长音（附点/增时线）时括号会飘到小节线附近（用户截图）。
      const yBracket = yUpper - ns * 0.4
      {
        const lslot = leftSlots.find((s) => s.kind === 'bracket')
        if (lslot) {
          if (segBrackets.length > 0) {
            let lx = lslot.x + lslot.w
            for (let i = leadBrackets.length - 1; i >= 0; i--) {
              const bt = leadBrackets[i]
              const bw = markBodyW(bt.code, ns)
              lx -= bw
              page.brackets.push({ code: bt.code, dir: bt.dir, x: r1(lx + bw / 2), yTop: r1(yBracket), width: r1(bw), voice: group.music.voice, group: gi, layerScale: segYScale, layerBase: r1(yUpper) })
            }
          } else {
            /**
             * adj657：替谱层的左括号也按**首音的墨迹**定位（与右括号"末音墨迹右缘 + gapB"对称）。
             *
             * 槽位给的是"音符块左缘"，而数字在块内居中 ⇒ 按槽位画的左括号实际离数字
             * 多了半个内边距（实测 +12.2px），右括号只有 gapB（+6.6px）——用户看到的就是
             * "&zkh 与音符间距过大、&ykh 过小"。两个都以**墨迹**为准就对称了。
             *
             * adj664（用户要求「替谱的 `(` 间距还比较大，可以再缩小」）：左括号在**视觉**上仍比右侧松
             * ——因为 `lfirst.x` 是"音符块左缘"、数字墨迹还往右缩了一段（块内居中留白），
             * 而右括号的基准是**墨迹右缘**（已经在墨迹上）。所以左侧取**半个间距**，
             * 让"括号字形内缘 → 数字墨迹"的观感与右侧一致。
             */
            const lfirst = segNoteOrder[0]?.note
            const gapL = isTp ? TP_BRACKET_GAP(ns) * 0.5 : gapB
            const lx = isTp && lfirst ? Math.max(lfirst.x - gapL - lslot.w, 0) : lslot.x
            page.brackets.push({ code: 'zkh', dir: 'open', x: r1(lx + lslot.w / 2), yTop: r1(yBracket), width: r1(lslot.w), voice: group.music.voice, group: gi, layerScale: segYScale, layerBase: r1(yUpper) })
          }
        }
        const rslot = rightSlots.find((s) => s.kind === 'bracket')
        if (rslot) {
          if (segBrackets.length > 0) {
            let rx = rslot.x
            for (const bt of tailBrackets) {
              const bw = markBodyW(bt.code, ns)
              page.brackets.push({ code: bt.code, dir: bt.dir, x: r1(rx + bw / 2), yTop: r1(yBracket), width: r1(bw), voice: group.music.voice, group: gi, layerScale: segYScale, layerBase: r1(yUpper) })
              rx += bw
            }
          } else {
            /**
             * 替谱层：右括号贴最后一个音的**墨迹右缘**（`tpInkEnd`），其余段型保持原有槽位。
             *
             * adj657（用户报「替谱的 `&zkh` 与音符间距过大、`&ykh` 与音符间距过小」）：
             * 原来是 `min(槽位, 墨迹右缘 + gapB)` —— 槽位被"小节线内侧"钳住时这个 `min` 只会把括号
             * **往左拉**，替谱末音又常正好顶到小节线 ⇒ 右括号被压进末音里（用户谱面实测 **−6.2px**）。
             *
             * adj661（用户再报「特别是最后一个 `&ykh`」）：上一版又用 `row.right − 括号宽` 兜底，
             * 而替谱行常排到行右缘 ⇒ 兜底把括号压到**只剩 0.2px**（用户截图里 `71)` 贴在一起）。
             *
             * adj662（用户口径）：「`&ykh` **可以扩到小节线位置**，但**超过边距线就不合适了**」——
             * 所以兜底改成**页面边距线**（`page.width − margin_right`）而不是"行右缘"：
             * 括号可以越过小节线/行右缘，但绝不越出页面的内容区右边界。
             */
            const marginRightX = (pages[row.page]?.width ?? 0) - config.margin_right
            // −0.1：给 `r1()` 的取整留一点余量，保证**四舍五入后也不会越过边距线**
            const rx =
              isTp && tpInkEnd !== null ? Math.min(tpInkEnd + gapB, marginRightX - rslot.w - 0.1) : rslot.x
            page.brackets.push({ code: 'ykh', dir: 'close', x: r1(rx + rslot.w / 2), yTop: r1(yBracket), width: r1(rslot.w), voice: group.music.voice, group: gi, layerScale: segYScale, layerBase: r1(yUpper) })
          }
        }
      }

      // ---- 段内小节线：用**主旋律小节线锚点**映射（与主旋律 `|` 精确对齐） ----
      for (const bb of seg.barBeats) {
        const bx = beatToBarX(envStart + bb)
        if (bx < x0 - 1e-6 || bx > x1 + 1e-6) continue
        page.barlines.push({
          id: { page: row.page, voice: group.music.voice, group: gi, index: barIdBase + barSeq++ },
          type: '|',
          x: r1(bx),
          yTop: r1(yUpper - ns * 0.9),
          yBottom: r1(yUpper + ns * 0.35),
          width: 0,
          segment: { type: seg.type, layer: 'upper' },
          layerScale: segYScale, // adj629b：段层小节线随整层纵向压扁
          layerBase: r1(yUpper),
        })
      }

      // ---- 段层括弧 ----
      /**
       * adj685/adj686（用户口径「大括号的对齐**以墨迹的居中**」+「大括号的高度**从多声部的
       * 第一声部上沿到最后一声部的下沿**」）：上下端取**该段自己的音符墨迹**，不按字号倍数硬算：
       *  · 上端 = 该段**段层（上层）**音符的墨迹顶（数字顶 / 高八度点顶）最小值 − pad；
       *  · 下端 = 该段**下层（包络内主旋律）**音符的墨迹底（减时线层底 / 低八度点底 / 数字底）
       *    最大值 + pad。实测旧写法下端比"下层减时线层底"深 7.3px，上下留白不对称，
       *    而且**比歌词行还深**（歌词顶 199.6 < 下层墨迹底 204.6 ⇒ 曲词重叠，用户第三张图）。
       * `yTop`/`yBottom`/`yBottomLower` **保持原口径不动**——它们还被**声部色块**、曲部虚线、
       * 方框小节序号消费，改了会连带把色块拉成上下不等高（实测差 4.25px）。
       */
      if (!page.segmentBrackets) page.segmentBrackets = []
      const lowerBaseline = row.y + dy / 2
      /**
       * adj695（用户口径）：「大括号的高度范围，**上至第一声部音符上沿，下至最后声部音符的下沿**」。
       *
       * 所以留白取 **0**——括号的墨迹端点**正好落在**两声部的墨迹上下沿上，
       * 不再各留 `0.35×字号`（那是上一轮的口径，实测上下各多出 3~8px、用户否掉）。
       */
      const bracePadY = 0
      let inkT = yUpper - ns * DIGIT_HEIGHT_RATIO
      /**
       * adj691（用户报「大括号高度应从第一声部上沿到最后一声部下沿止」）：
       * 下端初值 = **下层声部数字的墨迹底**，必须与全项目其它地方**同一把尺子**
       * （`digitBottomY` = 基线 + `DIGIT_BOTTOM × s`）。
       *
       * ⚠️ 这里踩过一个坑：原先写的是 `lowerBaseline + ns × DIGIT_BOTTOM`，
       * 而 `DIGIT_BOTTOM = 2` 是**像素常量**（`digitBottomY` 里是 `2 × s`，s = ns/18）。
       * 两者相差 `ns × 2 × (1 − 1/18) ≈ 1.89 × ns`（13 号字 ≈ 24.6px）
       * ⇒ 括号下端比"最后一个声部的下沿"多探出十几像素、一直伸到歌词行里。
       */
      let inkB = digitBottomY(lowerBaseline, ns)
      for (const t of seg.tokens) {
        if (!isDurational(t)) continue
        const oct = t.kind === 'note' ? t.octaveShift : 0
        if (oct > 0) inkT = Math.min(inkT, octaveDotY(yUpper, oct - 1, ns) - DOT_R * noteScaleOf(ns))
      }
      for (const e of braceLowerTokens) {
        if (!isDurational(e)) continue
        const dc = e.kind === 'note' ? (e.diminishCount ?? 0) : 0
        const oct = e.kind === 'note' ? e.octaveShift : 0
        // 同上：数字底一律用 `digitBottomY`（`DIGIT_BOTTOM` 是像素常量，不能乘 ns）
        let bot = dc > 0 ? beamBottomY(lowerBaseline, dc, ns) : digitBottomY(lowerBaseline, ns)
        if (oct < 0) bot = Math.max(bot, lowDotY(lowerBaseline, -oct - 1, dc, ns) + DOT_R * noteScaleOf(ns))
        inkB = Math.max(inkB, bot)
      }
      page.segmentBrackets.push({
        type: seg.type,
        x1: r1(braceLeftInk ?? braceLeftX ?? x0),
        x2: r1(braceRightInk ?? braceRightX ?? x1),
        inkW: isDsb ? r1(braceInkW) : undefined,
        yTop: r1(yUpper - ns * 1.15),
        yBottom: r1(yUpper + ns * 0.4),
        // dsb：下层声部（包络内主旋律）**下沿**——供渲染画跨两层的大花括号
        yBottomLower: isDsb ? r1(lowerBaseline + ns * 0.3) : undefined,
        // adj722：段内容层（视觉上排）**基线**——色块上下界要按"两排真实中线"切，
        // 由 `rowSlides`/`parentY` 反推会偏 3.3px（见 `PlacedSegmentBracket.yUpper` 的说明）
        yUpper: isDsb ? r1(yUpper) : undefined,
        // adj685/686：大括号**自己的**墨迹端点（上下对称留白，不复用上面几个"块级"字段）
        braceTop: r1(inkT - bracePadY),
        braceBottom: isDsb ? r1(inkB + bracePadY) : undefined,
        // adj707：让位区间的**可用宽**（供 smoke 按墨迹口径判定；可用宽 < w 时只能贴一侧）
        availL: r1(Math.max(0, (braceLeftInk ?? x0) - leftLimitDump)),
        availR: r1(Math.max(0, rightLimitDump - (braceRightInk !== null ? braceRightInk + braceInkW : x1))),
        // adj442（用户规则）：色块占宽边界——**bz 以前后小节线为界、dsb 以大括号为界**
        //  - dsb：取两括号的**内缘**（左 `{` 的右缘 / 右 `}` 的左缘）——色块严格落在括号之间
        //  - bz：包络两端的主旋律**小节线**（`barAtStart`/`barAtEnd`；缺锚点时退回内容区边界）
        blockLeft: r1(isDsb && braceLeftInk !== null ? braceLeftInk + braceInkW : isDsb ? x0 : (barAtStart?.x ?? xContent0)),
        blockRight: r1(isDsb && braceRightInk !== null ? braceRightInk : isDsb ? x1 : (barAtEnd?.x ?? xContent1)),
        voice: group.music.voice,
        group: gi,
      })

      /**
       * adj667（用户报「带跳房子的这段两个声部重叠 / 跳房子 2 的线与多声部音符重叠」）：
       * **把该行的跳房子线抬到段层墨迹顶之上**。
       *
       * 根因：`{dsb … }` 的上层声部基线 = `行基线 − 间距/2`，段层的高八度点/连音线还会再往上，
       * 而跳房子线画在 `小节线顶 − VOLTA_BAR_GAP`（= 行基线 − 21.3）——正好落在上层声部的数字带里。
       * 只写 `barline.voltaYTop`（渲染时优先采用），**不动 `yTop`**：后者同时被曲部虚线 /
       * 行高 / 方框小节序号消费，直接抬会牵动一大片几何。多次段取 min（抬得更高者）。
       */
      if (isDsb) {
        const rowTopY = r1(row.y - 18.4 * noteScaleOf(ns))
        /**
         * adj696（用户口径）：「跳房子线还不够高，应能**自动避开连音线、高八度音等修饰符**」。
         *
         * `inkT` 已含段层的**数字顶 / 高八度点顶**，但段层的**连音线**（`(3// 2// 1//)` 这类）
         * 画在数字上方、弧顶还要再高一个垂度——只按 `inkT` 抬线会让线从弧线里穿过去。
         * 这里把"该段范围内段层连音线的**弧顶**"也算进抬升依据（取整行最靠上者）。
         *
         * adj929：弧顶 = 弦 − **常量**弧顶高（`SLUR_APEX_H`，`slurApexY`）——按**墨迹顶**算，
         * 而不是按"垂度上限"估（估出来的位置会偏高，`V7` 断言与它同源）。
         */
        let inkTWithSlurs = inkT
        for (const sl of page.slurs) {
          if (sl.layerBase === undefined) continue // 只算段层自己的连音线
          /**
           * adj698（用户报「跳房子 3 的线跳到**上一个曲部**了」）：必须按**层基线**筛掉别的行/曲部的段层连音线。
           *
           * 根因：`page.slurs` 是**整页**的段层连音线（多行、多个曲部都在里面），
           * 只按 x 区间判"与本段横向重叠"是不够的——不同曲部的同一列 x 完全相同
           * （实测第二曲部的段 31 段 x=[390.4, 450.2]，把**第一曲部**同样 x 区间的段层连音线
           * `layerBase=166.1`、`y=154.0` 算了进来）⇒ `inkTWithSlurs` 被拉到 144.2，
           * 于是第二曲部的 `voltaYTop` 被写成 142.2（= 上一曲部的行高），线就"跳"上去了。
           *
           * 层基线 = 本段上层声部的基线 `yUpper`；只认 `|layerBase − yUpper| < 1` 的连音线。
           */
          if (Math.abs(sl.layerBase - yUpper) > 1) continue
          if (sl.x2 < x0 - 1 || sl.x1 > x1 + 1) continue // 与本段横向不重叠
          if (sl.below) continue // 画在音符下方的连音线不影响上沿
          /**
           * adj929：用**真·弧顶** `slurApexY(y)`（= 弦 − `SLUR_APEX_H`）。
           *
           * 渲染端 `renderSlur` 画的是 `M x1 y Q mid (y − 2·SLUR_APEX_H) x2 y`，
           * 二次贝塞尔 `B(0.5) = 弦/2 + 控制点/2` ⇒ **弧顶离弦 = 垂度 ÷ 2**。
           * 这里过去写的是 `sl.y − 垂度`（把**控制点偏移**当成了弧顶，多算一倍）——
           * 于是跳房子线比用户口径（「与连音线**顶端**间距 2px」）多抬了 `SLUR_APEX_H`(4.5px)。
           * `adj929` 起弧顶是常量，两端口径同源（`AGENTS` 六之二·4）。
           */
          inkTWithSlurs = Math.min(inkTWithSlurs, slurApexY(sl.y))
        }
        for (const b of page.barlines) {
          if (b.segment || b.id.group !== gi || b.id.voice !== group.music.voice) continue
          if (Math.abs(b.yTop - rowTopY) > 1) continue
          const cur = b.voltaYTop ?? r1(b.yTop - VOLTA_BAR_GAP)
          /**
           * adj699（用户口径）：「跳房子线与**连音线的顶端、高八度点等其它修饰符的墨迹顶端**
           * 间距 **2px** 为宜」——`inkTWithSlurs` 已经是这一行（含段层）最高的墨迹顶
           * （数字顶 / 高八度点顶 / 段层连音线弧顶取最上者），再留固定的 `VOLTA_INK_GAP = 2px`。
           * 旧口径用 `LAYER_GAP × noteScale`（13 号字 ≈ 1.44）且连音线按垂度**上限**估，
           * 既偏紧又可能穿弧线。
           */
          b.voltaYTop = Math.min(cur, r1(inkTWithSlurs - VOLTA_INK_GAP))
        }
      }
    }

    /**
     * ---- adj675：**替谱段（`{tp … }`）的歌词对齐 = 字跟"这一遍的发声音序列"** ----
     *
     * 放在这里（**整组、全部段都放完之后**）而不是段循环里：替谱的音替换掉哪几个主旋律音，
     * 要按**整个歌词行**的替谱一起算（同一行可以有多处 `{tp}`，后面的字整体左/右移的量会累加）。
     * 口径、根因与用户原话见 `spliceTpNotes` 的注释。
     */
    {
      const tpSegs = segs.filter((s) => s.type === 'tp' && s.tpLine !== undefined)
      const lineIdxs = [...new Set(tpSegs.map((s) => s.tpLine as number))].sort((a, b) => a - b)
      for (const lineIdx of lineIdxs) {
        const lineMap = buildLyricMaps(group.lyrics)[lineIdx]
        if (!lineMap || lineMap.size === 0) continue
        const tps = tpSegs
          .filter((s) => s.tpLine === lineIdx)
          .map((s) => {
            const variant = s.tpVariant ?? 0
            const anchor = result.groups[gi]?.lyrics?.[lineIdx]?.variants?.[variant]?.slot
            /** 它替换掉的主旋律音 = 落在它**拍跨度**里的那些音（引擎同一份口径：`mainSpansInRange`） */
            const covered = mainSpansInRange(spans, s.startBeat, s.startBeat + s.beats)
            const coveredSlots = covered.map((sp) => spans.indexOf(sp)).filter((k) => k >= 0)
            const base = tpNoteIndexBase(gi, lineIdx, variant)
            const notes = pages
              .flatMap((p) => p.notes)
              .filter(
                (n) =>
                  n.segment?.type === 'tp' &&
                  n.id.group === gi &&
                  n.id.index >= base &&
                  n.id.index < base + SEG_ID_OPEN_STRIDE,
              )
              .sort((a, b) => a.id.index - b.id.index)
            // 锚点 = 解析期算好的"紧跟 `}` 之后那个字"的槽位（与 `docs/SYNTAX.md` §2.12b 同一口径）；
            // 拿不到就退化为"覆盖区间的第一个槽位"
            const at = anchor !== undefined && anchor >= 0 ? anchor : (coveredSlots[0] ?? 0)
            return { at, covered: coveredSlots.length, notes }
          })
          .sort((a, b) => a.at - b.at)
        if (tps.length === 0) continue
        /** 该遍的**发声音序列**：主旋律音，其中每个替谱段用**它自己的音**替换掉它覆盖的那几个 */
        const stream = spliceTpNotes(
          placed.map((p) => p.note),
          tps,
        )
        const sameNote = (ly: PlacedLyric, n: PlacedToken): boolean =>
          ly.id.page === n.id.page && ly.id.group === n.id.group && ly.id.index === n.id.index
        /**
         * ⚠ 上界是 **`stream.length`**（不是主旋律槽位数）：替谱音数可以**多于**它替换掉的主旋律音数
         * ⇒ 发声音序列比主旋律长，尾部多出来的槽位（歌词行比主旋律音多的那些字）要挂到替谱音上
         * ——`adj658` 的"末尾 `可做` 被丢掉"就是这一条。
         */
        for (let k = 0; k < stream.length; k += 1) {
          const ch = lineMap.get(k)
          if (!ch) continue
          const target = stream[k]
          if (!target) continue
          const src = placed[k]
          const hit = src ? pages[src.page]?.lyrics.find((c) => c.line === lineIdx && sameNote(c, src.note)) : undefined
          const x = r1(target.x + halfDigitW(config.note_size) - config.geci_size / 2)
          if (hit) {
            /**
             * ⚠️ adj675c（用户实报「词的文本对齐了，但**颜色**没对齐」）：字挪到新音上时
             * **必须把它的 `id` 一起换掉**。
             *
             * `PlacedLyric.id` 就是"这个字属于哪个音"——渲染端 `data-cipos` 由它来（`noteposId(lyric.id)`），
             * 点谱面跳源码、光标联动、"哪个字对哪个音"的一切都认它。
             * 只改 `x` 不改 `id` ⇒ 字**画在**替谱音下面、**联动却仍指向**主旋律那个音
             * （实测：第二行的 `曾` 画在替谱末音上、`id` 还指着主旋律那个音 ⇒ 高亮/联动对不上）。
             * y 不动：字始终在它那条歌词行上；`slotW` 跟着新音（歌词缩窄判据用它）。
             */
            hit.x = x
            hit.id = target.id
            hit.slotW = r1(target.width)
            continue
          }
          /**
           * 放置阶段就被丢掉的字（该行槽位比主旋律音多）：补一条挂到目标音上。
           *
           * ⚠️ adj675b（用户实报「第二行的后面漏了一个歌词『双』」）：`y` 必须取**目标音所在那一行**的
           * 歌词 y，而且要**只认本组**——两个坑：
           *  ① **歌词行的 `line` 序号是每个曲部各自从 0 数的** ⇒ 只按 `line` 找会匹配到**别的曲部**的
           *     同号歌词行（实测：真谱里 `双` 被写成 `y=249`，那是上一曲部的行 ⇒ 它"从这一行消失"）；
           *  ② 一行长歌词会**折成多个视觉行**（用户的谱面就是）⇒ 取"本行的第一条"会把补出来的字扔到
           *     上一行去。
           * 所以按「**本组 + 本歌词行 + 在目标音下方最近**」取 y（歌词行总在它上面那行曲部的下方）。
           */
          const pg = pages.find((p) => p.notes.includes(target))
          const yRef = pg?.lyrics
            .filter((c) => c.line === lineIdx && c.id.group === gi && c.y > target.y - 1)
            .sort((a, b) => a.y - b.y)[0]?.y
          if (pg && yRef !== undefined) {
            pg.lyrics.push({ id: target.id, char: ch, x, y: r1(yRef), line: lineIdx, slotW: r1(target.width) })
          }
        }
      }
    }
  }
}

/**
 * adj674（用户选择方案 B）：**所有 `{dsb}` 段都为它的大括号预留横向空间**。
 *
 * 用户口径（adj681/adj686 明确）：段与**左侧元素**（小节线 / 临时节拍符 / 音符）之间的间距
 * = **`2w`**，括号**居中**于其中（前后各 `w/2`）；右侧"类似操作"。⇒ 两侧各预留 `2w`。
 *
 * 做法（**不改任何数字的位置，只加占宽**——与空间优先"数字锚在块左缘"的口径一致）：
 *  · 在**包络内的最后一个主旋律音**上加 `2w`：它的块变宽 ⇒ 包络终点之后的第一个音右移，
 *    而它自己的数字仍在块左缘、墨迹位置一字不动；
 *  · 在**包络首音之前**加同样一份：首音右移，给左括号让位。
 *
 * 返回"按 token 索引的加宽量"（`lead` 加在该音之前、`tail` 加进该音块宽）。
 */
function segmentBracePads(rowTokens: MusicToken[], config: PageConfig): Map<MusicToken, { lead: number; tail: number }> {
  const out = new Map<MusicToken, { lead: number; tail: number }>()
  const ns = config.note_size
  const dsbSegs = computeSegments(rowTokens).filter((s) => s.type === 'dsb')
  if (dsbSegs.length === 0) return out
  const gapOfDsb = config.segmentRowGap?.dsb ?? SEGMENT_ROW_GAP_DEFAULT.dsb
  /** 行内计时 token 及其拍位（段不占拍） */
  const dur: { t: MusicToken; beat: number }[] = []
  {
    let beat = 0
    for (const t of rowTokens) {
      if (t.kind === 'segment') continue
      if (!isDurational(t)) continue
      dur.push({ t, beat })
      beat += tokenDurationOf(t)
    }
  }
  const add = (tok: MusicToken, key: 'lead' | 'tail', v: number) => {
    const cur = out.get(tok) ?? { lead: 0, tail: 0 }
    cur[key] = Math.max(cur[key], v)
    out.set(tok, cur)
  }
  for (const sg of dsbSegs) {
    // 括号理想宽：与 placeSegmentOverlays 同一套算式（层高 → 宽度），净距各 w/2 ⇒ 每侧 1.5w
    const dy = Math.max(gapOfDsb, segmentMinGap(sg, rowTokens, ns, SEGMENT_LAYER_CLEARANCE))
    const idealW = Math.max(SEGMENT_BRACE_MIN_W, (dy + ns * 1.45) * SEGMENT_BRACE_ASPECT)
    const envEnd = sg.startBeat + sg.beats
    let last: MusicToken | null = null
    for (const e of dur) {
      if (e.beat < envEnd - 1e-9) last = e.t
      else break
    }
    /**
     * 预留量：**两侧各 `3w`**（= 用户口径的让位区间 `2w` + 括号自身 `w`）。
     *
     * 为什么不是 `2w`：让位区间指"**括号与邻居之间的墨迹空白**"，括号本身还要占 `w`；
     * 预留 `2w` 时右邻居正好贴在 `rightLimit` 上，右括号的**外侧**只剩下 `~0`，
     * 与"外侧至少半个括号宽"的硬下限冲突（实测 B1：gap 只剩 1.04、外缘几乎贴住后一个音）。
     * 预留 `3w` 后，括号两侧各得 `w/2`（用户要的"居中于 2w 留白中"）；
     * 公式本身对空间不足的情形有硬下限兜底，因此预留偏大只会更宽松、不会压字。
     * 预留计入 `nonDurPad`（行宽守恒）⇒ 会与本行其它需求（`adj629m`：段层更密的拍要撑宽那一拍）
     * 争抢富余，这一取舍待用户定优先级。
     */
    if (last) add(last, 'tail', idealW * 3)
    const first = dur.find((e) => e.beat >= sg.startBeat - 1e-9)
    if (first) add(first.t, 'lead', idealW * 3)
  }
  return out
}

/** adj670/672：token 的拍数（段层行高预算与歌词注释拍位累计共用） */
function tokenDurationOf(t: MusicToken): number {
  if (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') {
    const sp = splitNoteDur(t)
    return sp.noteDur + sp.augCount * sp.augDur + sp.dotDur
  }
  return 0
}

/**
 * adj673（用户要求）：「`"p:4/4" 6--- ||` 小节线后面的**空白过大**，不合理」。
 *
 * 根因：**独占整个小节的多拍长音**（`6---`）只按"自己的最小需求 + 少量富余"拿宽度
 * （实测该 4 拍小节内容区 ~78px，而 `6---` 只占 58.8px），而小节线位置由该小节的**拍宽**决定
 * ⇒ 末尾留下一条比"增时线间距"宽一倍还多的空白（实测 **25.4px** vs 增时线间距 **14.7px**）。
 *
 * 口径：这类音符的**块**撑到"小节内容右界"（后一根小节线内侧），增时线/附点按拍均匀铺开。
 * **不动任何 x、不动小节线、不动行宽** ⇒ 只有"独占小节的长音"的观感变化，其它小节零影响。
 */
function fillWholeBarLongNotes(pages: ScorePage[], config: PageConfig): void {
  const ns = config.note_size
  const barInset = barlineTotalW('|') / 2 + barlinePad(ns)
  for (const page of pages) {
    const bars = page.barlines.filter((b) => !b.segment)
    for (const n of page.notes) {
      if (n.segment) continue
      const t = n.token
      if (t.kind !== 'note' && t.kind !== 'rest') continue
      const sp = splitNoteDur(t)
      // 只处理"多拍"（有增时线或附点）——单拍音的块宽本来就等于拍宽
      if (sp.augCount === 0 && sp.dotDur <= 0) continue
      // 必须**独占**它所在的小节（同曲行同声部同小节同行的其它音符一个都没有）
      const shared = page.notes.some(
        (o) =>
          o !== n &&
          o.id.group === n.id.group &&
          o.id.voice === n.id.voice &&
          o.barIndex === n.barIndex &&
          Math.abs(o.y - n.y) < 0.5,
      )
      if (shared) continue
      // 右侧最近的一根小节线（同一行）
      const rowTop = n.y - 18.4 * noteScaleOf(ns)
      const bar = bars
        .filter(
          (b) => b.id.group === n.id.group && b.id.voice === n.id.voice && Math.abs(b.yTop - rowTop) < 1 && b.x > n.x + 1,
        )
        .sort((a, b) => a.x - b.x)[0]
      if (!bar) continue
      /**
       * adj1361：只填**行末**小节。行内小节的长音后面还有主旋律/段层，撑宽 `segments`
       * 会让段层拍格从原样变成均匀二等分（Y3 的 `6,-` 在行中，曾因此让 Y3/AK3c 红）；
       * 行末小节没有后续内容，撑满只影响观感、不扰动后续对齐。
       */
      const hasLaterBar = bars.some(
        (b) =>
          b.id.group === n.id.group &&
          b.id.voice === n.id.voice &&
          Math.abs(b.yTop - rowTop) < 1 &&
          b.x > bar.x + 0.5,
      )
      if (hasLaterBar) continue
      let right = r1(bar.x - barInset)
      const cur = n.rightX ?? n.x + n.width
      const oldRight = cur
      /**
       * adj1361：整小节长音后面若还跟着 `&ykh/&hx`，填充右界必须止于括号墨迹左缘 − INK_GAP。
       * 之前直接填到小节线内侧，而尾括号是按**填充前**的墨迹右缘落的 ⇒ 长音撑宽后反压括号
       *（语料「赤伶(素)」实测 note 右缘 440.7 与 `ykh` 左缘 440.7 重合）。括号位置不动，
       * 只把长音的填充目标按它让开；小节线本来就在括号右侧，故线位不受影响。
       */
      // 括号的 yTop = 行顶 + 0.7ns，音符 y = 行顶 + 1.1ns ⇒ 两者相差 0.4ns。
      const tailBracket = page.brackets
        .filter(
          (br) =>
            br.voice === n.id.voice &&
            br.group === n.id.group &&
            // adj1361 批 7：括号 yTop 记的是「行顶 + 0.7ns」（比 bar.yTop 低 0.7ns、比音符基线上方 0.4ns），
            // 旧式 `n.y − 0.4ns` 是本式（曾一版误改成与 rowTop 比，差 8px 永远匹配不到）；
            // 实测三寸天堂 br.yTop=233.3、n.y=238.5、ns=13：n.y − br.yTop = 5.2 = 0.4ns。
            Math.abs(n.y - br.yTop - 0.4 * ns) < 2.5 &&
            br.x > n.x,
        )
        .sort((a, b) => a.x - b.x)[0]
      const maxInkRight =
        tailBracket !== undefined ? tailBracket.x - tailBracket.width / 2 - INK_GAP : Number.POSITIVE_INFINITY
      // 原有「音符墨迹右缘 → 小节线」净距已经 ≤ 一个字高（观感正常）就不动，避免无谓地改变既有谱面。
      // adj1361：这里必须拿**净距**（bar.x − cur）和 ns 比，不能拿「填充目标 right − cur」比——
      // 后者已扣掉 barInset，会把 16.2px 的真实净距误判成 11.4px 而跳过填充（W1 实测）。
      // 批 7：有尾括号时括号才是真正的右界约束——小节线净距正常、长音尾部却已压进括号时也要收。
      // adj1361 批 7：无实测（Node/CLI/旧调用）沿用批 6 的旧行为——不做括号阻挡重收、段格起点仍取 n.x、
      // 迭代仍读旧的 noteInkRightX（宽字体回灌只作用于有真字体现测的排版，冒烟默认路径零变化）。
      const inkMetricsOnFill = getInkMetrics() !== undefined
      const curInk = noteTailInkRightX(n, ns) ?? noteInkRightX(n, ns)
      const bracketBlocked = inkMetricsOnFill && tailBracket !== undefined && curInk > maxInkRight + 1e-9
      if (!bracketBlocked && bar.x - cur <= ns + 1e-6) continue
      // 段位重算（与布局放置时**同一套**拆分公式：本体 / 各增时线 / 附点按比例摊开）
      const bodyDur = sp.noteDur
      const augTotal = sp.augCount * sp.augDur
      const total = bodyDur + augTotal + sp.dotDur
      if (total <= 0) continue
      let w = right - n.x
      let segList: { x: number; perBeat: number; beats: number; el?: 'note' | 'aug' | 'dot' }[] = []
      /*
       * adj1361：段层密的拍已经在放置时拿到 `segAddAug` 的补宽（`n.segments` 的每格
       * 宽不再是"时值/总时值"的均分）。行末长音撑满若还按纯时值均分，会把后段补宽
       * 重新摊平——慢品 bar3 `{bz 8 8 8 &zkh 5/ 3/}` 的末拍两 16 分因此只剩 10.2px。
       * 这里以放置后的拍格宽为权重等比放大：既保持附点/增时线原有比例，也保证密拍
       * 的补宽在撑满后只增不减。
       */
      const segs0 = n.segments ?? []
      const segW = (el: 'note' | 'aug' | 'dot'): number =>
        segs0.filter((s) => s.el === el).reduce((sum, s) => sum + s.perBeat * s.beats, 0)
      const bodyW0 = segW('note') || bodyDur
      const dotW0 = segW('dot') || sp.dotDur
      const augSegs0 = segs0.filter((s) => s.el === 'aug')
      const augW0: number[] = []
      for (let a = 0; a < sp.augCount; a++) {
        // 每条增时线各自的宽不能取平均：段层补宽只落在密的那一拍（如末拍 22.4，其余 14）。
        augW0.push(augSegs0[a] ? augSegs0[a].perBeat * augSegs0[a].beats : sp.augDur)
      }
      const oldW0 = bodyW0 + dotW0 + augW0.reduce((sum, v) => sum + v, 0)
      /**
       * adj1361 批 7：段格起点必须与布局放置时同源（`segs0[0].x` = 段左缘 `blockX`），
       * 而不是数字锚点 `n.x` —— 宽字体回灌后 `n.x = blockX + digitLead`（数字左伸 8.5px），
       * 若把段起点挪到 `n.x`，整条增时线链会整体右移 8.5px，末条增时线随之越过紧随的 `&ykh`。
       * 撑宽量按段左缘到 `right` 的整段宽算（`ww + (n.x − segBase)`），`n.width` 仍以 `n.x` 起计。
       */
      const segBase = inkMetricsOnFill ? (segs0[0]?.x ?? n.x) : n.x
      const buildSegs = (ww: number) => {
        const out: { x: number; perBeat: number; beats: number; el?: 'note' | 'aug' | 'dot' }[] = []
        let cx = segBase
        const wSeg = inkMetricsOnFill ? ww + (n.x - segBase) : ww
        const k = oldW0 > 1e-9 ? wSeg / oldW0 : wSeg / total
        const bw = oldW0 > 1e-9 ? bodyW0 * k : (wSeg * bodyDur) / total
        out.push({ x: r1(cx), perBeat: r1(bw / Math.max(bodyDur, 1e-6)), beats: bodyDur, el: 'note' })
        cx += bw
        for (let a = 0; a < sp.augCount; a++) {
          const aw = oldW0 > 1e-9 ? augW0[a] * k : (wSeg * sp.augDur) / total
          out.push({ x: r1(cx), perBeat: r1(aw / Math.max(sp.augDur, 1e-6)), beats: sp.augDur, el: 'aug' })
          cx += aw
        }
        if (sp.dotDur > 0) {
          const dw = oldW0 > 1e-9 ? dotW0 * k : (wSeg * sp.dotDur) / total
          out.push({ x: r1(cx), perBeat: r1(dw / Math.max(sp.dotDur, 1e-6)), beats: sp.dotDur, el: 'dot' })
        }
        return out
      }
      // 尾括号跟着**真实墨迹右缘**（末条增时线 + 数字槽 / 附点圆）走，而不是占宽块 rightX：
      // 长音撑宽后墨迹可能仍停在段内，直接拿 right − n.x 收窄会把 gap 让得过多；
      // 迭代到实测墨迹右缘 ≤ 括号左缘 − INK_GAP 为止（r1 舍入最多差 0.1px，3 次足够收敛）。
      segList = buildSegs(w)
      if (tailBracket !== undefined) {
        n.segments = segList
        /**
         * adj1361 批 7：迭代里必须用**按当前 `n.segments` 重算的尾部墨迹**（`noteTailInkRightX`）——
         * `noteInkRightX` 会直接返回已写好的 `n.inkRightX`（撑宽前的旧值），永远看不出撑宽后
         * 增时线/附点已经越过括号，循环第一次就 break（宽字体语料 bracket↔note 6px 重叠实测）。
         */
        for (let i = 0; i < 6; i++) {
          const tailNow = inkMetricsOnFill ? noteTailInkRightX(n, ns) : undefined
          const inkR = tailNow !== undefined ? tailNow : noteInkRightX(n, ns)
          if (inkR <= maxInkRight + 1e-9) break
          w -= inkR - maxInkRight
          segList = buildSegs(w)
          n.segments = segList
        }
      }
      right = n.x + w
      n.rightX = r1(right)
      n.width = r1(w)
      n.segments = segList
      /**
       * adj1361：长音按整小节撑宽后，墨迹右缘也随之后移；原先锚在旧右缘上的渐强/渐弱
       * 必须同步到新的右缘（adj394 `3<---!` 实测 x2 停在 162.3、音符已到 172.6）。
       */
      for (const d of page.dynamics) {
        if (Math.abs(d.x2 - oldRight) < 0.11) d.x2 = n.rightX
      }
    }
  }
}

/**
 * adj672/adj677/adj678/adj682（用户多轮口径收敛）：
 * 「歌词注释**不占音符位**，因此挤开音符的方式不妥当」+「注释前后的歌词因其音符的位置而位置固定，
 * 因此歌词注释**只能在前后这两个字之间调整**：两字较宽时**靠近后字**，较窄容不下时
 * **上/下移动注释到后字的上/下位置**」+「**不与歌词重叠**」+「**同一个 `C:` 行的歌词
 * 应显示在同一水平线上**，即使是临时多声部也是一样的处理」。
 *
 * 落点规则（严格按上面四条，互不越界）：
 *  ① **不占音符位**：只改注释自己的 `noteX/noteY`，音符与歌词字一个都不动；
 *  ② 右缘**恒**贴后字左缘（差 `LYRIC_COMMENT_GAP`）——这正是"靠近后字"；
 *  ③ 空档放不下 ⇒ **移到后字的上/下位置**（位移 = 两个墨迹盒刚好不叠 + 层距），**不压缩**；
 *     上下都被占（障碍多）时取上方；
 *  ④ 歌词字（含临时多声部里的）永远同一水平线——挪的只有注释。
 * 障碍集含**曲部音符**：上移会够到曲部，不把它算进去就会"从压歌词变成压音符"。
 */
/**
 * adj1324：小节线（尤其是末行按上一行对齐的线）不得落进音符/增时线的墨迹里。
 *
 * 用户口径：**第一优先墨迹不重叠；第二优先才是末行小节线与上一行对齐**。
 * 对齐算法把线拉到参考 x 时，如果那个 x 落在前一音的增时线/附点/后倚音里，
 * 这里把线挪到「前一音右墨迹」与「后一音左墨迹」之间的空档；没有下一音就贴右墨迹之后。
 * 小节序号跟着最近的那根线走。
 */
export function keepBarlinesOutOfInk(pages: ScorePage[], config: PageConfig): void {
  /**
   * 只处理**最后一行**：用户口径针对“末行按上一行对齐”的线。
   * 不碰其它行，避免把正常的行首/行内线位和序号一起推走。
   */
  const page = pages[pages.length - 1]
  if (page === undefined || page.barlines.length === 0) return
  /**
   * 处理最后一页的所有小节线：用户谱可能只有一个 voiceBlock（单声部整页），
   * 不能靠 voiceBlocks 数量判断“有没有上一行”。只在真正压到带尾墨迹时才动线，
   * 且只有被移动的线才更新小节序号。
   */
  const lines = page.barlines
  const old = page.barlines.map((line) => ({ line, oldX: line.x }))
  const moved = new Set<typeof page.barlines[number]>()
  for (const line of lines) {
    const half = Math.max(1, line.width) / 2
    // adj1361：括号（如 `|` 后紧跟的 `&zkh`）也是障碍。原先只按音符找空档，
    // 线被推到「前音右墨迹 + 4px」时正好压进括号墨迹（语料里 9 处 0.2~1px）。
    // 现在把括号当独立墨迹项一起参与选位：线落在「前音右墨迹」与「后一项（音/括号）左墨迹」之间。
    type RowItem = { x: number; left: number; right: number; tail: boolean; bracket: boolean }
    // adj1361（用户 2026-12-30 报《知否知否》小节线钻进临时多声部）：
    // 同一行可能有上下两层声部，上层音符的 y 在线顶之上；按 y 过滤会把它们当空气，
    // 线就被推到两层声部中间。这里改为按**同一组（同一行）**取障碍：上下声部都参与选位。
    const lineGroup = line.id?.group
    // 单测里的最小假页没有 id（只给 y）；真实页一定有 id。
    // 注意 group 是“一条 Q 行”，可能跨多个视觉行；同一视觉行靠 parentY（段层音）或 y 区间（主音）判定。
    const inLineRow = (n: { y: number; parentY?: number }): boolean =>
      n.parentY !== undefined
        ? n.parentY > line.yTop - 2 && n.parentY < line.yBottom + 2
        : n.y > line.yTop - 2 && n.y < line.yBottom + 2
    const rowNotes: RowItem[] = page.notes
      .filter((n) =>
        lineGroup !== undefined && n.id !== undefined
          ? n.id.group === lineGroup && inLineRow(n)
          : n.y > line.yTop - 2 && n.y < line.yBottom + 2,
      )
      .map((n) => {
        const hasTail = n.token.dots > 0 || n.token.augmentCount > 0
        return {
          x: n.x,
          left: n.inkLeftX ?? n.x,
          right: noteInkRightX(n, config.note_size),
          tail: hasTail,
          bracket: false,
        }
      })
    const rowBrackets: RowItem[] = (page.brackets ?? [])
      .filter((b) =>
        lineGroup !== undefined
          ? b.group === lineGroup && b.yTop > line.yTop - 2 && b.yTop < line.yBottom + 2
          : b.yTop > line.yTop - 2 && b.yTop < line.yBottom + 2,
      )
      .map((b) => ({ x: b.x, left: b.x - b.width / 2, right: b.x + b.width / 2, tail: false, bracket: true }))
    const items = [...rowNotes, ...rowBrackets].sort((a, b) => a.x - b.x)
    let prev: RowItem | undefined
    let next: RowItem | undefined
    for (const n of items) {
      if (n.x < line.x - 0.5) {
        prev = n
      } else if (n.x > line.x + 0.5) {
        next = n
        break
      } else {
        if (n.right + half <= line.x) prev = n
        else {
          next = n
          break
        }
      }
    }
    // 留 4px 视觉间隙：线宽和增时线端帽会让“贴着但不交”看起来仍像压住。
    const clear = 4
    const overlaps = prev !== undefined && prev.tail && prev.right + half + clear > line.x
    if (!overlaps) continue
    // 括号与小节线的净距口径是 barlinePad（默认 3.25px），与音符同侧留 4px 视觉间隙
    const clearNext = next === undefined ? 0 : next.bracket ? barlinePad(config.note_size) : clear
    const lo = prev !== undefined ? prev.right + half + clear : config.margin_left
    const hi = next !== undefined ? next.left - half - clearNext : page.width - config.margin_right
    if (next === undefined) line.x = Math.round(lo * 10) / 10
    else if (hi > lo) line.x = Math.round(((lo + hi) / 2) * 10) / 10
    else {
      // 空档放不下完整 4px 时：先保证两侧都不相交（各留 0.2px），再取空档中点；
      // 连这点空间都没有才退回“优先前一音”的旧兜底（此时不可避免会压到后项）。
      const hardLo = prev !== undefined ? prev.right + half + 0.2 : config.margin_left
      const hardHi = next.left - half - 0.2
      line.x =
        hardHi >= hardLo
          ? Math.round(((hardLo + hardHi) / 2) * 10) / 10
          : Math.round(Math.max(lo, Math.min(next.left - half - 0.5, page.width - config.margin_right)) * 10) / 10
    }
    // adj1361：右界按**墨迹右缘**（中心 + 半宽）守，而不是把中心贴到右内容界——
    // 后者会让 `|`/`||` 的右缘越出 0.5~1.5px（胡广生/谪仙/一生所爱/渡口等）。
    line.x = Math.min(
      Math.max(line.x, config.margin_left + half),
      page.width - config.margin_right - half,
    )
    moved.add(line)
  }
  for (const bn of page.barNumbers) {
    let best: { line: number; oldX: number; distance: number } | null = null
    let bestLine: typeof page.barlines[number] | null = null
    for (const p of old) {
      const distance = Math.abs(p.oldX - bn.x)
      if (best === null || distance < best.distance) {
        best = { line: p.line.x, oldX: p.oldX, distance }
        bestLine = p.line
      }
    }
    if (best !== null && bestLine !== null && moved.has(bestLine)) bn.x = best.line
  }
}

/**
 * adj1324：`d:` 的显示锚点 = 后面**第一个可发声元素**。
 * 转调语义仍从下一小节起算（休止符没有音高，听感一致）；但谱面不能把 `转1=D`
 * 挂在小节线上——尤其是下一小节先有休止、或跨行时，用户要求标在那个音符上方。
 */
function anchorKeyChangeLabels(pages: ScorePage[], config: PageConfig): void {
  for (let pi = 0; pi < pages.length; pi++) {
    const page = pages[pi]
    for (const bar of page.barlines) {
      if (!bar.keyChangeLabel) continue
      const playable = page.notes.filter((n) => n.token.kind === 'note')
      const sameRow = playable
        .filter((n) => n.y > bar.yTop - 2 && n.y < bar.yBottom + 2 && n.x > bar.x - 0.5)
        .sort((a, b) => a.x - b.x || a.y - b.y)
      const nextRows = playable
        .filter((n) => n.y > bar.yBottom - 1)
        .sort((a, b) => a.y - b.y || a.x - b.x)
      let note = sameRow[0] ?? nextRows[0]
      if (note === undefined && pi + 1 < pages.length) {
        note = pages[pi + 1].notes
          .filter((n) => n.token.kind === 'note')
          .sort((a, b) => a.y - b.y || a.x - b.x)[0]
      }
      if (note === undefined) continue
      bar.keyChangeAnchorX = r1(note.inkLeftX ?? note.x)
      bar.keyChangeAnchorY = r1(note.y - config.note_size * 1.7)
    }
  }
}

function avoidLyricComments(pages: ScorePage[], config: PageConfig): void {
  const size = config.geci_size
  const cfs = lyricCommentFontSize(size)
  const ss = noteScaleOf(config.note_size)
  /** 上下挪动的位移：字/注释的墨迹盒高分别 `size×1.1` / `cfs×1.1` ⇒ 中心错开 `(size+cfs)×0.55` 才不叠 */
  const shiftY = (size + cfs) * 0.55 + LAYER_GAP * ss
  interface Box {
    x1: number
    x2: number
    y1: number
    y2: number
  }
  /** 字的墨迹宽：汉字 / 全角标点按 1 字宽，拉丁/数字按 0.55 字宽（与 `lyricCommentWidth` 同一把尺子） */
  const charW = (text: string): number =>
    [...text].reduce((a, ch) => a + (/[\u3000-\u303f\uff00-\uffef]|\p{Script=Han}/u.test(ch) ? size : size * 0.55), 0)
  /**
   * 字的墨迹盒：`x1` = 字本体左缘；`x2` 含**后缀标点**（`，。` 等不占音符位、紧跟本字独立渲染，
   * 但**是墨迹**，与注释相撞同样是重叠）。
   *
   * ⚠️ adj700（用户报「`知否，@"女."知否` 里的 `女.` 与前面的歌词重叠」）：
   * 判断"注释左边还有多少空档"时**不能**带上后缀标点——注释只要不压**字本体**即可，
   * 这也正是"注释右缘贴后字左缘"这条既有口径的解。所以碰撞盒含后缀、`left` 单独扣掉后缀。
   */
  const lyricBox = (l: PlacedLyric): Box => {
    const trailW = charW(l.char.trailing ?? '')
    // 后缀标点由渲染端画在 `x + size + 1`（见 render 的 `lyric.char.trailing` 分支），故不再额外 +1
    const w = charW(l.char.text) + trailW
    return { x1: l.x, x2: l.x + w, y1: l.y - size * 0.85, y2: l.y + size * 0.25 }
  }
  /** adj700：字**本体**右缘（不含后缀标点） */
  const bodyRight = (l: PlacedLyric): number => l.x + charW(l.char.text)
  const boxAt = (x: number, y: number, w: number): Box => ({ x1: x, x2: x + w, y1: y - cfs * 0.85, y2: y + cfs * 0.25 })
  for (const page of pages) {
    const boxes: Box[] = page.lyrics.map(lyricBox)
    const ns = config.note_size
    for (const n of page.notes) {
      /**
       * adj706（用户口径：「谱面里的元素**墨迹**不重叠」）：音符的障碍盒必须用**墨迹**宽，
       * 不能用"占宽块"——空间优先给每个音符分配的块**尾部是留白**
       * （例 `3//` 块宽 11.6，数字墨迹只有 8.06），按块算会把可用空档算成 0
       * ⇒ 注释被无谓地推远/上错开。有附点/增时线的音符尾部确有墨迹，才延伸到块右端。
       */
      const sp2 = splitNoteDur(n.token)
      const hasTail = sp2.augCount > 0 || sp2.dotDur > 0
      const tk2 = n.token as { kind: string; pitch?: number }
      const digit2 = tk2.kind === 'note' ? String(tk2.pitch ?? '') : tk2.kind === 'rhythm' ? '9' : '0'
      const inkR = hasTail ? (n.rightX ?? n.x + n.width) : n.x + Math.min(n.width, digitInkW(digit2, ns))
      boxes.push({ x1: n.x, x2: inkR, y1: n.y - ns * 1.15, y2: n.y + ns * 0.6 })
    }
    const hits = (b: Box): boolean =>
      boxes.some((o) => b.x1 < o.x2 - 0.01 && b.x2 > o.x1 + 0.01 && b.y1 < o.y2 - 0.01 && b.y2 > o.y1 + 0.01)
    // 从左到右处理：左边先占位，右边与它冲突时自己让（避免"谁先谁后"随机）
    const list = page.lyrics.filter((l) => l.char.note).sort((a, b) => a.y - b.y || a.x - b.x)
    for (const l of list) {
      const text = l.char.note as string
      const w = lyricCommentWidth(text, cfs)
      const right = l.x - LYRIC_COMMENT_GAP // 注释右缘（紧贴后字）
      let left = Number.NEGATIVE_INFINITY
      for (const o of boxes) {
        if (o.y2 <= l.y - cfs * 0.85 || o.y1 >= l.y + cfs * 0.25) continue
        // 注释画在**本字之前**，不能被"本字自己的盒"挡住——它正是"注释右缘要贴上去"的那条边
        if (Math.abs(o.x1 - l.x) < 0.01 && Math.abs(o.y2 - l.y - size * 0.25) < 0.01) continue
        if (o.x2 <= l.x + 0.01) left = Math.max(left, o.x2)
      }
      /**
       * adj700：左界若落在"某个歌词字的**后缀标点**"上，退回到该字本体右缘。
       *
       * 片段里**没写 `@`** 时（如 `知否，@"女."知否` 只有 `@` 在 `女.` 前），
       * 注释只能挪到**上一字墨迹之后**；而"上一字墨迹"若把后缀标点算进去，
       * 注释就会被推到压住标点的位置（实测注释右缘 264.6 vs 标点左缘 263.9）。
       * 标点是独立渲染的窄墨迹，注释压在它上面同样是重叠（布局第一原则）。
       */
      const trailBox = page.lyrics.find((o) => Math.abs(o.y - l.y) < 0.5 && Math.abs(bodyRight(o) - left) < 0.5 && (o.char.trailing ?? '') !== '')
      if (trailBox) left = bodyRight(trailBox)
      /**
       * adj700：`left` 必须>= "**夹在障碍与注释锚点之间的任何墨迹**"——
       * 尤其是**上一字的后缀标点**（`，。` 等不占音符位、紧跟本字独立渲染）。
       *
       * 用户报「`知否，@"女."知否` 里的 `女.` 与前面的歌词重叠」：片段里 `@` 在 `女.` 之前，
       * 注释只能挤在"上一字右缘 ~ 本字左缘"之间；而 `left` 只量到邻居**字本体**右缘
       * （实测 236.6，而「否」的墨迹右缘其实是 273.9——中间那 30px 全是「，」），
       * 于是"空档 25.4"看起来放得下 ⇒ 注释原地画下去，正好压在「，」上。
       */
      /**
       * adj700：`left` = 锚点左侧**最近的墨迹**右缘，但**不得越过"被跳过的后缀标点"的起点**。
       *
       * 用户报「`知否，@"女."知否` 里的 `女.` 与前面的歌词重叠」：`@` 在 `女.` 前面，
       * 注释只能挤在"上一字右缘 ~ 本字左缘"之间。上一字「否」的墨迹含后缀「，」
       * （本体 251.9~262.9、标点 263.9~274.9），而 `left` 只量到邻居字本体 ⇒
       * "空档 25.4"看起来放得下，注释就地画下去、正好压在「，」上。
       * 这里把"落在锚点左侧、但**本体在左侧且带后缀**"的那些字的标点起点也算成障碍。
       */
      for (const o of page.lyrics) {
        if (Math.abs(o.y - l.y) > 0.5 || o === l) continue
        const ox2 = lyricBox(o).x2
        if (ox2 > left && ox2 <= l.x + 0.01) {
          left = ox2
          continue
        }
        // 本体在左侧、但墨迹（含后缀标点）越过了锚点 ⇒ 真正的障碍是它的本体右缘
        if ((o.char.trailing ?? '') !== '' && bodyRight(o) > left && bodyRight(o) <= l.x + 0.01) left = bodyRight(o)
      }
      /**
       * adj700/adj701（用户口径）：「注释应是**与后面的歌词对齐（上下时）**或**靠近（水平时）**」。
       *
       * 落点候选按优先级依次试，取第一个**不压任何墨迹（含后缀标点）**的：
       *  ① `right − w`（注释右缘贴后字左缘，最"靠近"后字）、基线 = 后字基线；
       *  ② 同上 x，但**上/下错开**——注释跟着后字走，仍然横向贴近；
       *  ③ **以"后字字身"为中心**（`l.x + 字号/2 − w/2`），基线 = 后字基线；
       *  ④ 同上但上/下错开；
       *  ⑤ 都不行才退回"用字形横向压缩塞进左边空档"（adj677 的旧兜底口径）。
       *
       * ⚠️ adj701 修正（用户口径）：上下错开时**必须停在"后字"的上/下位置**，
       * 不能跑到**前面**的歌词那里去。后字之前的墨迹里就含"上一字的后缀标点"
       * （`知否，@"女."知否` 的 `，`），所以 `left` 一旦被标点占满，`right − w` 就会
       * **越过那个标点、压到它上面**——x 必须**左钳到 `left`**（宁可离后字远一点），
       * 再靠候选 ②/④ 的**上下错开**去满足"与后字对齐"。
       */
      const up = l.y - shiftY
      const down = l.y + shiftY
      /**
       * adj701（用户口径，看图定标）：「注释应是与后面的歌词**对齐**（上下时）或**靠近**（水平时）」，
       * 且实际看下来是 —— 注释**居中**在"**前一字墨迹右缘 ~ 锚字左缘**"那个空档里
       * （既不是紧贴锚字，也不是贴前一字）。
       *
       * 实测标定（用户原谱第二曲部第 2 行）：
       * ```
       *   锚「知」232.3，前一字「瘦」墨迹右缘 169.0 ⇒ 期望 noteX ≈ 200.7
       *   锚「红」453.0，前一字「肥」墨迹右缘 438.6 ⇒ 期望 noteX ≈ 445.8
       * ```
       * 旧口径是"右缘贴前一字墨迹"（`left`）或"右缘贴锚字左缘"（`right − w`），
       * 两者都只是空档的**一端**，观感上"偏向一边"。
       */
      const gapL = left
      const gapR = l.x
      const nx = Number.isFinite(gapL) && gapL < gapR - 1 ? r1((gapL + gapR - w) / 2) : right - w
      const centerX = r1(l.x + size / 2 - w / 2)
      /**
       * adj708（用户口径，本轮纠正）：
       * 「注释**不与歌词重叠**；水平方向放得下就**靠近注释后面的歌词**；放不下则放在后面歌词的**上/下**位置」。
       *
       * 所以候选顺序必须是 **①②③④**（同基线放不下 ⇒ 先上/下错开，全部不行才退到"以锚字居中"）：
       * ```
       *   ① right − w  同基线    ← 贴住后字（最"靠近"）
       *   ② right − w  上/下     ← 紧跟后字上下
       *   ③ 空档中点   同基线    ← 空档够宽时才用
       *   ④ 空档中点   上/下
       *   ⑤ 以锚字居中 同基线/上/下（兜底；此时横向会压在锚字身上，仅当上面全被占）
       * ```
       * ⚠️ 旧顺序把"以锚字居中 + 同基线"排在第 2 位，于是它**只要能塞下就被选中**，
       * 而它横向正压在锚字身上（用户截图：`女.` 压在「知」、`男.` 压在「肥」）。
       */
      /**
       * adj711（用户口径，看图定标，本轮）：
       * 「注释与歌词**同水平方向放不下**时，注释应放在**其后面歌词**的正上/下方，
       *  而不是**前面**歌词的正上/下方」。
       *
       * 所以候选顺序 = **先试同水平（贴锚字 / 空档居中），放不下就错开到锚字正上/正下**：
       * ```
       *   ① right − w  同水平   ← 右缘贴锚字左缘（最"靠近"后字）
       *   ② 空档中点   同水平   ← 空档刚好够宽时唯一可行的同水平位
       *   ③④ 锚字中心  上 / 下  ← ★错开只错在**纵向**，横向必须落在锚字正上/下方
       *   ⑤… 兜底（靠右错开 / 空档中点错开 / 最后才"压锚字"）
       * ```
       * ⚠️ 旧顺序把"靠右 + 错开"排在"锚字中心 + 错开"之前 ⇒ 错开后横向仍贴右边，
       * 结果落在**前一字**的正上方（用户截图：`女.` 飘在「否」上面而不是「知」上面）。
       */
      const cand: { x: number; y: number }[] = [
        { x: right - w, y: l.y }, // ① 同水平：右缘贴锚字左缘（最靠近后字）
        { x: nx, y: l.y }, // ② 同水平：**居中于空档**（空档刚好够宽时唯一可行的同水平位）
        { x: centerX, y: up }, // ③ 上下错开：**锚字正上方**（中心对齐）——user 本轮点名
        { x: centerX, y: down }, // ④ 上下错开：**锚字正下方**
        { x: right - w, y: up }, // ⑤ 兜底：错开但靠右
        { x: right - w, y: down },
        { x: nx, y: up },
        { x: nx, y: down },
        { x: centerX, y: l.y }, // 最末：压锚字（仅在别处全被占时）
      ]
      let chosen: { x: number; y: number; sx?: number } | null = null
      for (const c of cand) {
        // 0.5px 容差：注释与"上一字的标点"只差零点几像素时也算撞上 ⇒ 去走上下错开的候选
        if (!hits({ x1: c.x - 0.5, x2: c.x + w + 0.5, y1: c.y - cfs * 0.85, y2: c.y + cfs * 0.25 })) {
          chosen = c
          break
        }
      }
      if (!chosen) {
        // ⑤ 兜底：横向压缩塞进左边空档（旧口径；仍以"不压字"为目标）
        const room = Math.max(1, right - left - LYRIC_COMMENT_GAP)
        chosen = { x: right - w, y: l.y, sx: Math.min(1, room / w) }
      }
      l.noteX = r1(chosen.x)
      l.noteY = r1(chosen.y)
      l.noteSx = chosen.sx !== undefined && chosen.sx < 0.999 ? r1(chosen.sx) : undefined
      boxes.push(boxAt(chosen.x, chosen.y, w * (chosen.sx ?? 1)))
    }
  }
}

/**
 * adj427：把某曲行**包络范围内**的主旋律内容整体下移 `dy`（dsb 上下两层居中用）。
 *
 * 只动包络内的音符及其歌词、以及**严格落在包络内**的小节线与连音线——
 * 包络两端的小节线（与包络外内容共享）不动，避免与外部内容错位。
 */
function shiftEnvelopeDown(
  pages: ScorePage[],
  gi: number,
  voice: number,
  spans: { startBeat: number; beats: number }[],
  placed: { note: PlacedToken; page: number }[],
  cnt: number,
  envStart: number,
  envEnd: number,
  row: { y: number; page: number; row: number },
  dy: number,
): void {
  const movedIds = new Set<number>()
  let xMin = Number.POSITIVE_INFINITY
  let xMax = Number.NEGATIVE_INFINITY
  for (let k = 0; k < cnt; k++) {
    const s = spans[k]
    if (s.startBeat < envStart - 1e-9 || s.startBeat >= envEnd - 1e-9) continue
    const p = placed[k]
    if (Math.abs(p.note.y - row.y) > 0.5) continue
    p.note.y = r1(p.note.y + dy)
    /**
     * adj722（用户口径翻转）：**不再**标 `playVoice = 'second'`。
     *
     * 包络外的主旋律现在是**主声部**——演奏音色、力度、色块都与"没有 `{dsb}` 的单声部"一致
     * （用户口径：「下面声部的演奏音色、色块随单声部」）。
     * 副声部改由**段内容**承担（见段内音符放置处的 `playVoice`）。
     * **显示效果不变**：本函数仍照旧把这一行下移 `dy/2`、两行仍以行基线居中。
     *
     * adj689：仍记下所属视觉行的行顶——`parentY` 同时是播放端识别"下排"的信号。
     */
    p.note.parentY = r1(row.y)
    movedIds.add(p.note.id.index)
    xMin = Math.min(xMin, p.note.x)
    xMax = Math.max(xMax, p.note.rightX ?? p.note.x + p.note.width)
  }
  if (movedIds.size === 0) return
  /**
   * adj689b：记下"本行的段层下移量"。同一行可能有多段 `{dsb}`、各段下移量不同
   * （由"该段内容多密"决定），而连音线基准 y 是**行级**的 ⇒ 必须**一行只认一个下移量**，
   * 否则同行的线会停在各自的段位移上（实测差 0.9px）。取该行出现过的最大值。
   */
  for (const p of pages) {
    if (p.index !== row.page) continue
    const m = p.rowSlides ?? new Map<number, number>()
    m.set(r1(row.y), Math.max(m.get(r1(row.y)) ?? 0, dy))
    p.rowSlides = m
  }
  for (const p of pages) {
    /**
     * adj684（用户口径「**同一个 C 行的歌词应显示在同一水平线上**，即使是临时多声部也是一样的处理」）：
     * 包络下移**只搬音符**，不再搬歌词——歌词是**独立的一行**，一行歌词错开 11px 读起来就是"没对齐"
     * （实测同一 `C:` 行的歌词 y 会出现 210.6 / 221.6 / 226.4 三个值）。段层上层在曲部上方、
     * 歌词在曲部下方，本来就互不遮挡，所以歌词不需要跟着下层声部走。
     */
    for (const b of p.barlines) {
      if (b.segment || b.id.group !== gi || b.id.voice !== voice) continue
      if (b.x > xMin + 1e-6 && b.x < xMax - 1e-6) {
        b.yTop = r1(b.yTop + dy)
        b.yBottom = r1(b.yBottom + dy)
      }
    }
    /**
     * adj906（**用户定稿口径**）：「如果序号遇到临时多声部等与单声部旋律**不在同一水平线**的，
     * **标注在主声部的小节线下**」。
     *
     * `{dsb}` 包络把**主旋律**（adj722 起它就是主声部）整体下移 `dy` —— 上面那段已经把它的
     * **音符**与**小节线**一起搬了，但**小节序号**的 y 是布局时按**行基线**算的
     * （`placeVoiceBlock`/`placeMusicRow` 用 `voiceYTop`）⇒ 不搬的话方框会停在主声部**上一行**
     * 的高度上（用户实测截图即此）✗。
     *
     * 判据与上面搬小节线**同一套**（`xMin/xMax` 严格内开区间）：只搬**严格落在包络内**、
     * 且属于本组的序号 —— 包络两端那根线不搬，挂在它下面的序号也不搬（那个序号属于**下一小节**，
     * 音符在包络外）。
     */
    for (const bn of p.barNumbers) {
      if (bn.group !== gi) continue
      if (bn.x > xMin + 1e-6 && bn.x < xMax - 1e-6) bn.yBarBottom = r1(bn.yBarBottom + dy)
    }
    /**
     * adj667（用户报「整个乐谱多处连音线向下错位」）：连音线**必须按所属曲行/声部精确筛选**。
     *
     * 旧写法只判 `x1` 落不落在包络的 x 区间内——而连音线不带 group/voice/行信息，
     * 于是**同一 x 区间里其它曲行（其它 `Q:` 行、其它声部）的连音线也被一起下移**
     * （实测整谱到处出现 11px 的错位）。现在只动：同组、同声部、**不是段层自己的**
     * （`layerBase` 有值 = 段层弧线，它们本来就在段层坐标系里，不能再被搬）、
     * 且 x 落在包络内的连音线。adj670 起**不再把下层连音线翻到下方**——两层放不下的问题
     * 由 `segmentMinGap` **撑开层间距**解决（用户口径：「连音线是在下面的**反转的**」）。
     *
     * adj689（**同一现象再次复发**）：group+voice **不足以**区分——同一组同一声部的**每一行**
     * 都可能各有一个 `{dsb}`，而"包络的 x 区间"在页面上**跨行天然重叠**。本轮用户原谱里
     * 第 1 行的 `(1'// 7// 6//)` 就被第 2、3 行的包络各下移一次（合计 32.5px，正确值 16.7px）。
     * 现在以**行号**为准（`PlacedSlur.row`，由配对时的视觉行分组带出）；行号缺失时退回旧判据。
     */
    for (const s of p.slurs) {
      if (s.layerBase !== undefined) continue
      if (s.row !== undefined) {
        if (s.row !== row.row) continue
      } else if (s.group !== undefined && (s.group !== gi || s.voice !== voice)) continue
      if (!(s.x1 >= xMin - 1e-6 && s.x1 <= xMax + 1e-6)) continue
      s.y = r1(s.y + dy)
      /**
       * adj723l：`baseYNoRaise` 必须**跟着一起搬**——它是"不含 `raise` 的基础高度"，
       * 若只搬 `y`，后续"同行齐平"推导 `raise = y − baseYNoRaise` 时会把**下移量当成 raise**
       * （实测被算成 15.80 / 8.60，齐平随即算错、`adj689b` 转红）。
       */
      if (s.baseYNoRaise !== undefined) s.baseYNoRaise = r1(s.baseYNoRaise + dy)
      if (s.voltaFloor !== undefined) s.voltaFloor = r1(s.voltaFloor + dy)
    }
  }
}

/** adj427：可发声音符判定（供段内音符的 audioPitch / playable） */
function isPlayableNote(t: MusicToken): t is NoteToken {
  return t.kind === 'note'
}

/** adj427：独立括号标记 token（`&zkh` / `&ykh` / `&hx`）——段内括号预留与渲染用 */
type BracketTok = Extract<MusicToken, { kind: 'bracket' }>
