/**
 * scripts/release.mjs — 插件发版一键（**tag 不带 `v`**，这是 Obsidian 社区目录的硬要求）
 *
 * 为什么要有这个脚本（`E-2026-627`）：0.53.4 / 0.53.5 我手工用 `git tag v0.53.5` + `gh release create v0.53.5`
 * 发布，社区目录立刻报：
 *
 *   No release matches your manifest version — your manifest.json points at a version that doesn't
 *   have a matching GitHub release. Make sure your GitHub release doesn't use a 'v' in front of the
 *   version number, it should be '1.0.0' not 'v1.0.0'.
 *
 * 目录是**按 `manifest.json` 的版本号去找同名 tag/Release** 的，`v0.53.5` ≠ `0.53.5`。
 * 手工敲命令迟早再错一次 ⇒ 把"tag 名 = manifest 版本、三个附件、正文只含当版"固化成脚本。
 *
 * 用法：
 *   node scripts/release.mjs            # 用 manifest.json 的版本
 *   node scripts/release.mjs --dry-run  # 只打印将要执行的动作
 *
 * 前置：工作区已 `npm run build`（`main.js` 是最新的）、`gh` 已登录、已在 main 分支。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

const dry = process.argv.includes('--dry-run')
const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'))
const version = String(manifest.version ?? '').trim()

if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`[release] manifest.json 的 version 不是裸版本号：${JSON.stringify(version)}`)
  process.exit(1)
}
/** 唯一允许的 tag 名：与 manifest 完全一致，**没有 `v`** */
const tag = version

const ASSETS = ['manifest.json', 'main.js', 'styles.css']
const missing = ASSETS.filter((f) => !existsSync(f))
if (missing.length > 0) {
  console.error(`[release] 缺少发布附件：${missing.join(', ')} —— 先跑 npm run build`)
  process.exit(1)
}

/** 跑一条命令并回显（dry-run 只打印） */
function run(cmd, args, { quiet = false } = {}) {
  const line = [cmd, ...args].join(' ')
  if (dry) {
    console.log(`  [dry-run] ${line}`)
    return ''
  }
  if (!quiet) console.log(`  $ ${line}`)
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

console.log(`[release] 版本 ${version} ⇒ tag/Release 名 ${tag}（不带 v）`)

// ① 本地 tag（已存在就复用；**不**因为 tag 名带 v 就跳过）
try {
  run('git', ['rev-parse', `refs/tags/${tag}`], { quiet: true })
  console.log(`  · 本地 tag ${tag} 已存在，复用`)
} catch {
  run('git', ['tag', tag])
}

// ② 推 tag
run('git', ['push', 'origin', tag])

// ③ Release 正文（只含当版：release-body.mjs 现截）
run('node', ['scripts/release-body.mjs', version])
const notes = dry ? '（dry-run：未生成正文）' : readFileSync('release-body.md', 'utf8').trim().split('\n')[0]

// ④ Release：已存在则覆盖附件 + 改标题，否则新建
let exists = true
try {
  run('gh', ['release', 'view', tag, '--json', 'tagName'], { quiet: true })
} catch {
  exists = false
}
if (exists) {
  console.log(`  · Release ${tag} 已存在：覆盖附件（标题不动，保持人工写的描述）`)
  run('gh', ['release', 'upload', tag, ...ASSETS, '--clobber'])
} else {
  run('gh', ['release', 'create', tag, '--title', `${version} — ${manifest.name ?? 'iJipu'}`, '--notes-file', 'release-body.md', ...ASSETS])
}
console.log(`[release] 完成：https://github.com/snailhome/obsidian-ijipu/releases/tag/${tag}`)
console.log(`[release] 正文首行：${notes}`)
