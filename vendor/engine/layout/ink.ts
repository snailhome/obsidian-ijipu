/**
 * layout/ink.ts — 横向墨迹框与「水平墨迹不重叠」硬原则检查（adj1361）
 *
 * 为什么单独成文件：墨迹口径此前散在 layout/index.ts、render/inkBox.ts、playback/sequence.ts
 * 三处各算一遍。这里给出**唯一**的横向墨迹框口径，布局约束、色块边界、冒烟断言都从这里取。
 * 原则（AGENTS §五.9）：判据只看实际画出来的字形/线条，占宽块相交不算重叠；区间一律按墨迹算。
 */
import type { PlacedBarline, PlacedBracket, PlacedToken, ScorePage } from '../types'
import { barlineTotalW, DOT_AFTER_DIGIT_GAP, DOT_R_DOT, inkGapPx, noteScaleOf } from './spacing'
import { augBodyW, digitSlotW } from './spaceLayout'
import { getInkMetrics, inkDigitLead } from './fontInk'
import { tokenDuration } from '../duration'

/** 浮点比较容差（px）：r1 取整后的累计误差不应判成重叠 */
export const INK_OVERLAP_EPS = 0.05

/**
 * 相邻元素墨迹之间要求的最小空白（px）——**唯一可调常量是 spacing.ts 的 `INK_GAP`**。
 * 想调疏密只改那一个值；布局需求宽（墨迹 + INK_GAP）与冒烟检查都从这里读。
 * noteSize 参数保留是为了调用方按字号传参（数值不随字号变）。
 */
export function inkGapOf(_noteSize: number): number {
  return inkGapPx()
}

/**
 * 音符起点起 `atBeat` 拍处的 x：按实际分段拍宽逐段累加（adj1361）。
 * 为什么不能写 `seg0.x + atBeat * seg0.perBeat`：时值优先下长音跨拍、逐拍宽可能不同
 * （长音按拍展开后尤其明显），拿首拍宽乘总时值会把附点/增时线算到后面的拍里去。
 */
export function noteBeatX(n: Pick<PlacedToken, 'x' | 'segments'>, atBeat: number, fallbackPerBeat = 0): number {
  const segs = n.segments
  if (!segs || segs.length === 0) return n.x + atBeat * fallbackPerBeat
  let acc = 0
  for (const sg of segs) {
    const b = sg.beats ?? 0
    if (atBeat <= acc + b + 1e-9) return sg.x + Math.max(0, atBeat - acc) * (sg.perBeat ?? 0)
    acc += b
  }
  const last = segs[segs.length - 1]
  return last.x + (atBeat - (acc - (last.beats ?? 0))) * (last.perBeat ?? 0)
}

/** 该音符是否带「尾部墨迹」（附点 / 增时线） */
export function noteHasInkTail(n: Pick<PlacedToken, 'token'>): boolean {
  const t = n.token
  return (t.kind === 'note' || t.kind === 'rest' || t.kind === 'rhythm') && (t.dots > 0 || t.augmentCount > 0)
}

/**
 * 单音符的真实墨迹右缘（与 render 的附点/增时线绘制公式同源，供墨迹检查、尾部括号落位、
 * 字体实测 refine 共用同一份口径）：
 *  · 有实测 `inkRightX`（字体回调）→ 直接用；
 *  · 增时线：画在各 aug 段左缘（render 用 seg[i+1].x），末段墨迹 ≈ 段左缘 + 数字槽宽；
 *  · 附点：圆心 = 主时值段右端 与 数字右缘+间隙 取大，右缘 = 圆心 + 附点半径；
 *  · 其余：纯数字槽（min(width, digitSlotW)）。
 * 注意：占宽块右端（x+width）在时值优先/空间优先下都可能是整段时值宽，不等于墨迹。
 */
