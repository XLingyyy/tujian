// Shared by the pack scripts: refuse to ship anything private.
// Flags .env / data / photos / node_modules paths, any secret value from .env, and Zhihu text
// sampled from data/fixtures.json. Secret values are never printed, only their names.
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
// Local packing requires Node >=20.12 (Node 21 >=21.7) for the runtime's .env grammar.
import { parseEnv } from 'node:util'
import { join, relative } from 'node:path'

function listFiles(dir) {
  const files = []
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name)
      statSync(p).isDirectory() ? walk(p) : files.push(p)
    }
  }
  walk(dir)
  return files
}

function secretValues(root) {
  const envPath = join(root, '.env')
  const fileEnv = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf-8')) : {}
  const out = []
  const seen = new Set()
  function add(name, raw) {
    const value = raw?.trim()
    if (!value || seen.has(name + '\0' + value)) return
    seen.add(name + '\0' + value)
    out.push({ name, value: Buffer.from(value) })
  }
  for (const [name, value] of Object.entries(fileEnv)) {
    if (/SECRET|KEY|TOKEN|PASSWORD/i.test(name)) add(name, value)
  }
  for (const name of ['LLM_API_KEY', 'ZHIHU_ACCESS_SECRET']) add(name, process.env[name])
  return out
}

function fixtureSamples(root) {
  const p = join(root, 'data', 'fixtures.json')
  if (!existsSync(p)) return []
  const out = []
  for (const list of Object.values(JSON.parse(readFileSync(p, 'utf-8')).objects ?? {})) {
    const t = String(list[0]?.text ?? '').replace(/\s+/g, '')
    if (t.length >= 30) out.push(Buffer.from(t.slice(10, 30)))
    if (out.length >= 8) break
  }
  return out
}

/** Check `out`, print a file list, and on any problem delete `out` and exit(1). */
export function checkAndReport(root, out, okMessage) {
  const files = listFiles(out)
  const rel = (p) => relative(out, p).replaceAll('\\', '/')
  const secrets = secretValues(root)
  const samples = fixtureSamples(root)
  const problems = []

  for (const f of files) {
    const r = rel(f)
    if (/(^|\/)(\.env[^/]*|data|pic_example|node_modules)(\/|$)/.test(r)) problems.push(`不该出现的文件：${r}`)
    const buf = readFileSync(f)
    for (const s of secrets) if (buf.includes(s.value)) problems.push(`${r} 里出现了 ${s.name} 的值`)
    if (/\.(m?js|html|css|json)$/.test(f) && samples.some((s) => buf.includes(s))) problems.push(`${r} 里出现了 data/fixtures.json 的知乎原文`)
  }

  let total = 0
  console.log(`\n${relative(root, out)}/`)
  for (const f of files) {
    const size = statSync(f).size
    total += size
    console.log(`  ${rel(f).padEnd(34)} ${(size / 1024).toFixed(0).padStart(6)} KB`)
  }
  console.log(`  共 ${files.length} 个文件，${(total / 1024 / 1024).toFixed(1)} MB`)
  console.log(`  检查：${secrets.length} 个密钥值、${samples.length} 段知乎原文样本`)

  if (problems.length) {
    console.error('\n✗ 打包结果不安全，已删除：\n  ' + problems.join('\n  '))
    rmSync(out, { recursive: true, force: true })
    process.exit(1)
  }
  console.log(`\n✓ ${okMessage}`)
  return files
}
