import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { characterStateReply, finalizeChapter, openChapter } from './f491-scenarios.mjs'
import { appendSentence, finalizeReopened, reopen } from './reopen-scenarios.mjs'
import { seedStageSample } from './scenarios.mjs'
import { countUnits, STAGE_SAMPLE } from './stage-sample.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'

const TITLE = 'Who? 3:00'
const HEADER = '第3章 Who? 3:00'
const EARLIER_HEADER = '第3章 Who_ 3_00'

const manuscripts = (projectPath, chapterNumber) => Object.fromEntries(fs.readdirSync(projectPath)
  .filter(name => name.startsWith(`第${chapterNumber}章`)).sort()
  .map(name => [name, fs.readFileSync(path.join(projectPath, name), 'utf8')]))
const firstLines = files => Object.fromEntries(Object.entries(files).map(([name, text]) => [name, text.split('\n')[0]]))

function writeEarlierForm(projectPath) {
  const [[name, text], ...others] = Object.entries(manuscripts(projectPath, 3))
  assert.deepEqual(others, [])
  fs.writeFileSync(path.join(projectPath, name), `${EARLIER_HEADER}${text.slice(text.indexOf('\n'))}`, 'utf8')
}

const seed = async context => {
  await trackOpenedSession(context.app)
  await seedStageSample(context, { landOnChapter3: false, beforeReload: async ({ page, invoke, path: projectPath, session }) => {
    assert.equal((await invoke(page, 'db:blueprint-upsert', { chapterNumber: 3, title: TITLE, role: '发展', purpose: '推进灯塔与沉船的线索',
      keyEvents: '林岚在灯塔里找到新的线索', characters: [] }, projectPath, session)).success, true)
  } })
}

export const MSHEAD_SCENARIOS = {
  'mshead-header': { model: true, setup: seed, run: async context => {
    const { page, invoke } = context
    const projectPath = context.samplePath
    context.fake.replyCharacterState(characterStateReply)
    const observed = {}
    const note = (name, value) => { observed[name] = value; console.log(`[mshead] ${name} ${JSON.stringify(value)}`) }

    await finalizeChapter(page, 3)
    note('finalized', firstLines(manuscripts(projectPath, 3)))
    await context.shoot('mshead-1-finalized')
    assert.deepEqual(observed.finalized, { '第3章 Who_ 3_00.txt': HEADER }, '首行照写章名，文件名换掉系统不许用的字符')

    await reopen(page, 3)
    await appendSentence(page, '她把钟拨回三点整。')
    await finalizeReopened(page, 3)
    note('refinalized', firstLines(manuscripts(projectPath, 3)))
    assert.deepEqual(Object.values(observed.refinalized), [HEADER], '重新定稿后只剩一份，首行仍是作者的章名')

    writeEarlierForm(projectPath)
    note('earlierForm', firstLines(manuscripts(projectPath, 3)))
    await context.restart()
    await trackOpenedSession(context.app)
    await context.reload()
    await stage.openAfterRestart(context.page, STAGE_SAMPLE.name)
    await openChapter(context.page, 3)
    await reopen(context.page, 3)
    await appendSentence(context.page, '钟又停了。')
    await finalizeReopened(context.page, 3)
    note('postProcess', await chapterView.postProcessSteps(context.page))
    note('replacedEarlierForm', firstLines(manuscripts(projectPath, 3)))
    await context.shoot('mshead-2-replaced-earlier-form')
    assert.deepEqual(Object.values(observed.replacedEarlierForm), [HEADER], '旧写法的文件被新定稿替换，没有多出一份')
    assert.ok(observed.postProcess.every(step => step.state === 'success'), JSON.stringify(observed.postProcess))

    writeEarlierForm(projectPath)
    const session = await uiSession(context.app)
    const call = (channel, ...args) => invoke(context.page, channel, ...args, projectPath, session)
    const final = (await call('db:draft-list', 3)).find(draft => draft.status === 'finalized')
    const remove = async () => {
      const deleted = await call('chapter:delete-finalized', { draftId: final.id, chapterNumber: 3 })
      assert.equal(deleted.success, true, JSON.stringify(deleted))
      return manuscripts(projectPath, 3)
    }
    note('deletedEarlierForm', await remove())
    assert.deepEqual(observed.deletedEarlierForm, {}, '删章认得旧写法的文件')

    const [entry] = (await call('chapter:trash-list')).entries
    const restored = await call('chapter:trash-restore', { deletionId: entry.deletionId, draftId: final.id, expectedMode: 'into-gap' })
    note('restored', { publicationStatus: restored.publicationStatus, files: firstLines(manuscripts(projectPath, 3)) })
    assert.equal(restored.publicationStatus, 'published')
    assert.deepEqual(Object.values(observed.restored.files), [HEADER])

    note('deletedAgain', await remove())
    assert.deepEqual(observed.deletedAgain, {}, '删章认得新写法的文件')
    return observed
  } },

  'mshead-names': { setup: seed, run: async context => {
    const projectPath = context.samplePath
    const session = await uiSession(context.app)
    const call = (channel, ...args) => context.invoke(context.page, channel, ...args, projectPath, session)
    const longTitle = '长'.repeat(240)
    const content = '灯塔的钟停在三点。'
    const imported = await call('db:draft-import-finalized-batch', { operationId: randomUUID(), chapters: [[5, longTitle], [6, '第6章']]
      .map(([chapterNumber, title]) => ({ chapterNumber, title, content, wordCount: countUnits(content) })) })
    assert.equal(imported.success, true, JSON.stringify(imported))
    const published = []
    for (const draft of imported.receipt.drafts) published.push(await context.invoke(context.page, 'finalization:retry', draft.finalizationId, session))
    const observed = { published: published.map(result => result.publicationStatus), long: firstLines(manuscripts(projectPath, 5)), numberOnly: firstLines(manuscripts(projectPath, 6)) }
    console.log(`[mshead] names ${JSON.stringify(observed)}`)
    assert.deepEqual(observed.published, ['published', 'published'])
    assert.deepEqual(Object.values(observed.long), [`第5章 ${longTitle}`], '首行写全名')
    assert.match(Object.keys(observed.long)[0], /^第5章 长{20,100}\.txt$/u, '文件名截短')
    assert.deepEqual(observed.numberOnly, { '第6章.txt': '第6章' })
    for (const draft of imported.receipt.drafts) {
      const pending = await call('chapter:delete-finalized', { draftId: draft.draftId, chapterNumber: draft.chapterNumber })
      const deleted = await call('chapter:confirm-legacy-knowledge-absent', pending.operation.operationId)
      assert.equal(deleted.success, true, JSON.stringify(deleted))
    }
    assert.deepEqual([manuscripts(projectPath, 5), manuscripts(projectPath, 6)], [{}, {}], '删章后两章的文件都不在了')
    return observed
  } },
}
