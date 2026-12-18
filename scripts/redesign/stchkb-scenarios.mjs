import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

import { chooseProjectDirectoryGrant } from '../project-directory-grant.mjs'
import { finalizeChapter } from './f491-scenarios.mjs'
import * as blueprint from './pages/blueprint.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'
import { countUnits, STAGE_SAMPLE, stageChapterTitle } from './stage-sample.mjs'

const LOST_MAP = '灯油打翻在桌上，父亲留下的那张海图转眼烧成灰烬。'
const CHAPTER3 = `${STAGE_SAMPLE.drafts[3].text}\n\n${LOST_MAP}`
const STATE_ISSUE = '第 3 章里父亲的海图已经烧毁，第 4 章蓝图仍写林岚摊开父亲的海图核对潮位。'
const NOTICE_TITLE = '和第 3 章定稿后的状态对不上'

const withLostMapInChapter3 = context => seedStageSample(context, {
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
    const draft = await done('db:draft-create', {
      chapterNumber: 3,
      version: 1,
      source: 'write',
      content: CHAPTER3,
      wordCount: countUnits(CHAPTER3),
    })
    await done('db:draft-update-status', draft.id, 'reviewed', undefined)
    await done('db:blueprint-upsert', {
      chapterNumber: 4,
      title: '北堤夜潮',
      role: '发展',
      purpose: '核对沉船位置',
      keyEvents: '林岚在北堤礁石旁摊开父亲的海图核对潮位，寻找暗礁标记。',
      characters: ['林岚', '守塔人'],
      suspenseHook: '海图边角多出一道新刻痕。',
      userGuidance: '',
      notes: '',
    })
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
    findings: [{
      chapterNumber: 4,
      eventIds: [match[1]],
      issue: STATE_ISSUE,
      suggestion: '改成林岚凭记忆回忆海图标记。',
    }],
  })
}

async function closeRuns(page) {
  if (await runSheet.sheet(page).isVisible()) await page.keyboard.press('Escape')
  await runSheet.sheet(page).waitFor({ state: 'hidden' })
}

async function readStateCheckDiagnostics(projectPath) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path.join(projectPath, '.ai-novel', 'project.db'), { readOnly: true })
  try {
    const calls = db.prepare(`SELECT purpose, model_name, prompt_tokens, completion_tokens, total_tokens, duration_ms, success, error_message
      FROM llm_calls WHERE purpose='blueprint-state-check' ORDER BY rowid DESC LIMIT 5`).all().map(row => ({ ...row }))
    const attempts = db.prepare(`SELECT a.attempt_id, a.attempt_json, a.usage_receipt_json, r.status AS run_status
      FROM generation_attempts a JOIN generation_runs r ON r.run_id=a.run_id JOIN generation_roots g ON g.root_action_id=r.root_action_id
      WHERE json_extract(g.action_json,'$.operation')='blueprint-state-check' ORDER BY a.rowid DESC LIMIT 5`).all().map(row => ({
      attemptId: row.attempt_id,
      runStatus: row.run_status,
      attempt: JSON.parse(row.attempt_json),
      usage: row.usage_receipt_json ? JSON.parse(row.usage_receipt_json) : null,
    }))
    return { calls, attempts }
  } finally {
    db.close()
  }
}

