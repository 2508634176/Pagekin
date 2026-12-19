import assert from 'node:assert/strict'

import * as blueprint from './pages/blueprint.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'

const LOST_MAP = '灯油打翻在桌上，父亲留下的那张海图转眼烧成灰烬。'
const ISSUE_CH6 = '第 3 章里父亲的海图已经烧毁，第 6 章蓝图仍写林岚摊开父亲的海图核对潮位。'
const ISSUE_CH7 = '第 3 章里父亲的海图已经烧毁，第 7 章蓝图仍写林岚把父亲的海图交给守塔人。'
const NOTICE_TITLE = '和第 3 章定稿后的状态对不上'

const withBatchReadyBook = context => seedStageSample(context, {
  landOnChapter3: false,
  beforeReload: async ({ page, invoke, path, session }) => {
    const done = async (channel, ...args) => {
      const result = await invoke(page, channel, ...args, path, session)
      assert.equal(result.success, true, `${channel}：${JSON.stringify(result.failure)}`)
      return result
    }
    for (const chapterNumber of [3, 4]) {
      for (const draft of await invoke(page, 'db:draft-list', chapterNumber, path, session)) {
        await done('db:draft-delete', draft.id)
      }
    }
    const later = [
      {
        chapterNumber: 6,
        title: '北堤夜潮',
        keyEvents: '林岚在北堤礁石旁摊开父亲的海图核对潮位，寻找暗礁标记。',
        suspenseHook: '海图边角多出一道新刻痕。',
      },
      {
        chapterNumber: 7,
        title: '塔下旧档',
        keyEvents: '林岚把父亲的海图交给守塔人比对潮汐记录。',
        suspenseHook: '档案里少了一页。',
      },
    ]
    for (const item of later) {
      await done('db:blueprint-upsert', {
        chapterNumber: item.chapterNumber,
        title: item.title,
        role: '发展',
        purpose: '核对沉船位置',
        keyEvents: item.keyEvents,
        characters: ['林岚', '守塔人'],
        suspenseHook: item.suspenseHook,
        userGuidance: '',
        notes: '',
      })
    }
  },
})

function mapBurned(prompt) {
  const id = /"characterId": "([^"]+)",\s*"name": "林岚"/u.exec(prompt)?.[1]
  if (!id || !prompt.includes(LOST_MAP)) return '{"updates":[]}'
  return JSON.stringify({
    updates: [{
      characterId: id,
      currentState: { keyItems: '无（父亲的海图已在灯室烧毁）' },
      evidence: { text: LOST_MAP },
    }],
  })
}

function stateCheckReply(prompt) {
  const match = /"id":"(e\d+)"[^}]*"aspect":"keyItems"/u.exec(prompt)
  if (!match) return '{"findings":[]}'
  return JSON.stringify({
    findings: [
      {
        chapterNumber: 6,
        eventIds: [match[1]],
        issue: ISSUE_CH6,
        suggestion: '改成林岚凭记忆回忆海图标记。',
      },
      {
        chapterNumber: 7,
        eventIds: [match[1]],
        issue: ISSUE_CH7,
        suggestion: '改成林岚口述潮汐刻痕位置。',
      },
    ],
  })
}

async function closeRuns(page) {
  if (await runSheet.sheet(page).isVisible()) await page.keyboard.press('Escape')
  await runSheet.sheet(page).waitFor({ state: 'hidden' })
}

export const STCHKC_SCENARIOS = {
  'stchkc-batch-and-jump': {
    model: true,
    setup: withBatchReadyBook,
    run: async context => {
      const { page, fake, shoot } = context
      const prose = [
        `林岚沿着旧港的石阶走进灯室，潮声拍打着石堤。${LOST_MAP}守塔人默不作声地收拾灰烬，只说涨潮前不要离开灯塔。`,
        '炉火熄灭后，灯室里只剩海风掠过百叶窗的低鸣。林岚靠着铜栏杆站了一会儿，把烧焦的纸角收进衣袋，决定天亮再核对记录。',
        '夜雾漫过石堤，林岚沿着栈桥查看水尺刻痕。守塔人提着马灯走来，提醒她北堤的暗礁在退潮后才会显露。',
        '雾气把港口外沿遮得只剩一排微弱浮标。两人踩着湿滑木板折返值班房，把今晚的潮差抄进泛黄的簿册。',
        '黎明前的海面泛起灰白，林岚记录下最后一组潮位数字，准备天亮后前往北堤核实沉船方位。',
        '第一班渡轮的汽笛在远处响起，港口渐渐有了人声。她合上记录本，沿着北堤石阶朝礁石区走去。',
      ]
      fake.replyReview(prompt => (/【本章写作方向与核心任务】|【本章已写正文全文】/u.test(prompt) && !prompt.includes('只写短细纲') ? prose.shift() ?? null : null))
      fake.replyCharacterState(mapBurned)
      fake.replyStateCheck(stateCheckReply)

      await blueprint.open(page)
      await page.getByRole('button', { name: '批量创作' }).click()
      const dialog = blueprint.batchDialog(page)
      await dialog.getByLabel(/写几章/).fill('3')
      await dialog.getByRole('radio', { name: /^自动定稿/ }).check()
      await dialog.getByRole('button', { name: '继续确认自动定稿' }).click()
      await dialog.getByRole('button', { name: '确认自动定稿并开始' }).click()

      const failed = page.getByText('工作流未完成')
      await stage.stageButton(page, '正文').filter({ hasText: '5 / 12 定稿' }).or(failed).first().waitFor({ state: 'visible', timeout: 120_000 })
      assert.equal(await failed.count(), 0, '批量自动定稿 3 章应全部完成')

      const deadline = Date.now() + 30_000
      while (!fake.chats.some(chat => chat.kind === 'state-check')) {
        if (Date.now() > deadline) throw new Error('批量结束后未触发 blueprint-state-check')
        await page.waitForTimeout(200)
      }
      await closeRuns(page)

      await chapterView.open(page, 5)
      const summary = page.getByText('后面 2 章还按旧状态写。')
      await summary.waitFor({ state: 'visible', timeout: 15_000 })
      const summaryText = await summary.innerText()
      const jumpButton = page.getByRole('button', { name: '看第 6 章', exact: true })
      await jumpButton.waitFor({ state: 'visible' })
      await shoot('stchkc-chapter-summary')

      await jumpButton.click()
      await page.getByRole('region', { name: '第 6 章蓝图' }).waitFor({ state: 'visible', timeout: 15_000 })
      await page.getByText(NOTICE_TITLE).waitFor({ state: 'visible', timeout: 15_000 })
      await page.getByText(ISSUE_CH6).waitFor({ state: 'visible' })
      await shoot('stchkc-blueprint-jump')

      const stateCheckChats = fake.chats.filter(chat => chat.kind === 'state-check').length
      assert.equal(stateCheckChats, 1, `批量 3 章应仅在退出处触发 1 次状态检查，实际 ${stateCheckChats}`)

      return {
        stateCheckChats,
        summaryText,
        blueprintHeading: await page.getByRole('region', { name: '第 6 章蓝图' }).getAttribute('aria-label'),
      }
    },
  },
}
