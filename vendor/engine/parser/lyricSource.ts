/**
 * parser/lyricSource.ts — 一个歌词槽位的规范源码写法
 *
 * adj1352：格式化与重排都按「一个槽位 = 一个字 / 一个音节 / 一个 @」来写回，
 * 槽位之间统一一个空格；两处共用本函数，避免再把 `~`、引号注释、后缀标点写丢或写成两套口径。
 */
import type { LyricChar } from '../types'

/** 槽位源码：`"注释" 字，`（`@` 占位仍写 `@`；注释里的空格按语法写回 `_`） */
export function lyricSlotSourceOf(ch: LyricChar | undefined): string {
  if (!ch || ch.skip) return '@'
  let s = ch.raw || ch.text || ''
  if (ch.note) s = `"${ch.note.replace(/ /g, '_')}" ${s}`
  if (ch.trailing) s += ch.trailing
  return s.trim() === '' ? '@' : s
}
