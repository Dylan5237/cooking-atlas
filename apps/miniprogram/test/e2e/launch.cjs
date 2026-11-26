/**
 * 用 miniprogram-automator.launch 拉起 IDE + 自动化（一条命令完成开窗与 auto 端口），
 * 然后执行 run-demo 的主流程。launch 内部 spawn cli auto --auto-port，避免
 * 「先 open 再 auto」两次会话导致自动化端口未挂上的问题。
 */
const automator = require('miniprogram-automator')

async function main() {
  const mp = await automator.launch({
    cliPath: 'C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat',
    projectPath: 'D:/_projects/mine/cooking-atlas/apps/miniprogram',
    port: 9420,
    timeout: 90000,
    trustProject: true,
  })
  console.log('LAUNCHED')
  const sys = await mp.systemInfo()
  console.log('SYS', JSON.stringify({ platform: sys.platform, SDKVersion: sys.SDKVersion }))
  // 保持连接：把实例挂到全局供后续脚本复用（本进程内直接跑流程）
  const run = require('./flow-demo.cjs')
  await run(mp)
  await mp.close()
  console.log('CLOSED')
}

main().catch(e => { console.error('LAUNCH_FAIL', e.message); process.exit(1) })