async function seedRealStateCheckBook(context, generationOverrides = {}) {
  const { app, page, roots, invoke, reload } = context
  const created = await invoke(page, 'project:create', {
    parentGrantId: (await chooseProjectDirectoryGrant(app, page, roots.projects)).grantId,
    name: STAGE_SAMPLE.name,
    genre: '悬疑',
    targetAudience: '成年读者',
    writingLanguage: 'zh-CN',
  }, randomUUID(), null)
  assert.equal(created.success, true, created.error)
  const opened = await invoke(page, 'project:open', created.projectPath, randomUUID(), null)
  assert.equal(opened.success, true, opened.error)
  const projectPath = created.projectPath
  context.samplePath = projectPath
  const session = { projectId: created.projectId, projectPath, leaseId: opened.project.sessionLease }
  await context.installRealModels(undefined, generationOverrides)

  const roster = await invoke(page, 'db:character-roster-read', projectPath, session)
  assert.equal((await invoke(page, 'db:character-roster-commit', {
    operationId: randomUUID(),
    expectedRevision: roster.revision,
    expectedIdentityRevision: roster.identityRevision,
    schemaVersion: 1,
    intent: 'manual_edit',
    entries: [
      {
        characterId: `draft:${randomUUID()}`,
        name: '林岚',
        role: 'protagonist',
        gender: '女',
        age: '28',
        appearance: '',
        personality: '冷静、执拗',
        background: '旧港潮汐记录的测绘师。',
        abilities: '读潮位刻痕',
        motivation: '查明沉船真相。',
        relationships: [],
        arc: '',
        notes: '',
        currentState: { location: '旧港', powerLevel: '普通人', physicalState: '健康', mentalState: '警觉', keyItems: '父亲的海图', recentEvents: '', updatedAtChapter: 0 },
      },
      {
        characterId: `draft:${randomUUID()}`,
        name: '守塔人',
        role: 'supporting',
        gender: '男',
        age: '60',
        appearance: '',
        personality: '沉默寡言',
        background: '旧港灯塔看守。',
        abilities: '',
        motivation: '',
        relationships: [],
        arc: '',
        notes: '',
      },
    ],
  }, projectPath, session)).success, true)

  const core = await invoke(page, 'db:project-core-update', {
    ...STAGE_SAMPLE.core,
    totalChapters: 8,
    wordsPerChapter: 800,
  }, projectPath, session)
  assert.equal(core.success, true, core.failure?.code)

  const events = [
    '林岚抵达旧港，在石阶上遇见守塔人。',
    '林岚走上北堤，找到父亲留下的刻痕。',
    '林岚在灯室遇袭摔下楼梯，右腿胫骨粉碎性骨折，被送回屋中打上夹板卧床不起。',
    '林岚独自翻越北堤陡峭的礁石，沿着海堤一路飞奔追击黑衣人，并纵身跃上停泊的渔船。',
    '林岚徒步走完十里海岸线，爬上灯塔顶层核对潮汐表。',
    '林岚与守塔人查看旧港档案，发现三十年前的记录被人撕毁。',
    '林岚在旧船坞找到沉船名录。',
    '风暴前夜，林岚守在雾钟旁。',
  ]
  for (let chapterNumber = 1; chapterNumber <= 8; chapterNumber++) {
    assert.equal((await invoke(page, 'db:blueprint-upsert', {
      chapterNumber,
      title: stageChapterTitle(chapterNumber),
      role: '发展',
      purpose: '推进灯塔与沉船线索',
      keyEvents: events[chapterNumber - 1],
      characters: ['林岚', '守塔人'],
      suspenseHook: chapterNumber === 4 ? '海图背面显出一行字。' : '',
      userGuidance: '',
      notes: '',
    }, projectPath, session)).success, true)
  }

  const imported = await invoke(page, 'db:draft-import-finalized-batch', {
    operationId: randomUUID(),
    chapters: [1, 2].map(number => ({
      chapterNumber: number,
      title: stageChapterTitle(number),
      content: STAGE_SAMPLE.finalized[number],
      wordCount: countUnits(STAGE_SAMPLE.finalized[number]),
    })),
  }, projectPath, session)
  assert.equal(imported.success, true, imported.failure?.code)

  const chapter3Text = `${STAGE_SAMPLE.drafts[3].text}\n\n黑影从背后推了一把，林岚从灯塔旋梯滚落到底层，右腿胫骨粉碎性骨折，疼得冷汗直流。守塔人替她打上夹板抬回床铺，叮嘱她右腿完全不能着地，至少卧床静养一个月，根本无法独立行走。`
  const draft3 = await invoke(page, 'db:draft-create', {
    chapterNumber: 3,
    version: 1,
    source: 'write',
    content: chapter3Text,
    wordCount: countUnits(chapter3Text),
  }, projectPath, session)
  assert.equal(draft3.success, true, draft3.failure?.code)
  await invoke(page, 'db:draft-update-status', draft3.id, 'reviewed', undefined, projectPath, session)

  await reload()
  await stage.openFromLibrary(page, STAGE_SAMPLE.name)
}

async function waitForRealStateCheckAttempt(projectPath, page, timeoutMs = 240_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const diag = await readStateCheckDiagnostics(projectPath)
    const finished = diag.attempts.find(item => item.attempt.status !== 'reserved' && item.attempt.status !== 'dispatch-marked')
    if (finished && diag.calls.length > 0) return diag
    await page.waitForTimeout(1000)
  }
  throw new Error('等待真实模型 blueprint-state-check 完成超时')
}

