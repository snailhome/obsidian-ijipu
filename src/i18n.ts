/**
 * i18n.ts — 插件界面的多语言核心（adj1333）
 *
 * 与应用 `ijipu/src/i18n/index.ts` **同一套口径**：键 = 中文原文，英文目录是查表，
 * 缺条目回落中文。区别只有一处：插件不是 React，没有"订阅重渲染"，
 * 语言变化后由 `main.ts` 重画设置页（`settingsRefresh`）并广播给已打开的嵌入版。
 *
 * **存储**：语言值统一放在 `ijipu.locale`（与嵌入版 iJipu 的全局设置**同一个键**）——
 * 插件侧落在 `data.json` 的 `embedKv`，所以插件设置里的语言项和嵌入版的
 * 「全局设置 → 语言」永远是同一项，不存在两份需要同步。
 */
import en from './i18n.en'

/** 支持的语言（新增语言：这里加一项 + 建一份目录） */
export type Locale = 'zh-CN' | 'en'

/** 句子里的变量表 */
export type Vars = Record<string, string | number>

/** 一条目录项：整句替换，或按变量做复数/语序处理 */
export type CatalogEntry = string | ((vars: Vars) => string)

/** 一门语言的目录 */
export type Catalog = Record<string, CatalogEntry>

/** 语言下拉选项（顺序即下拉顺序；`label` 用该语言自己的写法） */
export const LOCALES: readonly { id: Locale; label: string }[] = [
  { id: 'zh-CN', label: '中文' },
  { id: 'en', label: 'English' },
]

/** 与嵌入版共用的存储键 */
export const LOCALE_KEY = 'ijipu.locale'

/** 缺省语言（用户显式选过、值不认识时的兜底；首次启动见 `detectSystemLocale`） */
export const DEFAULT_LOCALE: Locale = 'zh-CN'

let current: Locale = DEFAULT_LOCALE

/** 把任意值归一到支持的语言（空值/不认识交给调用方决定） */
export function normalizeLocale(value: string | null | undefined): Locale {
  return value === 'en' ? 'en' : DEFAULT_LOCALE
}

/**
 * 首次启动的缺省语言：按**系统语言**定（用户 2026-12-12 定，与应用侧同一口径）。
 *
 * - 中文系统（`zh` / `zh-CN` / `zh-TW` …）⇒ 中文；
 * - 其它语言 ⇒ 有目录就用它，没有就英文（现在只有中文/英文两套）；
 * - 拿不到系统语言 ⇒ 英文。
 *
 * Obsidian 把界面语言记在 `localStorage['language']`（值是 `en` / `zh` / `zh-TW` 这类），
 * 没读到再退 `navigator.languages`。`tags` 只在测试里显式传。
 */
export function detectSystemLocale(tags?: readonly string[]): Locale {
  const list = tags ?? systemLanguageTags()
  for (const raw of list) {
    const tag = String(raw ?? '').toLowerCase()
    if (tag === '') continue
    if (tag.startsWith('zh')) return 'zh-CN'
    const base = tag.split(/[-_]/)[0]
    const hit = LOCALES.find((l) => l.id === base)
    if (hit) return hit.id
  }
  return 'en'
}

/** 系统语言的候选列表（Obsidian 记的值优先，其次浏览器/系统） */
function systemLanguageTags(): string[] {
  const tags: string[] = []
  try {
    const saved = window.localStorage.getItem('language')
    if (saved) tags.push(saved)
  } catch {
    /* 隐私模式：忽略 */
  }
  if (typeof navigator !== 'undefined') {
    if (navigator.language) tags.push(navigator.language)
    for (const l of navigator.languages ?? []) tags.push(l)
  }
  return tags
}

/** 当前语言 */
export function getLocale(): Locale {
  return current
}

/**
 * 启动/收到宿主改变时调用：只改内存状态，落盘与广播由调用方负责。
 * **没存过（首次安装）就按系统语言定**；空串也当没存过。
 */
export function initLocale(value: string | null | undefined): void {
  current = value === null || value === undefined || value === '' ? detectSystemLocale() : normalizeLocale(value)
}

/** 翻译一句中文原文（缺条目回落中文） */
export function t(source: string, vars?: Vars): string {
  if (current === 'zh-CN') return fill(source, vars)
  const entry = en[source]
  if (entry === undefined) return fill(source, vars)
  return typeof entry === 'function' ? entry(vars ?? {}) : fill(entry, vars)
}

/** 把 `{name}` 占位换成实际值 */
export function fill(template: string, vars?: Vars): string {
  if (vars === undefined) return template
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (whole, key: string) => {
    const v = vars[key]
    return v === undefined ? whole : String(v)
  })
}
