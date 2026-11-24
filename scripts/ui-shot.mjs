// Drive the scan flow in headless Chrome at phone size and save screenshots.
// Usage: node scripts/ui-shot.mjs [baseUrl] [outDir]
//   offline (mock server): picks a fixture object via the dev bar
//   live: PHOTO=main.jpg [PHOTO2=extra.jpg] [NOTE="..."] [ANSWERS="a|b|c"]
import puppeteer from 'puppeteer-core'
import { mkdirSync } from 'node:fs'

const base = process.argv[2] ?? 'http://localhost:8787'
const out = process.argv[3] ?? 'shots'
mkdirSync(out, { recursive: true })
const chrome = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] })
const page = await browser.newPage()
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
if (process.env.SCHEME) await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: process.env.SCHEME }])
page.on('console', (m) => m.type() === 'error' && console.log('[console]', m.text()))
await page.goto(base, { waitUntil: 'networkidle0' })
await page.screenshot({ path: `${out}/1-home.png` })

const clickText = async (text) => {
  const ok = await page.evaluate((t) => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.includes(t))
    b?.click()
    return !!b
  }, text)
  if (!ok) throw new Error(`button not found: ${text}`)
}
const shot = (name, fullPage = true) => page.screenshot({ path: `${out}/${name}.png`, fullPage })

// 1. stage photo(s) + the user's line
if (process.env.PHOTO) {
  const album = await page.$('input[type=file][multiple]')
  await album.uploadFile(...[process.env.PHOTO, process.env.PHOTO2].filter(Boolean))
} else {
  await page.select('.devbar select', process.env.OBJ ?? '订书机')
  await clickText('不拍照试一下')
}
await page.waitForSelector('.stager')
await page.type('.stager textarea', process.env.NOTE ?? '这是我爸以前办公室里的')
await shot('2-staging')
await clickText('让看山去找')

// 2. scanning, peek, face-down card, flip
await wait(700)
await shot('3-scanning', false)
await page.waitForSelector('.peek', { timeout: 30000 })
await wait(900)
await shot('4-peek', false)
await page.waitForSelector('.reveal:not(.flipped)', { timeout: 40000 })
await wait(400)
await shot('5-facedown', false)
await page.click('.reveal')
await wait(1600)
await shot('6-card')

// 3. chat: answer until 看山 stops asking
const answers = (process.env.ANSWERS ?? '是我爸以前办公室里的，后来一直在我书桌上|他退休那年把它带回家，说用了二十年|现在还在用，订东西还是很顺手').split('|')
for (const [i, a] of answers.entries()) {
  const open = await page.$('.chat textarea')
  if (!open) break
  await page.type('.chat textarea', a)
  await clickText('告诉看山')
  await page.waitForFunction(() => !document.querySelector('.typing'), { timeout: 30000 })
  await wait(400)
  await shot(`7-chat-${i + 1}`)
}
if (await page.$('.chat textarea')) await clickText('先聊到这')
await wait(300)
await shot('8-chat-end')

// 4. another stranger for the same thing
await clickText('再找一个人')
await page.waitForFunction(() => document.querySelector('.reveal:not(.flipped)') || document.querySelector('.bubble')?.textContent?.includes('暂时没找到'), { timeout: 40000 })
await wait(400)
await shot('9-another', false)

// 5. collection + detail
await clickText('图鉴')
await wait(400)
await shot('10-collection', false)
await page.click('.tile')
await wait(400)
await shot('11-detail', false)
await page.evaluate(() => document.querySelector('.sheet-scroll')?.scrollTo({ top: 99999 }))
await wait(300)
await shot('11-detail-2', false)

// 6. home again, with the letters collected so far
await clickText('收起')
await page.reload({ waitUntil: 'networkidle0' })
await wait(500)
await shot('12-home-recent')

await browser.close()
console.log('saved to', out)