export const STCHKB_SCENARIOS = {
  'stchkb-state-check': {
    model: true,
    setup: withLostMapInChapter3,
    run: async context => {
      const { page, fake, shoot } = context
      fake.replyCharacterState(mapBurned)
      fake.replyStateCheck(stateCheckReply)

      await finalizeChapter(page, 3)
      await closeRuns(page)

      const deadline = Date.now() + 30_000
      while (!fake.chats.some(chat => chat.kind === 'state-check')) {
        if (Date.now() > deadline) throw new Error('定稿后未触发 blueprint-state-check')
        await page.waitForTimeout(200)
      }

      await blueprint.open(page)
      await blueprint.planItem(page, 4).click()
      await page.getByText(NOTICE_TITLE).waitFor({ state: 'visible', timeout: 15_000 })
      await page.getByText(STATE_ISSUE).waitFor({ state: 'visible' })
      await page.getByText('查看依据与原文').click()
      await page.getByText(`原文：「${LOST_MAP}」`).waitFor({ state: 'visible' })
      await shoot('stchkb-blueprint')

      await blueprint.writeNext(page)
      const preflight = blueprint.preflight(page)
      await preflight.waitFor({ state: 'visible' })
      await preflight.getByText(NOTICE_TITLE).waitFor({ state: 'visible' })
      await preflight.getByText(STATE_ISSUE).waitFor({ state: 'visible' })
      await preflight.getByText('查看依据与原文').click()
      await preflight.getByText(`原文：「${LOST_MAP}」`).waitFor({ state: 'visible' })
      await shoot('stchkb-preflight')

      await page.keyboard.press('Escape')
      await blueprint.popover(page).waitFor({ state: 'hidden' })

      await page.getByRole('button', { name: '这是有意安排' }).click()
      await page.getByText('已记下，这一章不再提示。').waitFor({ state: 'visible' })
      assert.equal(await page.getByText(STATE_ISSUE).count(), 0, '标记有意安排后状态提醒立即隐藏')
      await page.getByRole('button', { name: '撤销' }).click()
      await page.getByText(STATE_ISSUE).waitFor({ state: 'visible' })

      await stage.openSettings(page)
      await stage.showSettingsPage(page, '外观')
      const toggle = page.getByRole('switch', { name: '定稿后自动检查后面的蓝图' })
      await toggle.scrollIntoViewIfNeeded()
      await toggle.waitFor({ state: 'visible' })
      assert.equal(await toggle.isChecked(), true, '定稿后自动检查开关默认开启')
      await shoot('stchkb-settings')
      await toggle.locator('..').click()
      assert.equal(await toggle.isChecked(), false, '点击后开关变为关闭')

      return {
        stateCheckChats: fake.chats.filter(chat => chat.kind === 'state-check').length,
      }
    },
  },

  'real-stchkb-check': {
    real: true,
    setup: context => seedRealStateCheckBook(context),
    run: async context => {
      const { page, samplePath } = context
      await finalizeChapter(page, 3)
      const finalizedAt = Date.now()
      await closeRuns(page)

      const diag = await waitForRealStateCheckAttempt(samplePath, page)
      await blueprint.open(page)
      await blueprint.planItem(page, 4).click()
      await page.getByText(NOTICE_TITLE).waitFor({ state: 'visible', timeout: 30_000 })
      const visibleAt = Date.now()
      const issueText = await page.locator('.stage-bp-state-issue').first().innerText()
      const alerts = await page.locator('[role="alert"]').count()
      return {
        latencyFromFinalizeToVisibleMs: visibleAt - finalizedAt,
        issueText,
        alerts,
        attempt: diag.attempts[0],
        llmCall: diag.calls[0],
      }
    },
  },

  'real-stchkb-trunc': {
    real: true,
    setup: context => seedRealStateCheckBook(context, {
      maxTokens: 4096,
      reasoningOverride: 'on',
      capabilities: { contextWindowTokens: 131072, maxOutputTokens: 4096, reasoning: true, structuredOutput: true, usage: true },
    }),
    run: async context => {
      const { page, samplePath } = context
      await finalizeChapter(page, 3)
      const finalizedAt = Date.now()
      await closeRuns(page)

      const diag = await waitForRealStateCheckAttempt(samplePath, page)
      await blueprint.open(page)
      await blueprint.planItem(page, 4).click()
      await page.waitForTimeout(1000)
      const alerts = await page.locator('[role="alert"]').count()
      const toasts = await page.locator('.pi-toast:not([data-exiting])').allInnerTexts()
      const noticeCount = await page.getByText(NOTICE_TITLE).count()
      return {
        elapsedMs: Date.now() - finalizedAt,
        alerts,
        toasts,
        noticeCount,
        attempt: diag.attempts[0],
        llmCall: diag.calls[0],
      }
    },
  },

  'real-stchkb-length': {
    real: true,
    setup: async context => {
      await seedRealStateCheckBook(context)
      const { page, invoke } = context
      const models = await invoke(page, 'llm:list-models')
      const base = models.find(item => item.id === 'realtest-generation')
      assert.ok(base, '已安装真实生成模型')
      const tight = {
        ...base,
        id: 'realtest-planning-tight',
        name: '真实测试截断规划模型',
        maxTokens: 128,
        reasoningOverride: 'on',
        capabilities: { contextWindowTokens: 131072, maxOutputTokens: 128, reasoning: true, structuredOutput: true, usage: true },
      }
      assert.equal((await invoke(page, 'llm:save-model', tight)).success, true)
      assert.equal((await invoke(page, 'llm:set-stage-model', { stage: 'planning', modelId: tight.id })).success, true)
      await context.reload()
      await stage.openFromLibrary(page, STAGE_SAMPLE.name)
    },
    run: async context => {
      const { page, samplePath } = context
      await finalizeChapter(page, 3)
      const finalizedAt = Date.now()
      await closeRuns(page)

      const diag = await waitForRealStateCheckAttempt(samplePath, page)
      await blueprint.open(page)
      await blueprint.planItem(page, 4).click()
      await page.waitForTimeout(1000)
      const alerts = await page.locator('[role="alert"]').count()
      const toasts = await page.locator('.pi-toast:not([data-exiting])').allInnerTexts()
      const noticeCount = await page.getByText(NOTICE_TITLE).count()
      return {
        elapsedMs: Date.now() - finalizedAt,
        alerts,
        toasts,
        noticeCount,
        attempt: diag.attempts[0],
        llmCall: diag.calls[0],
      }
    },
  },
}
