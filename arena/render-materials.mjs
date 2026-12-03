import {dirname, join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {chromium} from 'playwright-core'

const materials = join(dirname(fileURLToPath(import.meta.url)), 'materials')
const browser = await chromium.launch()

async function openMaterial(page, name) {
  await page.goto(pathToFileURL(join(materials, name)).href)
  await page.evaluate(async () => {
    await document.fonts.ready
    for (const image of document.images) {
      await image.decode().catch(() => { throw new Error('无法读取材料图片：' + image.getAttribute('src')) })
    }
  })
}

try {
  const cover = await browser.newPage({viewport: {width: 1600, height: 900}, deviceScaleFactor: 2})
  await openMaterial(cover, 'cover.html')

  const description = await browser.newPage({viewport: {width: 1100, height: 1400}})
  await description.emulateMedia({media: 'print'})
  await openMaterial(description, 'description.html')
  const overflow = await description.locator('.page').evaluateAll(pages => pages.findIndex(page => {
    const footerTop = page.querySelector('.footer').getBoundingClientRect().top
    return Array.from(page.children).some(child =>
      !child.matches('.footer') && child.getBoundingClientRect().bottom > footerTop,
    )
  }))
  if (overflow !== -1) throw new Error(`作品说明第 ${overflow + 1} 页正文超出页脚上方空间`)

  await cover.screenshot({path: join(materials, 'cover.png'), scale: 'css'})
  await description.pdf({path: join(materials, 'description.pdf'), preferCSSPageSize: true, printBackground: true})
} finally {
  await browser.close()
}