export function noteInkRightX(n: PlacedToken, noteSize: number): number {
  if (n.inkRightX !== undefined) return n.inkRightX
  const t = n.token
  if (t.kind !== 'note' && t.kind !== 'rest' && t.kind !== 'rhythm') return n.x + Math.min(n.width, noteSize * 0.62)
  // adj1361 批 7：数字锚点 x 已按实测左伸右移（`x = 槽左缘 + inkDigitLead`），
  // 所以「从 x 起算的数字槽宽」要扣掉 lead，右缘才仍落在槽右缘（无实测 lead=0 原样）。
  const digitW = digitSlotW(noteSize) - inkDigitLead(noteSize)
  let right = n.x + Math.min(n.width, digitW)
  const tail = noteTailInkRightX(n, noteSize)
  if (tail !== undefined) right = Math.max(right, tail)
  return right
}

/**
 * 尾部墨迹（附点圆 / 末条增时线）的右缘，**不含纯数字槽**；无尾部返回 undefined。
 * 为什么单列（adj1361 批 7）：字体实测后纯数字的右缘要按真实字形算（`x + right×字号 + 安全余量`），
 * 不能再拿占宽槽右端冒充墨迹；而附点/增时线仍是真实几何，两者取大。
 * 口径与 `noteInkRightX` / render 的附点/增时线绘制公式同源。
 */
export function noteTailInkRightX(n: PlacedToken, noteSize: number): number | undefined {
  const t = n.token
  if (t.kind !== 'note' && t.kind !== 'rest' && t.kind !== 'rhythm') return undefined
  const s = noteScaleOf(noteSize)
  const rDot = DOT_R_DOT * s
  let tail: number | undefined
  if (t.augmentCount > 0) {
    const augSegs = (n.segments ?? []).filter((sg) => sg.el === 'aug')
    const lastAug = augSegs.length > 0 ? augSegs[augSegs.length - 1] : n.segments?.[t.augmentCount]
    // adj1361 批 7：增时线墨迹右缘按**渲染实际口径**（``-`` 居中于 `0.62em` 槽）取 `lastAug.x + augBodyW`，
    // 不能用 `digitSlotW`——宽字体下后者随实测数字墨迹变宽（16.05），而渲染端增时线不随之变，
    // 会把尾墨迹虚大 8px 造成假重叠。
    // adj1361 批 7：只在**有实测**时改按渲染实际口径 `augBodyW`（``-`` 居中 0.62em 槽、与字体无关）；
    // 没有实测（默认字体 / 旧调用）仍沿用旧的 `digitSlotW`，既有谱面几何与断言零变化。
    const augRight = lastAug !== undefined ? lastAug.x + (getInkMetrics() ? augBodyW(noteSize) : digitSlotW(noteSize)) : n.x + n.width
    const v = augRight
    tail = tail === undefined ? v : Math.max(tail, v)
  }
  if (t.dots > 0) {
    // adj1361 批 7：数字锚点 x 已含实测左伸（`x = 槽左缘 + inkDigitLead`），从 x 起算的数字槽宽
    // 要扣掉 lead；无实测 lead=0，与旧公式同值。
    const digitW = digitSlotW(noteSize) - inkDigitLead(noteSize)
    const seg0 = n.segments?.[0]
    const dotSeg = n.segments?.find((sg) => sg.el === 'dot')
    const mainDur = tokenDuration({ diminishCount: t.diminishCount, augmentCount: t.augmentCount, dots: 0 })
    const atBeatEnd = seg0 ? noteBeatX(n, mainDur, seg0.perBeat) : n.x + digitW + rDot
    const dotCx =
      dotSeg !== undefined
        ? dotSeg.x
        : Math.max(atBeatEnd, n.x + digitW + DOT_AFTER_DIGIT_GAP(noteSize) + rDot)
    const v = dotCx + (t.dots - 1) * 2 * rDot + rDot
    tail = tail === undefined ? v : Math.max(tail, v)
  }
  return tail
}

export interface HorizontalInkBox {
  left: number
  right: number
  width: number
}

/**
 * 横向墨迹框（与 render/inkBox.ts、sequence.ts 的右界口径同源）：
 *  · 左缘 = `inkLeftX ?? x`（只有真有左伸墨迹时才写 inkLeftX）；
 *  · 右缘 = `inkRightX ?? (带尾部 ? x + width : x + min(width, digitSlotW))`；
 *  · 尾部墨迹（附点/增时线）算到占宽右端，纯数字只算数字槽。
 */
