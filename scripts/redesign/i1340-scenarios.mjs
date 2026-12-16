import assert from 'node:assert/strict'
import { createServer } from 'node:http'

import { FAKE_MODEL } from './fake-model.mjs'
import { BELL, FERRY, seed, SHORT_EVENTS, startWriting } from './kbuse-scenarios.mjs'
import { uiSession } from './opened-session.mjs'
import * as refs from './pages/refs.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'

const MOVED = 'Base URL 会跳转到别处，请到「设置」照服务商文档改。'
const CULTIVATION = ['修炼体系.txt', '灵脉分九品，九品最低，一品最高。']

async function listenElsewhere() {
  const received = []
  const server = createServer((request, response) => {
    received.push(request.url)
    request.resume()
    response.writeHead(500).end()
  })
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve) })
  return { origin: `http://127.0.0.1:${server.address().port}`, received, close: () => new Promise(resolve => { server.close(resolve) }) }
}

function redirectEverything(fake, origin) {
  const asked = []
  fake.setScenarioRequestHandler((request, response) => {
    if (!request.url.startsWith('/v1/')) return false
    asked.push(request.url)
    request.resume()
    response.writeHead(308, { Location: `${origin}${request.url}` }).end()
    return true
  })
  return asked
}

async function testConnection(page, settingsPage, modelName) {
  await stage.showSettingsPage(page, settingsPage)
  await page.getByRole('button', { name: `编辑「${modelName}」`, exact: true }).click()
  await page.getByRole('button', { name: '测试连接', exact: true }).click()
  const failure = stage.connectionFailure(page)
  await failure.waitFor({ state: 'visible', timeout: 30_000 })
  await failure.scrollIntoViewIfNeeded()
  return (await failure.innerText()).trim()
}

const missingPassages = async ({ app, page, invoke }) => {
  const session = await uiSession(app)
  return (await invoke(page, 'kb:get-vector-rebuild-status', session.projectPath, session)).vectorlessCount
}

async function untilMissing(context, expected) {
  for (let waited = 0; waited < 30_000; waited += 200) {
    if (await missingPassages(context) === expected) return
    await context.page.waitForTimeout(200)
  }
  assert.fail(`缺 ${await missingPassages(context)} 段，应缺 ${expected} 段`)
}

export const I1340_SCENARIOS = {
  'i1340-redirect': { model: true, setup: seed({ chapter: 5, keyEvents: SHORT_EVENTS, materials: [FERRY, BELL], embedding: true }), run: async context => {
    const { app, page, invoke, fake, shoot } = context
    const elsewhere = await listenElsewhere()
    try {
      const asked = redirectEverything(fake, elsewhere.origin)
      const session = await uiSession(app)

      const imported = await invoke(page, 'kb:import-planning-text', CULTIVATION[1], CULTIVATION[0], session.projectPath, session)
      assert.equal(imported.success, true, '导入时跳转不挡资料存下')
      await untilMissing(context, 1)
      await refs.open(page, 'knowledge')
      await refs.materialButton(page, /^雾隐渡设定/u).click()
      await refs.copyEditor(page).fill('雾隐渡：石碑背面刻着暗号「雪满五更」。')
      await page.getByRole('button', { name: '保存副本', exact: true }).click()
      await untilMissing(context, 2)
      await page.getByText('有 2 段资料还不能按意思查找').waitFor({ state: 'visible', timeout: 30_000 })
      await shoot('i1340-knowledge')

      await stage.openSettings(page)
      const generation = await testConnection(page, 'AI 模型', FAKE_MODEL.name)
      await shoot('i1340-test-generation')
      const embedding = await testConnection(page, '检索模型', '驱动检索模型')
      await shoot('i1340-test-embedding')
      await page.getByRole('button', { name: '取消', exact: true }).first().click()
      await stage.root(page).getByRole('region', { name: '当前作品的检索索引' }).getByRole('button').first().click()
      const toast = stage.toastStack(page).locator(stage.LIVE_TOAST).filter({ hasText: '重建检索失败' })
      await toast.waitFor({ state: 'visible', timeout: 30_000 })
      const rebuild = (await toast.innerText()).trim()
      await shoot('i1340-rebuild')

      await stage.closeSettings(page)
      await stage.stageButton(page, '正文').click()
      await startWriting(context, 5)
      await runSheet.waitUntilOpen(page)
      const notice = runSheet.lastRun(page).locator('.pi-notice[data-tone="danger"]')
      await notice.waitFor({ state: 'visible', timeout: 90_000 })
      const writing = (await notice.innerText()).trim()
      await shoot('i1340-write')

      const measured = { generation, embedding, rebuild, writing, asked, elsewhere: elsewhere.received }
      assert.deepEqual(elsewhere.received, [], '跳转后的主机一次请求也没收到')
      assert.deepEqual([generation, embedding], [MOVED, MOVED], JSON.stringify(measured))
      for (const shown of [rebuild, writing]) assert.ok(shown.includes(MOVED), JSON.stringify(measured))
      return measured
    } finally {
      await elsewhere.close()
    }
  } },
}
