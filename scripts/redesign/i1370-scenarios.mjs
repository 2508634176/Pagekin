import assert from 'node:assert/strict'

import { stateFields } from './f491-scenarios.mjs'
import {
  BLUEPRINT_BATCH,
  confirmAndWait,
  EMPTY_BOOK,
  inferenceReply,
  manuscript,
  openAuthorImport,
  seedEmptyBook,
} from './import-infer-scenarios.mjs'
import * as architecture from './pages/architecture.mjs'
import * as stage from './pages/stage.mjs'

const INFERRED_WITH_ALIASES = {
  novelConfig: {
    genre: '民国悬疑',
    subGenre: '本格推理',
    targetAudience: '成年读者',
    plotStructure: 'three_act',
    narrativePOV: 'third_limited',
    coreOutline: '前巡捕沈默携手陈九追查旧港失踪货船案，揭开十年旧债。',
    worldSetting: '民国旧港，码头与当铺交错，线索藏在账册之中。',
    goldenFinger: '沈默过目不忘，能核对旧卷宗。',
    protagonistProfile: '沈默，冷静克制的前巡捕。',
    globalGuidance: '白描为主，线索先于解释。',
  },
  architectureFiles: {
    premise: '一封旧港密信重启十年前的沉船案。',
    worldbuilding: '旧港码头、当铺与巡捕房三方角力。',
    synopsis: '沈默在雨夜受托重查旧案，借助陈九与林岚在码头和茶馆收集证据，最终查明真相。',
  },
  characterCards: [
    {
      name: '沈默',
      aliases: ['沈探员'],
      role: 'protagonist',
      gender: '男',
      age: 34,
      appearance: '瘦高，常穿灰风衣',
      personality: '冷静克制',
      background: '前租界巡捕，因旧案辞职',
      abilities: '卷宗推理与记忆力',
      motivation: '查清十年前沉船真相',
      relationships: [{ target: '陈九', relation: '合作查案的线人' }],
      arc: '从逃避旧案到直面幕后真凶',
      notes: '核心主角',
      currentState: {
        location: '旧港码头货仓',
        powerLevel: '凡人',
        physicalState: '肩部微伤',
        mentalState: '高度警觉',
        keyItems: '青铜账簿、匿名信',
        recentEvents: '从陈九处拿到青铜账簿',
        updatedAtChapter: 3,
      },
    },
    {
      name: '陈九',
      aliases: ['陈九爷', '老陈'],
      role: 'supporting',
      gender: '男',
      age: 48,
      appearance: '青布长衫，右手有旧疤',
      personality: '精明重诺',
      background: '旧港当铺掌柜，掌握码头暗线',
      abilities: '鉴宝与情报联络',
      motivation: '护住旧港伙计与账册',
      relationships: [{ target: '沈默', relation: '暗中提供线索' }],
      arc: '从独善其身到站队揭发',
      notes: '由本名与别名合并为一张卡',
      currentState: {
        location: '旧港当铺后院',
        powerLevel: '凡人',
        physicalState: '右肩带伤',
        mentalState: '谨慎戒备',
        keyItems: '备用铜钥匙',
        recentEvents: '交出青铜账簿并约定三日后再会',
        updatedAtChapter: 3,
      },
    },
  ],
  otherCharacters: [
    { name: '林岚', aliases: ['林姑娘'], evidenceChapters: [2, 3], role: 'supporting', note: '报馆记者，暗中调查船运公司' },
  ],
}

const DELTA_LIN_LAN = {
  characterCards: [
    {
      name: '林岚',
      aliases: ['林姑娘'],
      role: 'supporting',
      gender: '女',
      age: 26,
      appearance: '齐耳短发，背旧皮包',
      personality: '敏锐果断',
      background: '旧港报馆记者',
      abilities: '查证档案与采访',
      motivation: '公开沉船案真相',
      relationships: [{ target: '沈默', relation: '共享报社线索' }],
      arc: '从旁观记录到介入调查',
      notes: '第 2 章起出场',
      currentState: {
        location: '旧港报馆资料室',
        powerLevel: '凡人',
        physicalState: '疲惫但清醒',
        mentalState: '坚定',
        keyItems: '船运公司旧报纸剪报',
        recentEvents: '整理出十年前货船名单',
        updatedAtChapter: 3,
      },
    },
  ],
}