export function horizontalInkOf(n: PlacedToken, noteSize: number): HorizontalInkBox {
  const left = n.inkLeftX ?? n.x
  // 墨迹右缘按真实绘制几何（附点圆右缘 / 末条增时线），不拿占宽块右端冒充墨迹
  const right = noteInkRightX(n, noteSize)
  return { left, right, width: Math.max(0, right - left) }
}

/** 两层同排元素：`a` 在左、`b` 在右（按墨迹左缘排序） */
export interface InkViolation {
  layer: string
  a: PlacedToken | PlacedBarline | PlacedBracket
  b: PlacedToken | PlacedBarline | PlacedBracket
  aLabel?: string
  bLabel?: string
  /** 重叠量（px，> 0 即违反硬原则） */
  overlap: number
  aInk: HorizontalInkBox
  bInk: HorizontalInkBox
}

/**
 * 图层标识：同页、同声部、同段层类型/上下层、同一行 → 必须横向墨迹不重叠。
 * 不同声部（上下多声部）各自独立成层，不互相检查。
 */
export function inkLayerKeyOf(n: PlacedToken): string {
  const seg = n.segment ? `${n.segment.type}:${n.segment.layer}:${n.segment.pass ?? 0}` : 'main'
  // 行号用 parentY ?? y 近似：同一行的 y 完全一致；不同行 y 必然不同
  const row = Math.round((n.parentY ?? n.y) * 2) / 2
  return `${n.id.page}|v${n.id.voice}|${seg}|r${row}`
}

/**
 * 硬原则检查：同一层内按墨迹左缘排序，相邻两元素必须满足 `prev.right <= next.left + EPS`。
 * 返回全部违例（空数组 = 合规）。本函数只作断言/诊断用，**不进入布局主链**。
 */
export function checkHorizontalInk(pages: ScorePage[], noteSize: number, requiredGap = 0): InkViolation[] {
  const out: InkViolation[] = []
  // 默认 0 = 硬原则（墨迹不重叠）；语料回归传 inkGapPx()，把「最小墨迹间隙」也算进同一份检查。
  for (const page of pages) {
    const groups = new Map<string, PlacedToken[]>()
    for (const n of page.notes) {
      // 纯数字/休止/节奏音符才参与：括号等非时值 token 的 ink 另走 render 口径
      const k = inkLayerKeyOf(n)
      const arr = groups.get(k)
      if (arr) arr.push(n)
      else groups.set(k, [n])
    }
    for (const [layer, notes] of groups) {
      const boxes = notes.map((n) => ({ n, ink: horizontalInkOf(n, noteSize) })).filter((x) => x.ink.width > 0.01)
      boxes.sort((p, q) => p.ink.left - q.ink.left || p.n.x - q.n.x)
      for (let i = 0; i < boxes.length - 1; i++) {
        const a = boxes[i]
        const b = boxes[i + 1]
        const gap = b.ink.left - a.ink.right
        if (gap < requiredGap - INK_OVERLAP_EPS) {
          out.push({ layer, a: a.n, b: b.n, overlap: requiredGap - gap, aInk: a.ink, bInk: b.ink })
        }
      }
    }
    // adj1361：把本行主旋律音符、小节线、&zkh/&ykh 括号放进同一条水平墨迹序列，
    // 相邻元素之间的净距不足最小墨迹间隙也要报出来（此前只查音符之间是否重叠）。
    const mainNotes = page.notes.filter((n) => !n.segment)
    for (const b of page.barlines) {
      if (b.voltaOnly) continue
      const half = barlineTotalW(b.type) / 2
      const box = { left: b.x - half, right: b.x + half, width: half * 2 }
      const noteY = b.yTop + 18.4 * noteScaleOf(noteSize)
      const row = mainNotes.filter((n) => n.id.voice === b.id.voice && Math.abs((n.parentY ?? n.y) - noteY) < 8)
      const candidates = row.map((n) => ({
        item: n as PlacedToken | PlacedBarline | PlacedBracket,
        label: `note@${n.x.toFixed(1)}`,
        ink: horizontalInkOf(n, noteSize),
      }))
      pushGapViolations(out, `${page.index}|v${b.id.voice}|bar|r${Math.round(b.yTop)}`,
        { item: b, label: `bar:${b.type}@${b.x.toFixed(1)}`, ink: box }, candidates, requiredGap)
    }
    for (const br of page.brackets) {
      const half = br.width / 2
      const box = { left: br.x - half, right: br.x + half, width: br.width }
      const noteY = br.yTop + noteSize * 0.4
      const row = mainNotes.filter((n) => n.id.voice === br.voice && Math.abs((n.parentY ?? n.y) - noteY) < 8)
      const candidates: { item: PlacedToken | PlacedBarline | PlacedBracket; label: string; ink: HorizontalInkBox }[] = row.map((n) => ({
        item: n,
        label: `note@${n.x.toFixed(1)}`,
        ink: horizontalInkOf(n, noteSize),
      }))
      for (const b of page.barlines) {
        if (b.voltaOnly) continue
        const bNoteY = b.yTop + 18.4 * noteScaleOf(noteSize)
        if (b.id.voice !== br.voice || Math.abs(bNoteY - noteY) > 10) continue
        const hb = barlineTotalW(b.type) / 2
        candidates.push({ item: b, label: `bar:${b.type}@${b.x.toFixed(1)}`, ink: { left: b.x - hb, right: b.x + hb, width: hb * 2 } })
      }
      pushGapViolations(out, `${page.index}|v${br.voice}|bracket|r${Math.round(br.yTop)}`,
        { item: br, label: `${br.code}:${br.dir}@${br.x.toFixed(1)}`, ink: box }, candidates, requiredGap)
    }
  }
  return out
}

