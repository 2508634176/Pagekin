import type { WritingLanguage } from './writing-language'
import {
  inspectWritingSkillMarkdown,
  type WritingSkillInspection,
  type WritingSkillStage,
} from './writing-skills'

export interface BuiltinSkillMetadata {
  name: string
  displayName?: string
  description: string
  whenToUse?: string
  version?: string
  allowedTools?: string[]
  argumentHint?: string
  userInvocable?: boolean
}

interface BuiltinWritingSkillDefinition {
  metadata: BuiltinSkillMetadata
  displayNameEn: string
  descriptionEn: string
  stage: WritingSkillStage
  localizedContent: Record<WritingLanguage, string>
}

const BUILTIN_WRITING_SKILL_DEFINITIONS: readonly BuiltinWritingSkillDefinition[] = [
  {
    metadata: {
      name: 'long-form-continuity',
      displayName: '长篇连续性与场景推进',
      description: '在规划和正文阶段守住作者事实、因果链、角色状态与伏笔进度。',
      version: '1.0.0',
    },
    displayNameEn: 'Long-form Continuity and Scene Progression',
    descriptionEn: 'Long-form continuity and scene progression',
    stage: 'planning',
    localizedContent: {
      'zh-CN': '以作者已经确认的事实为最高依据。持续核对因果链、角色状态和未回收的叙事线索。每个场景围绕角色的主动选择、选择的代价，以及故事状态发生的具体变化展开。',
      'en-US': 'Treat established author facts as authoritative. Track causality, character state, and unresolved narrative threads. Build each scene around a character choice, its cost, and a concrete change in the story state.',
    },
  },
  {
    metadata: {
      name: 'natural-prose-refinement',
      displayName: '自然语言润色',
      description: '在修稿阶段减少模板化表达，让动作、感官和句式服务于人物与场景。',
      version: '1.0.0',
    },
    displayNameEn: 'Natural Prose Refinement',
    descriptionEn: 'Natural prose refinement',
    stage: 'refinement',
    localizedContent: {
      'zh-CN': '在不改变作者事实和情节结果的前提下润色正文。用有选择的具体动作替代空泛概述，调整句式节奏，保持视角人物的语言质感，并删除元话术和重复的过渡表达。',
      'en-US': 'Revise the prose without changing author facts or plot outcomes. Replace generic summaries with selective concrete action, vary sentence rhythm, preserve the viewpoint voice, and remove meta commentary and repetitive transitions.',
    },
  },
  {
    metadata: {
      name: 'review-chapter',
      displayName: '章节审阅',
      description: '对指定章节进行全面的质量审阅，包括剧情逻辑、角色一致性、节奏感、伏笔呼应等多个维度。',
    },
    displayNameEn: 'Chapter Review',
    descriptionEn: 'Reviews a chapter for plot logic, character consistency, pacing, foreshadowing, and prose quality.',
    stage: 'review',
    localizedContent: {
      'zh-CN': `# 章节审阅

基于当前阶段提供的目标章节草稿、故事架构与既定事实，按以下五个维度逐项审阅：

## 1. 剧情逻辑
- 核对场景衔接是否顺畅，是否存在前后矛盾或无铺垫的跳步。
- 核对关键转折的因果链是否成立，人物动机能否支撑事件结果。

## 2. 角色一致性
- 核对人物决策与动作是否符合既有性格、立场与当前处境。
- 核对对话语气与用词是否贴合各角色的身份与关系。

## 3. 节奏感
- 检查冲突推进与缓冲铺垫的比例是否合适。
- 标出冗长重复的段落以及过于仓促的节点。

## 4. 伏笔与呼应
- 核对前文已埋设的线索是否获得恰当回应或推进。
- 检查本章新增的线索是否自然融入场景，不生硬抢戏。

## 5. 文笔与风格
- 评估描写是否具象克制，是否服务于视角人物的感受与场景目标。
- 核对叙述口吻是否与作品既定文风保持一致。

按维度给出 1-5 分评估、具体定位说明与可执行的修改建议，不捏造未在上下文中出现的设定。`,
      'en-US': `# Chapter Review

Review the target chapter draft against the provided story architecture and established author facts across five dimensions:

## 1. Plot logic
- Check whether scenes connect smoothly without contradictions or unsupported leaps.
- Verify that cause and effect hold for each turning point and outcome.

## 2. Character consistency
- Check whether actions and choices fit each character's established traits, goals, and current situation.
- Verify that dialogue keeps each speaker's distinct voice and relationship dynamics.

## 3. Pacing
- Evaluate the balance between tension, progression, and breathing room.
- Identify passages that drag or transitions that rush past key beats.

## 4. Foreshadowing and payoff
- Check whether open narrative threads receive timely progression or payoff.
- Verify that new clues grow naturally out of the scene.

## 5. Prose and style
- Assess whether imagery and concrete action serve the viewpoint character and scene goal.
- Check consistency with the project's established tone and style.

For each dimension, provide a 1-5 rating, specific evidence from the draft, and actionable revision suggestions without inventing unstated lore.`,
    },
  },
  {
    metadata: {
      name: 'brainstorm',
      displayName: '脑暴创意',
      description: '针对指定话题进行创意脑暴，生成多个创意方向和灵感。',
    },
    displayNameEn: 'Creative Brainstorming',
    descriptionEn: 'Generates multiple creative directions and ideas for a chosen topic.',
    stage: 'planning',
    localizedContent: {
      'zh-CN': `# 创意脑暴

以当前阶段提供的故事设定、世界观规则、角色关系与既有大纲为边界，围绕创作议题提出多组差异化构想。

## 输出要求
至少给出 5 个彼此独立的方向，每个方向包含：
1. **核心概念**：用一句话点明冲突或反转支点。
2. **展开构想**：用 100-200 字说明触发条件、推进路径与情绪落点。
3. **可行性评估**：按高、中、低分级，并说明依赖的前提或潜在代价。
4. **剧情融合度**：说明该构想如何承接既有设定、人物动机与未回收伏笔，避免与作者已确认事实冲突。`,
      'en-US': `# Creative Brainstorming

Generate distinct creative directions grounded in the provided project settings, world rules, character dynamics, and current story plan.

## Output format
Provide at least five genuinely distinct directions. For each direction, include:
1. **Concept**: one concise sentence naming the central hook or tension.
2. **Development**: 100-200 words outlining the trigger, escalation, and emotional turn.
3. **Feasibility**: high, medium, or low, noting required setup or narrative cost.
4. **Plot fit**: how the idea builds on established facts, character motives, and open threads without contradicting confirmed canon.`,
    },
  },
  {
    metadata: {
      name: 'character-analysis',
      displayName: '角色分析',
      description: '深入分析指定角色的性格、动机、角色弧、人物关系等。',
    },
    displayNameEn: 'Character Analysis',
    descriptionEn: 'Analyzes a character\'s personality, motivation, arc, and relationships in depth.',
    stage: 'planning',
    localizedContent: {
      'zh-CN': `# 角色深度分析

严格依据当前阶段提供的角色设定、故事架构与既定剧情事实，对目标角色进行结构化剖析，不擅自篡改作者事实。

## 分析维度
1. **核心性格特质**：提炼外在表现、内在底色及压力下的典型反应。
2. **深层动机**：区分角色表面目标与真正驱动行动的核心渴望或恐惧。
3. **角色弧推演**：结合当前剧情节点，梳理可信的成长、动摇或堕落轨迹。
4. **关系网络**：分析角色与关键人物之间的利益张力、情感依赖与认知错位。
5. **核心困境**：指出能够逼迫角色做出高代价选择的关键矛盾。
6. **辨识特征**：归纳语言习惯、动作细节与观察视角上的鲜明标记，便于正文持续落笔。`,
      'en-US': `# Character Analysis

Analyze the target character strictly from the provided character profiles, story architecture, and confirmed plot facts without altering author canon.

## Analysis dimensions
1. **Core traits**: surface behavior, underlying temperament, and habitual responses under pressure.
2. **Deep motivation**: the gap between stated goals and the core desire or fear driving choices.
3. **Character arc**: credible growth, fracture, or turning points supported by the current story plan.
4. **Relationship dynamics**: alliances, friction, emotional dependence, and blind spots with key cast members.
5. **Central dilemma**: the pressure that forces costly decisions and reveals character.
6. **Distinctive markers**: speech cadence, physical habits, and viewpoint filters that keep the voice recognizable on the page.`,
    },
  },
  {
    metadata: {
      name: 'continuity-check',
      displayName: '连续性检查',
      description: '检查小说中的设定一致性和连续性问题，发现矛盾和遗漏。',
    },
    displayNameEn: 'Continuity Check',
    descriptionEn: 'Checks the novel for continuity and setting inconsistencies, contradictions, and omissions.',
    stage: 'review',
    localizedContent: {
      'zh-CN': `# 连续性与一致性检查

基于当前阶段提供的章节正文、前序摘要、角色状态与故事设定，逐项排查矛盾、断层与遗漏。

## 检查项
1. **时间线一致性**：核对事件先后顺序、间隔时长与昼夜季节变化是否自洽。
2. **空间与地理一致性**：核对地点名称、方位距离与人物移动路径是否前后吻合。
3. **角色状态追踪**：核对伤势、随身物品、已知信息与能力限制是否被正确承接。
4. **世界观与设定遵守**：核对规则边界与代价设定是否出现违背或悄悄失效。
5. **伏笔与线索追踪**：区分已回收、推进中与长期搁置的线索，提示需要补齐的呼应。

以清晰的列表或表格呈现核查结果，逐条标注严重程度（严重 / 注意 / 正常）、冲突位置与最小修正建议。`,
      'en-US': `# Continuity Check

Audit the provided manuscript chapters, summaries, character states, and story architecture for contradictions, gaps, and dropped threads.

## Checkpoints
1. **Timeline**: verify event order, elapsed time, and seasonal or time-of-day cues.
2. **Geography and staging**: verify place names, travel distances, and physical layout consistency.
3. **Character state**: verify injuries, inventory, knowledge boundaries, and capability limits carry forward accurately.
4. **Worldbuilding rules**: flag any break or silent exception to established setting rules and costs.
5. **Foreshadowing and threads**: distinguish paid-off clues, active threads, and overdue setups that need attention.

Present findings in a clear table or structured list, labeling each item as critical, warning, or clear with concrete locations and minimal repair options.`,
    },
  },
  {
    metadata: {
      name: 'writing-coach',
      displayName: '写作教练',
      description: '提供专业的写作技巧指导和文笔改善建议。',
    },
    displayNameEn: 'Writing Coach',
    descriptionEn: 'Provides professional writing guidance and suggestions for improving prose.',
    stage: 'refinement',
    localizedContent: {
      'zh-CN': `# 写作教练

结合当前阶段提供的作品风格设定与正文片段，在不改变核心情节与作者事实的前提下，给出聚焦可落地的写作与修稿指导。

## 指导维度
- **叙述视角与信息控制**：收紧视角边界，避免全知越界与生硬解释。
- **场景与感官描写**：用精准动作、环境细节与克制意象替代抽象概括。
- **对话与潜台词**：强化人物语感差异，让停顿、回避与交锋承载潜台词。
- **句式与段落节奏**：依据情绪起伏调节长短句密度，保留必要的留白。
- **悬念与钩子**：在场景转折和章末保持明确的张力牵引。

针对当前文本最突出的 2-3 个问题指出症结，并给出简短的改写前后对比，保持原有题材气质与人设基调。`,
      'en-US': `# Writing Coach

Provide practical craft and revision guidance grounded in the project's established style and the provided draft text without altering core plot facts.

## Focus areas
- **Viewpoint discipline**: keep perception anchored in the chosen POV and trim intrusive explanation.
- **Concrete imagery**: favor selective action and sensory grounding over abstract summary.
- **Dialogue and subtext**: sharpen individual voice and let pauses, deflection, and friction carry unspoken stakes.
- **Sentence rhythm and pacing**: vary sentence length to match emotional tension and leave deliberate white space.
- **Scene hooks and turns**: sustain momentum across transitions and chapter endings.

Focus on the two or three highest-impact improvements in the current passage, illustrating each with a brief before-and-after example that respects the book's tone.`,
    },
  },
]

