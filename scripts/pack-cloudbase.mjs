// Build and assemble the folder for CloudBase 云托管 (the API; it also serves the page for our own testing).
//   npm run pack:cloudbase   ->   deploy/cloudbase/{Dockerfile, dist/server.mjs, dist/web/**}
// Deploy: CloudBase MCP manageCloudRun(deploy, targetPath=deploy/cloudbase) or console upload (文件夹, 端口 80).
import { execSync } from 'node:child_process'
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { checkAndReport } from './leak-check.mjs'

const root = resolve(import.meta.dirname, '..')
const out = join(root, 'deploy', 'cloudbase')

if (!process.argv.includes('--no-build')) execSync('npm run build', { cwd: root, stdio: 'inherit', shell: true })

rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'dist'), { recursive: true })
cpSync(join(root, 'cloudbase', 'Dockerfile'), join(out, 'Dockerfile'))
cpSync(join(root, 'dist', 'server.mjs'), join(out, 'dist', 'server.mjs'))
cpSync(join(root, 'dist', 'web'), join(out, 'dist', 'web'), { recursive: true })

checkAndReport(root, out, '可以部署到云托管（端口 80，密钥在控制台环境变量里）')