/** 固定项（小节线/括号）与两侧最近的音符/小节线：最近净距不足 requiredGap 即记一条违例。 */
function pushGapViolations(
  out: InkViolation[],
  layer: string,
  anchor: { item: PlacedToken | PlacedBarline | PlacedBracket; label: string; ink: HorizontalInkBox },
  candidates: { item: PlacedToken | PlacedBarline | PlacedBracket; label: string; ink: HorizontalInkBox }[],
  requiredGap: number,
): void {
  let left: (typeof candidates)[number] | undefined
  let right: (typeof candidates)[number] | undefined
  for (const c of candidates) {
    if (c.ink.right <= anchor.ink.left + 0.01) {
      if (!left || c.ink.right > left.ink.right) left = c
    } else if (c.ink.left >= anchor.ink.right - 0.01) {
      if (!right || c.ink.left < right.ink.left) right = c
    } else {
      // 真正相交：右边/左边都归不到，直接按重叠报
      const overlap = Math.min(anchor.ink.right, c.ink.right) - Math.max(anchor.ink.left, c.ink.left)
      const deficit = requiredGap + overlap
      if (deficit > INK_OVERLAP_EPS) {
        out.push({ layer, a: anchor.item, b: c.item, aLabel: anchor.label, bLabel: c.label, overlap: deficit, aInk: anchor.ink, bInk: c.ink })
      }
    }
  }
  if (left) {
    const gap = anchor.ink.left - left.ink.right
    if (gap < requiredGap - INK_OVERLAP_EPS) {
      out.push({ layer, a: left.item, b: anchor.item, aLabel: left.label, bLabel: anchor.label, overlap: requiredGap - gap, aInk: left.ink, bInk: anchor.ink })
    }
  }
  if (right) {
    const gap = right.ink.left - anchor.ink.right
    if (gap < requiredGap - INK_OVERLAP_EPS) {
      out.push({ layer, a: anchor.item, b: right.item, aLabel: anchor.label, bLabel: right.label, overlap: requiredGap - gap, aInk: anchor.ink, bInk: right.ink })
    }
  }
}

/** 把违例拼成一句可读的诊断（冒烟失败信息用） */
export function describeInkViolation(v: InkViolation): string {
  const ai = v.aLabel ?? ('token' in v.a ? String(v.a.id.index) : 'item')
  const bi = v.bLabel ?? ('token' in v.b ? String(v.b.id.index) : 'item')
  return `[${v.layer}] ${ai}→${bi} 墨迹间隙不足/重叠 ${v.overlap.toFixed(2)}px` +
    ` (${v.aInk.left.toFixed(1)}..${v.aInk.right.toFixed(1)} vs ${v.bInk.left.toFixed(1)}..${v.bInk.right.toFixed(1)})`
}
