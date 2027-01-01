/**
 * layout/fontInk.ts — 真字体墨迹口径（adj1361 批 7；2027-01-01 修正）
 *
 * 为什么单独成文件：`fontMeta.textInk` 的实测结果此前只在 `refineNoteInkByFont` 里「事后收紧」
 * 色块边界，布局本身仍按占位常量 0.62em 排数字 —— 换字体后宽字形照样压到邻居。
 * 本模块把宿主实测字形墨迹收成一份 `InkMetrics`（按字体族缓存，换字体才重测），
 * 布局的「数字槽体宽」与「墨迹收敛」都消费这一份，保证布局阶段就按实测墨迹留位。
 *
 * 口径（与批 6 的 `inkGapPx` 同源）：
 *  · 数字字形实测比值：左缘 = x − left×字号，右缘 = x + right×字号（相对笔位）；
 *  · 槽体宽 `fontDigitBody(noteSize)` = max(0.62em, 数字字形的 maxLeft×字号 + maxRight×字号)
 *    —— 只算**真实数字墨迹**，不含栅格安全余量、不含节奏音 X：
 *    · 栅格安全余量（`TEXT_INK_RASTER_SAFETY`，2px/侧）只属于色块边界（`refineNoteInkByFont`），
 *      不能进槽体宽——否则默认字体下每数字槽从 0.62em(8.06) 被撑到 1.63 倍(13.1)，
 *      行宽预算凭空多出 ~5px/音符，原来一行的谱被折成两行（2027-01-01 用户实报）；
 *    · 节奏音 X（右伸 0.70em）比数字（最大 0.61em）宽，不能混进所有数字的槽体宽——
 *      否则哪怕谱里没有 X，每个数字都被撑宽 ~1px（同样导致折行）；X 的超出量走
 *      `rhythmOverhang(noteSize)` 单独给节奏音占宽。
 *  · 无实测（Node/CLI/语料/旧调用）时 `active` 为空，全部退回 `0.62em` 常量，旧行为零变化；
 *  · 实测值异常（非数/越界）按缺失处理，退回常量。
 */

/** 文本墨迹相对笔位的比值（左缘 = x − left×字号，右缘 = x + right×字号） */
export interface TextInkRatio {
  left: number
  right: number
}

/** 宿主提供的文本墨迹测量（引擎零 DOM，不能自己量） */
export type TextInkMeasure = (
  text: string,
  fontFamily: string,
  fontWeight: 'normal' | 'bold',
) => TextInkRatio | undefined

/** 一份字体（族）对应的实测墨迹度量；`lookup` 内部按 字重|文本 缓存，不重复测量 */
export interface InkMetrics {
  readonly family: string
  /** 取某字形的实测比值；无实测/非法值返回 undefined（调用方回退旧口径） */
  lookup(text: string, weight: 'normal' | 'bold'): TextInkRatio | undefined
  /** 所有数字字形中最大的左伸（px，随字号线性缩放；不含栅格安全余量） */
  digitLead(noteSize: number): number
  /** 所有数字字形中最大的右伸（px，随字号线性缩放；不含栅格安全余量） */
  digitTrail(noteSize: number): number
  /** 节奏音 X 的墨迹右伸超出数字槽体宽的量（px；默认字体 ≈1px，0 表示不超出） */
  rhythmOverhang(noteSize: number): number
}

/** 参与数字槽体宽的字符：数字 0–9（节奏音 X 单独按 rhythmOverhang 计，不混入） */
const DIGIT_GLYPHS = '0123456789'

/** 节奏音字形（渲染端 `glyph = 'X'`，右伸通常比数字大） */
const RHYTHM_GLYPH = 'X'

/** 当前 layoutScore 使用的实测度量（模块级状态，调用期间有效；类比 setInkGap 的既有做法） */
let activeInkMetrics: InkMetrics | undefined

/** 设置/清除当前实测度量（layoutScore 入口设置、返回前清除；无实测时清除） */
export function setInkMetrics(m: InkMetrics | undefined): void {
  activeInkMetrics = m
}

