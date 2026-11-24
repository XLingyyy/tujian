// Build the public page for AiWorks as a build-free static folder that calls the CloudBase API.
//   npm run pack:aiworks [-- --api=https://...]   ->   deploy/aiworks/{index.html, assets/, kanshan/}
// No server, no secrets: AiWorks only serves files, so its short request timeout never matters.
import { execSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { checkAndReport } from './leak-check.mjs'

const DEFAULT_API = 'https://tujian-349660-7-1534928479.sh.run.tcloudbase.com' // CloudBase 云托管服务 tujian
const api = (process.argv.find((a) => a.startsWith('--api='))?.slice(6) || process.env.API_BASE || DEFAULT_API).replace(/\/$/, '')
if (!/^https:\/\/[^/]+$/.test(api)) throw new Error(`API 地址必须是 https://域名，收到：${api}`)

const root = resolve(import.meta.dirname, '..')
const out = join(root, 'deploy', 'aiworks')

// Relative base so the page works at the domain root or under a path prefix.
execSync(`npx vite build --base ./ --outDir "${out}" --emptyOutDir`, {
  cwd: root,
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, VITE_API_BASE: api },
})

const js = readdirSync(join(out, 'assets')).filter((f) => f.endsWith('.js'))
if (!js.some((f) => readFileSync(join(out, 'assets', f), 'utf-8').includes(api))) throw new Error('打包结果里没有 API 地址，VITE_API_BASE 没生效')
if (/(src|href)="\/(?!\/)/.test(readFileSync(join(out, 'index.html'), 'utf-8'))) throw new Error('index.html 里还有绝对路径')

console.log(`\nAPI: ${api}`)
checkAndReport(root, out, '可以交给 AiWorks 部署：纯静态目录，无需构建，不需要任何环境变量')
