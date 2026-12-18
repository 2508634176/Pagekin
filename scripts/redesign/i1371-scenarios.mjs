import assert from 'node:assert/strict'

import { finalizeChapter, openCharacterState, stateFields } from './f491-scenarios.mjs'
import * as architecture from './pages/architecture.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'

const EVIDENCE = '林岚把纸条夹进父亲的地图里。'
const EXPECTED_STATE = {
  location: '灯塔顶层灯室',
  keyItems: '父亲的地图、钟绳上的纸条',
  recentEvents: '在灯室找到「别在涨潮时敲钟」的纸条',
}

function nameOnlyCharacterStateReply(prompt) {
  if (!prompt.includes('灯室的门没有锁')) return '{"updates":[]}'
  return JSON.stringify({
    updates: [{
      name: '林岚',
      currentState: EXPECTED_STATE,
      evidence: { text: EVIDENCE },
    }],
  })
}

export const I1371_SCENARIOS = {
  'i1371-proposal-state': {
    model: true,
    setup: seedStageSample,
    run: async ({ page, fake, shoot }) => {
      fake.replyCharacterState(nameOnlyCharacterStateReply)
      await finalizeChapter(page, 3)

      await architecture.open(page)
      await architecture.openCast(page)
      const suggestions = stage.root(page).getByRole('region', { name: '待处理的角色建议' })
      await suggestions.waitFor({ state: 'visible' })
      const card = suggestions.locator('[data-kind="decision"]')
      await card.getByRole('button', { name: /检查定稿角色决策/u }).click()

      const select = card.getByRole('combobox', { name: /^采用方式：林岚/u })
      await select.waitFor({ state: 'visible' })
      const defaultAction = await select.inputValue()
      assert.equal(defaultAction, 'keep-unresolved', '无资料定稿候选默认暂不采用')
      const acceptButton = card.getByRole('button', { name: '接受这些决策' })
      assert.equal(await acceptButton.isDisabled(), true, '全项暂不采用时不能提交批准')
      const previewText = (await card.innerText()).replace(/\s+/gu, ' ').trim()
      assert.match(previewText, /来自第 3 章定稿/u)
      assert.match(previewText, /已有匹配角色：林岚/u)
      assert.match(previewText, /第 3 章状态更新/u)
      assert.match(previewText, /位置：灯塔顶层灯室/u)
      assert.match(previewText, /关键物品：父亲的地图、钟绳上的纸条/u)
      assert.match(previewText, /近期事件：在灯室找到「别在涨潮时敲钟」的纸条/u)
      await shoot('i1371-1-proposal-preview')

      const mapOption = await select.locator('option').evaluateAll(options =>
        options.find(option => option.value.startsWith('map:') && option.textContent?.includes('林岚'))?.value ?? '',
      )
      assert.ok(mapOption.startsWith('map:'), '能选中已有角色林岚')
      await select.selectOption(mapOption)
      await card.getByRole('button', { name: '接受这些决策' }).click()
      await suggestions.waitFor({ state: 'detached', timeout: 15_000 })

      await openCharacterState(page)
      const fields = await stateFields(page)
      const byLabel = Object.fromEntries(fields.map(field => [field.label, field.value]))
      assert.equal(byLabel['当前位置/阵营'], EXPECTED_STATE.location)
      assert.equal(byLabel['关键道具/资源'], EXPECTED_STATE.keyItems)
      assert.equal(byLabel['最近重要事件'], EXPECTED_STATE.recentEvents)
      const summary = stage.root(page).locator('.cast-profile .cast-timeline-summary')
      await summary.waitFor({ state: 'visible' })
      const timelineSummary = (await summary.innerText()).trim()
      assert.equal(timelineSummary, '时间线 · 3 处变化')
      await shoot('i1371-2-state-adopted')

      return { defaultAction, previewText, byLabel, timelineSummary }
    },
  },
}