/** 当前生效的实测度量（undefined = 回落 0.62em 常量口径） */
export function getInkMetrics(): InkMetrics | undefined {
  return activeInkMetrics
}

/**
 * 建一份实测度量。`measure` 缺失、或所有数字字形都量不出合法值 ⇒ 返回 undefined（整体退回常量口径）。
 * 每个字形只量一次（同一 fontFamily 同一字重），换字体族由调用方重建。
 */
export function makeInkMetrics(measure: TextInkMeasure | undefined, family: string): InkMetrics | undefined {
  if (!measure) return undefined
  const cache = new Map<string, TextInkRatio | undefined>()
  const lookup = (text: string, weight: 'normal' | 'bold'): TextInkRatio | undefined => {
    const key = `${weight}|${text}`
    if (cache.has(key)) return cache.get(key)
    let v: TextInkRatio | undefined
    try {
      v = measure(text, family, weight)
    } catch {
      v = undefined
    }
    if (
      !v ||
      !Number.isFinite(v.left) ||
      !Number.isFinite(v.right) ||
      v.left < -1 ||
      v.left > 2 ||
      v.right < -1 ||
      v.right > 2
    ) {
      v = undefined
    }
    cache.set(key, v)
    return v
  }
  let maxLeft = 0
  let maxRight = 0
  let any = false
  for (const ch of DIGIT_GLYPHS) {
    const r = lookup(ch, 'bold')
    if (!r) continue
    any = true
    if (r.left > maxLeft) maxLeft = r.left
    if (r.right > maxRight) maxRight = r.right
  }
  if (!any) return undefined
  const xr = lookup(RHYTHM_GLYPH, 'bold')
  const xRight = xr ? Math.max(0, xr.right) : 0
  const digitBody = (noteSize: number) => Math.max(noteSize * 0.62, (maxLeft + maxRight) * noteSize)
  return {
    family,
    lookup,
    digitLead: (noteSize: number) => maxLeft * noteSize,
    digitTrail: (noteSize: number) => maxRight * noteSize,
    // X 的锚点相对槽左缘右移数字的 maxLeft（布局按 inkDigitLead 右移），故右伸 = (maxLeft + xRight)×字号
    rhythmOverhang: (noteSize: number) => Math.max(0, (maxLeft + xRight) * noteSize - digitBody(noteSize)),
  }
}

/**
 * 数字槽体宽（adj1361 批 7 的新口径）：布局放数字时的「本体宽」。
 * 无实测 = max(0.62em, 0) = 0.62em，与旧常量同值；有实测 = max(0.62em, (maxLeft + maxRight)×字号)
 * —— 只含真实数字墨迹，安全余量不进这里（见文件头）。调用方直接用（间距另扣 `inkGapPx`）。
 */
export function fontDigitBody(noteSize: number): number {
  const m = activeInkMetrics
  if (!m) return noteSize * 0.62
  return Math.max(noteSize * 0.62, m.digitLead(noteSize) + m.digitTrail(noteSize))
}

/**
 * 数字锚点相对槽左缘的右移量（adj1361 批 7 批内修正）：有实测 = `digitLead`（真实数字墨迹左伸，
 * 不含栅格安全余量），无实测 = 0（锚点即槽左缘，旧行为零变化）。
 * 布局把数字锚点右移这么多后，`x − inkDigitLead` 才落回槽左缘，墨迹左伸不再越过槽吃邻居。
 */
export function inkDigitLead(noteSize: number): number {
  const m = activeInkMetrics
  if (!m) return 0
  return m.digitLead(noteSize)
}

/**
 * 节奏音 X 的墨迹右伸超出数字槽体宽的量（px；无实测 = 0，旧行为零变化）。
 * 布局只给节奏音（kind === 'rhythm'）额外占这么多：X 字形比数字宽，不能算进所有数字的槽体宽，
 * 否则默认字体下每个数字都被撑宽而折行；不补又会让 X 的右缘压到右邻。
 */
export function rhythmOverhangOf(noteSize: number): number {
  const m = activeInkMetrics
  if (!m) return 0
  return m.rhythmOverhang(noteSize)
}
