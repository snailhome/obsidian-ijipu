import { inkGapPx } from './spacing'

/**
 * adj1361：行宽统一预算。
 *
 * 口径（AGENTS.md §五.15）：
 * - 每个占位项先贡献「真实墨迹宽 + 左右最小间隙」；
 * - 固定项（小节线/括号/呼吸记号/段层预留）先扣，剩余宽度才分给时值项；
 * - 剩余为负即本行放不下，交给换行/重排，不允许事后用 `curX +=` / `Math.max` 夹紧。
 *
 * 这里只放纯函数与数值口径；放置坐标由调用方消费同一份结果。
 */
export interface InkRowBudget {
  /** 固定项占位（含其最小墨迹间隙） */
  fixedReserve: number
  /** 时值项硬下限（真实墨迹宽 + 最小间隙） */
  durationMinWidth: number
  /** 可压缩硬下限 = fixedReserve + durationMinWidth */
  compressionFloor: number
  /** 可自由分配的富余宽（不足时为 0） */
  free: number
  /** 本行是否放得下（压缩到下界仍不越界） */
  fits: boolean
}

/** 一个占位项的最小占宽：真实墨迹宽 + 最小墨迹间隙。 */
export function inkItemMin(bodyW: number): number {
  return bodyW + inkGapPx()
}

/** 相邻两项之间（左侧项右缘到右侧项左缘）的最小墨迹间隙。 */
export function inkGap(): number {
  return inkGapPx()
}

/**
 * 行预算：`availW` 为可用内容宽，`durationMinWidth` 为时值项下界合计，
 * `fixedReserve` 为固定项下界合计。两者都按「墨迹 + 间隙」口径。
 */
export function planInkRow(availW: number, durationMinWidth: number, fixedReserve: number): InkRowBudget {
  const compressionFloor = durationMinWidth + fixedReserve
  return {
    fixedReserve,
    durationMinWidth,
    compressionFloor,
    free: Math.max(0, availW - compressionFloor),
    fits: compressionFloor <= availW + 0.01,
  }
}

/** 按权重把富余宽分摊给时值项；返回每个权重的额外宽。 */
export function inkBeatWidths(free: number, weights: number[]): number[] {
  const total = weights.reduce((a, w) => a + Math.max(0, w), 0)
  if (!(free > 0) || !(total > 0)) return weights.map(() => 0)
  return weights.map((w) => (Math.max(0, w) / total) * free)
}

/** 放置一项时的实际推进量：本体宽 + 富余 + 右侧最小间隙。 */
export function inkAdvance(bodyW: number, extraW: number): number {
  return bodyW + extraW + inkGapPx()
}
