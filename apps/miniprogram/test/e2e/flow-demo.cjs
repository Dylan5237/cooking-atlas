/**
 * 演示模式主流程（供 launch.cjs 传入已连接的 miniProgram 实例）：
 * 图鉴 → 家人点菜 → 掌勺者推荐/调整主食 → 确认菜单 → 采购清单，全程截图取证。
 */
const path = require('path')
const SHOTS = path.resolve(__dirname, '../../../../shots/weapp')

async function tapText(page, selector, text) {
  const els = await page.$$(selector)
  for (const el of els) {
    const t = (await el.text()) || ''
    if (t.includes(text)) { await el.tap(); return true }
  }
  throw new Error('NOT_FOUND: ' + selector + ' ~ ' + text)
}

async function flow(mp) {
  const sys = await mp.systemInfo()
  console.log('SYS', JSON.stringify({ platform: sys.platform, SDKVersion: sys.SDKVersion, screenWidth: sys.screenWidth }))
  const page = await mp.reLaunch('/pages/index/index')
  await page.waitFor(2500)
  console.log('PATH', page.path)
  const badge = await page.$('.demo-badge')
  console.log('DEMO_BADGE', badge ? await badge.text() : 'none')
  const hero = await page.$('.card-title')
  console.log('HERO', hero ? await hero.text() : 'none')
  const icons = await page.$$('.icon')
  console.log('ICON_COUNT', icons.length)
  await mp.screenshot({ path: path.join(SHOTS, '01-atlas.png') })

  // 翻面
  const heroCard = await page.$('.hero-card')
  await heroCard.tap(); await page.waitFor(700)
  await mp.screenshot({ path: path.join(SHOTS, '02-flip.png') })
  await heroCard.tap(); await page.waitFor(500)

  // ===== 家人角色：点菜 =====
  await tapText(page, '.tabbar .nav', '我的'); await page.waitFor(600)
  await tapText(page, '.chip', '家人'); await page.waitFor(400)
  await tapText(page, '.tabbar .nav', '点菜'); await page.waitFor(600)
  await mp.screenshot({ path: path.join(SHOTS, '03-member-menu-empty.png') })
  await tapText(page, '.textbtn', '加一道'); await page.waitFor(600)
  let rows = await page.$$('.sheet .recipe-row')
  for (const row of rows) {
    const t = await row.text()
    if (t.includes('冬瓜排骨汤')) { const act = await row.$('.row-action'); await act.tap(); break }
  }
  await page.waitFor(700)
  await tapText(page, '.textbtn', '加一道'); await page.waitFor(600)
  rows = await page.$$('.sheet .recipe-row')
  for (const row of rows) {
    const t = await row.text()
    if (t.includes('番茄炒蛋')) { const act = await row.$('.row-action'); await act.tap(); break }
  }
  await page.waitFor(700)
  const note = await page.$('.field')
  if (note) await note.input('少放辣，想喝汤')
  await mp.screenshot({ path: path.join(SHOTS, '04-member-picked.png') })
  await tapText(page, '.cta', '提交我的点菜'); await page.waitFor(1200)
  await mp.screenshot({ path: path.join(SHOTS, '05-member-submitted.png') })

  // ===== 掌勺者：汇总 → 推荐 → 主食调整 → 确认 =====
  await tapText(page, '.tabbar .nav', '我的'); await page.waitFor(500)
  await tapText(page, '.chip', '掌勺者'); await page.waitFor(400)
  await tapText(page, '.tabbar .nav', '点菜'); await page.waitFor(700)
  const famReq = await page.$('.family-request')
  console.log('FAMILY_REQUEST', famReq ? (await famReq.text()).replace(/\n/g, ' ') : 'none')
  await tapText(page, '.cta', '推荐一桌菜'); await page.waitFor(1500)
  await mp.screenshot({ path: path.join(SHOTS, '06-owner-recommended.png') })
  await tapText(page, '.staple-row', '主食'); await page.waitFor(600)
  const opts = await page.$$('.staple-option')
  for (const o of opts) { const t = await o.text(); if (t.includes('米饭')) { await o.tap(); break } }
  await page.waitFor(700)
  const stapleVal = await page.$('.staple-value')
  console.log('STAPLE', stapleVal ? await stapleVal.text() : 'none')
  // 删除一项验证排除：删掉推荐里非家人点、非米饭的第一道
  const delRows = await page.$$('.panel .recipe-row')
  for (const row of delRows) {
    const t = await row.text()
    if (!t.includes('冬瓜排骨汤') && !t.includes('番茄炒蛋') && !t.includes('米饭')) {
      const act = await row.$('.row-action'); await act.tap()
      console.log('REMOVED', t.split('\n')[0]); break
    }
  }
  await page.waitFor(500)
  await tapText(page, '.cta', '换一组推荐'); await page.waitFor(1200)
  await mp.screenshot({ path: path.join(SHOTS, '07-owner-reroll.png') })
  await tapText(page, '.cta', '确认菜单'); await page.waitFor(800)
  await mp.screenshot({ path: path.join(SHOTS, '08-review-portions.png') })
  await tapText(page, '.sheet .cta', '确认菜单，生成采购清单'); await page.waitFor(1500)

  // ===== 采购 =====
  const shopTitle = await page.$('.shop-hero')
  console.log('SHOP_HERO', shopTitle ? (await shopTitle.text()).replace(/\n/g, ' ') : 'none')
  await mp.screenshot({ path: path.join(SHOTS, '09-shopping.png') })
  const checks = await page.$$('.shop-row .check')
  if (checks[0]) { await checks[0].tap(); await page.waitFor(300) }
  if (checks[1]) { await checks[1].tap(); await page.waitFor(300); await checks[1].tap(); await page.waitFor(300) }
  await mp.screenshot({ path: path.join(SHOTS, '10-shopping-status.png') })

  await tapText(page, '.linkline', '记录本次制作'); await page.waitFor(700)
  await tapText(page, '.sheet .cta', '保存制作记录'); await page.waitFor(1000)

  await tapText(page, '.tabbar .nav', '我的'); await page.waitFor(700)
  await mp.screenshot({ path: path.join(SHOTS, '11-profile-logs.png') })

  await tapText(page, '.tabbar .nav', '图鉴'); await page.waitFor(700)
  await mp.screenshot({ path: path.join(SHOTS, '12-atlas-final.png') })

  console.log('E2E_DEMO_DONE')
}

module.exports = flow