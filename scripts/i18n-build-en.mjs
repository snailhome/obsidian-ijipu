/**
 * i18n-build-en.mjs — 合并分片英文翻译，生成 src/i18n.en.ts（adj1333）
 *
 * 用法：node scripts/i18n-build-en.mjs
 *   - 读 src/i18n.en.raw/batch-*.json（分片，键=中文原文）
 *   - 与源码里 t()/tt() 的键核对，缺的列出来（不静默通过）
 *   - 输出 src/i18n.en.ts（排序、稳定、可直接 tsc）
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { extractKeys } from './i18n-extract.mjs'

const ROOT = resolve('.')
const RAW = join(ROOT, 'src/i18n.en.raw')
const OUT = join(ROOT, 'src/i18n.en.ts')

const merged = {}
let files = 0
for (const name of readdirSync(RAW)) {
  if (!name.endsWith('.json')) continue
  const data = JSON.parse(readFileSync(join(RAW, name), 'utf8'))
  Object.assign(merged, data)
  files++
}

const keys = extractKeys()
const missing = keys.filter((k) => !(k in merged))
const body = [...keys]
  .map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(merged[k] ?? k)},`)
  .join('\n')

const header = `/**
 * i18n.en.ts — 插件英文目录（adj1333）
 *
 * 本文件由 scripts/i18n-build-en.mjs 生成（分片在 src/i18n.en.raw/），**不要手改**：
 * 改译文去改分片 JSON，再跑 \`node scripts/i18n-build-en.mjs\`。
 */
import type { Catalog } from './i18n'

const en: Catalog = {
${body}
}

export default en
`
writeFileSync(OUT, header, 'utf8')
console.log(`合并 ${files} 个分片 → ${Object.keys(merged).length} 条；源码键 ${keys.length} 个，缺 ${missing.length}`)
if (missing.length) console.log(missing.map((k) => `  - ${k}`).join('\n'))
process.exitCode = missing.length ? 1 : 0