function i1370Reply(prompt) {
  if (prompt.includes('【导入推演受限补卡校正】')) return JSON.stringify(DELTA_LIN_LAN)
  if (prompt.includes('逆向推演出这部小说的完整设定体系')) return JSON.stringify(INFERRED_WITH_ALIASES)
  const batch = BLUEPRINT_BATCH.exec(prompt)
  if (batch) {
    return JSON.stringify({
      blueprints: batch[1].split('、').map(Number).map(chapterNumber => ({
        chapterNumber,
        title: `第${chapterNumber}章`,
        role: '发展',
        purpose: '推进旧港调查',
        keyEvents: chapterNumber === 1
          ? '沈默与陈九在码头密谈'
          : chapterNumber === 2
            ? '陈九爷与林姑娘在茶馆接头'
            : '老陈把青铜账簿交给沈默，林岚整理剪报',
        characters: chapterNumber === 1 ? ['沈默', '陈九'] : chapterNumber === 2 ? ['陈九爷', '林姑娘'] : ['老陈', '沈默', '林岚'],
        newCharacterCandidates: [],
        relationships: [],
        suspenseHook: '窗外有人盯梢',
      })),
    })
  }
  return inferenceReply(prompt)
}

export const I1370_SCENARIOS = {
  'i1370-import-aliases-proposal': {
    model: true,
    setup: seedEmptyBook,
    run: async context => {
      const { app, page, roots, fake, shoot } = context
      fake.replyReview(i1370Reply)
      const dialog = await openAuthorImport(app, page, EMPTY_BOOK, manuscript(roots, [
        [1, '雨夜码头'],
        [2, '茶馆密谈'],
        [3, '青铜账簿'],
      ]))
      await confirmAndWait(page, dialog, 3)

      const globalChat = fake.chats.find(chat => chat.messages.some(message => message.content.includes('逆向推演出这部小说的完整设定体系')))
      const globalPrompt = globalChat?.messages.map(message => message.content).join('\n') ?? ''
      assert.match(globalPrompt, /全书出场人物原始名录/u, 'Form 2A 全局推演应包含全书蓝图聚合名录')
      assert.match(globalPrompt, /林姑娘/u, '中间章出场角色名应进入全局推演上下文')

      await architecture.open(page)
      await architecture.openCast(page)
      const suggestions = stage.root(page).getByRole('region', { name: '待处理的角色建议' })
      await suggestions.waitFor({ state: 'visible' })
      const decisionCards = suggestions.locator('[data-kind="decision"]')
      assert.equal(await decisionCards.count(), 1, '蓝图阶段不应产生空壳目录提议，只保留 1 批导入角色提议')
      await decisionCards.getByRole('button', { name: /检查导入角色决策/u }).click()

      const select = decisionCards.getByRole('combobox', { name: /^采用方式：陈九/u })
      await select.waitFor({ state: 'visible' })
      const previewText = (await decisionCards.innerText()).replace(/\s+/gu, ' ').trim()
      assert.match(previewText, /陈九 · 配角/u)
      assert.match(previewText, /别名： 陈九爷 老陈/u)
      assert.match(previewText, /位置：旧港当铺后院/u)
      assert.match(previewText, /关键物品：备用铜钥匙/u)
      assert.match(previewText, /林岚 · 配角/u)
      assert.match(previewText, /别名： 林姑娘/u)
      await shoot('i1370-1-import-aliases-preview')

      await decisionCards.getByRole('button', { name: '接受这些决策' }).click()
      await suggestions.waitFor({ state: 'detached', timeout: 15_000 })

      await architecture.castRow(page, '陈九').click()
      await stage.root(page).getByRole('group', { name: '档案视图' }).getByRole('button', { name: '当前状态', exact: true }).click()
      const fields = await stateFields(page)
      const byLabel = Object.fromEntries(fields.map(field => [field.label, field.value]))
      assert.equal(byLabel['当前位置/阵营'], '旧港当铺后院')
      assert.equal(byLabel['关键道具/资源'], '备用铜钥匙')
      await shoot('i1370-2-adopted-cast')

      return { previewText, byLabel }
    },
  },
}
