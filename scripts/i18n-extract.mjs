/**
 * i18n-extract.mjs — 从插件源码抽 t()/tt() 的中文键，输出 JSON（adj1333）
 *
 * 用法：
 *   node scripts/i18n-extract.mjs             # 打印统计
 *   node scripts/i18n-extract.mjs --json <路径> # 写键表（排序后）
 *   node scripts/i18n-extract.mjs --batch N --size S  # 打印第 N 批待翻译键
 *
 * 只抽「字面量第一参数」：`t('…')` / `tt('…')`。变量参数（如 `t(tab)`、`t(def.label)`）
 * 的原文在别处（表里），由表所在文件的显示处包 t()，抽取时自然收进。
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ts from 'typescript'

const SRC = resolve('src')
const HAN = /[\u4e00-\u9fff]/

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (name === 'gen') continue
      walk(p, out)
    } else if (/\.(ts|tsx)$/.test(name) && !/^i18n(\.|$)/.test(name)) {
      out.push(p)
    }
  }
  return out
}

export function extractKeys() {
  const keys = new Set()
  for (const file of walk(SRC)) {
    const src = readFileSync(file, 'utf8')
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression
        const name = ts.isIdentifier(callee) ? callee.text : ''
        if ((name === 't' || name === 'tt') && node.arguments.length > 0) {
          const arg = node.arguments[0]
          if ((ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) && HAN.test(arg.text)) {
            keys.add(arg.text)
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return [...keys].sort()
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')) || process.argv[1]?.endsWith('i18n-extract.mjs')

if (isMain) {
  const keys = extractKeys()
  const jsonPath = process.argv.indexOf('--json')
  const batchIdx = process.argv.indexOf('--batch')
  if (jsonPath >= 0) {
    const out = process.argv[jsonPath + 1]
    writeFileSync(out, JSON.stringify(keys, null, 2), 'utf8')
    console.log(`写出 ${keys.length} 个键 → ${out}`)
  } else if (batchIdx >= 0) {
    const n = Number(process.argv[batchIdx + 1])
    const sizeIdx = process.argv.indexOf('--size')
    const size = sizeIdx >= 0 ? Number(process.argv[sizeIdx + 1]) : 100
    const slice = keys.slice((n - 1) * size, n * size)
    console.log(JSON.stringify(slice, null, 2))
    console.error(`第 ${n} 批 ${slice.length}/${keys.length}（目录 ${relative(process.cwd(), SRC)}）`)
  } else {
    console.log(`共 ${keys.length} 个中文键`)
  }
}