function formatBuiltinWritingSkillMarkdown(
  definition: BuiltinWritingSkillDefinition,
  language: WritingLanguage,
): string {
  const fields: Record<string, string | undefined> = {
    name: definition.metadata.name,
    display_name: definition.displayNameEn,
    description: definition.descriptionEn,
    version: definition.metadata.version,
    language: 'bilingual',
    stage: definition.stage,
  }
  const frontmatter = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    .join('\n')
  return `---\n${frontmatter}\n---\n${definition.localizedContent[language]}`
}

function inspectBuiltinWritingSkill(definition: BuiltinWritingSkillDefinition): WritingSkillInspection {
  const zhInspection = inspectWritingSkillMarkdown(formatBuiltinWritingSkillMarkdown(definition, 'zh-CN'))
  const enInspection = inspectWritingSkillMarkdown(formatBuiltinWritingSkillMarkdown(definition, 'en-US'))
  const reasons = [...new Set([...zhInspection.reasons, ...enInspection.reasons])]
  return {
    ...zhInspection,
    compatible: zhInspection.compatible && enInspection.compatible,
    reasons,
    utf8Bytes: Math.max(zhInspection.utf8Bytes, enInspection.utf8Bytes),
  }
}

export function getBuiltinWritingSkills() {
  return BUILTIN_WRITING_SKILL_DEFINITIONS.map(definition => ({
    metadata: { ...definition.metadata },
    content: definition.localizedContent['zh-CN'],
    writingSkill: inspectBuiltinWritingSkill(definition),
    localizedContent: { ...definition.localizedContent },
  }))
}

export function readBuiltinWritingSkill(name: string, language: WritingLanguage): string | undefined {
  const definition = BUILTIN_WRITING_SKILL_DEFINITIONS.find(entry => entry.metadata.name === name)
  if (!definition) return undefined
  return formatBuiltinWritingSkillMarkdown(definition, language)
}
