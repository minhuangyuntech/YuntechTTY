// 檢查翻譯是否齊全：掃描原始碼中 t()／tk()／tIn() 的繁體中文原文，
// 對照 src/shared/locales 的各語言字典，列出缺少或多餘的項目。
//   node scripts/i18n.mjs            列出缺少的翻譯
//   node scripts/i18n.mjs --keys     輸出全部原文（JSON）
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { parse } = require('@babel/parser')
const traverse = require('@babel/traverse').default

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const SRC = path.join(root, 'src')
const LOCALES = ['zh-CN', 'ja', 'en']
const FNS = new Set(['t', 'tt', 'tx', 'tk', 'i18nT'])

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'locales' ? [] : files(p)
    return /\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : []
  })
}

export function collectKeys() {
  const keys = new Map()
  for (const f of files(SRC)) {
    const code = fs.readFileSync(f, 'utf8')
    if (!/\b(t|tt|tx|tk|tIn|i18nT)\(/.test(code)) continue
    const ast = parse(code, { sourceType: 'module', plugins: ['typescript', ...(f.endsWith('.tsx') ? ['jsx'] : [])] })
    traverse(ast, {
      CallExpression(p) {
        const c = p.node.callee
        if (c.type !== 'Identifier') return
        const arg = FNS.has(c.name) ? p.node.arguments[0] : c.name === 'tIn' ? p.node.arguments[1] : null
        if (arg?.type !== 'StringLiteral') return
        const rel = path.relative(root, f).split(path.sep).join('/')
        if (!keys.has(arg.value)) keys.set(arg.value, `${rel}:${arg.loc.start.line}`)
      }
    })
  }
  return keys
}

/** 讀取字典（locales/*.ts 是單純的物件常值） */
export function loadDict(lang) {
  const code = fs.readFileSync(path.join(SRC, 'shared', 'locales', `${lang}.ts`), 'utf8')
  const ast = parse(code, { sourceType: 'module', plugins: ['typescript'] })
  const dict = new Map()
  traverse(ast, {
    ObjectProperty(p) {
      const k = p.node.key, v = p.node.value
      if (k.type === 'StringLiteral' && v.type === 'StringLiteral') dict.set(k.value, v.value)
    }
  })
  return dict
}

const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',')

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const keys = collectKeys()
  if (process.argv.includes('--keys')) {
    console.log(JSON.stringify([...keys.keys()], null, 1))
    process.exit(0)
  }
  let bad = 0
  for (const lang of LOCALES) {
    const dict = loadDict(lang)
    const missing = [...keys.keys()].filter((k) => !dict.has(k))
    const extra = [...dict.keys()].filter((k) => !keys.has(k))
    const ph = [...keys.keys()].filter((k) => dict.has(k) && placeholders(k) !== placeholders(dict.get(k)))
    console.log(`${lang}: ${dict.size} 條，缺少 ${missing.length}，多餘 ${extra.length}，參數不符 ${ph.length}`)
    for (const k of missing.slice(0, 20)) console.log(`  缺少：${k}  (${keys.get(k)})`)
    for (const k of ph) console.log(`  參數不符：${k} → ${dict.get(k)}`)
    bad += missing.length + ph.length
  }
  console.log(`共 ${keys.size} 條原文`)
  process.exit(bad ? 1 : 0)
}
