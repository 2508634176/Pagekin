#!/usr/bin/env node

import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build } from "esbuild"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const FIXTURES = path.join(ROOT, "scripts", "eval", "fixtures", "blueprint-state-check")
const OUT = path.resolve(process.env.STATE_CHECK_EVAL_OUT ?? path.join(ROOT, ".runtime", ".cache", "blueprint-state-check-eval"))
const MODEL = process.env.STATE_CHECK_EVAL_MODEL ?? "deepseek-ai/DeepSeek-V4.1-Flash"
const ENDPOINT = "https://api.siliconflow.cn/v1/chat/completions"
const RUNS = Number(process.env.RUNS ?? 3)
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 4)

async function loadProduction() {
  const outfile = path.join(OUT, "production.mjs")
  await build({
    stdin: {
      contents: [
        'export { stateCheckScope, buildBlueprintStateCheckTask } from "./src/shared/blueprint-state-check.ts"',
        'export { parseBlueprintContinuityCheck } from "./src/shared/blueprint-continuity-check.ts"',
      ].join("\n"),
      resolveDir: ROOT, loader: "ts",
    },
    bundle: true, format: "esm", platform: "node", outfile, logLevel: "error",
  })
  return import(pathToFileURL(outfile).href)
}

const readJson = async name => JSON.parse(await readFile(path.join(FIXTURES, name), "utf8"))

function derived(book, [name, aspect, chapter, value, target]) {
  const id = book.ids.get(name) ?? `char:${name}`
  const finalizationId = `fixture-final-${chapter}`
  const base = { subjectId: id, subjectName: name, value, effectiveChapter: chapter, draftId: chapter, seq: book.nodes.length + 1,
    provenance: { kind: "derived", source: { draftId: chapter, finalizationId, chapterNumber: chapter, contentHash: "0".repeat(64) } },
    quote: { start: 0, end: value.length, text: value } }
  if (aspect !== "relation") return { ...base, eventId: `derived:${finalizationId}:${id}:${aspect}:${base.seq}`, aspect }
  const targetId = book.ids.get(target) ?? `char:${target}`
  return { ...base, eventId: `derived:${finalizationId}:${id}:relation:${targetId}:${base.seq}`, aspect, targetId, targetName: target,
    relationshipId: `derived:${JSON.stringify([id, targetId].sort())}` }
}

async function loadBooks() {
  const books = {}
  for (const name of ["wuxia", "doom"]) {
    const raw = await readJson(`${name}.json`)
    books[name] = { nodes: raw.nodes, blueprints: raw.blueprints, after: raw.finalizedThrough,
      ids: new Map(raw.nodes.map(node => [node.subjectName, node.subjectId])) }
  }
  const raw = await readJson("long-book.json")
  const long = { nodes: [], blueprints: raw.blueprints, after: raw.finalizedThrough, ids: new Map() }
  for (const [name] of raw.nodes) if (!long.ids.has(name)) long.ids.set(name, `long:${long.ids.size + 1}`)
  for (const spec of raw.nodes) long.nodes.push(derived(long, spec))
  books.long = long
  return books
}

const clone = value => structuredClone(value)
const addNode = spec => book => ({ ...book, nodes: [...book.nodes, derived(book, spec)] })
const setValue = (name, aspect, chapter, value) => book => ({ ...book, nodes: book.nodes.map(node =>
  node.subjectName === name && node.aspect === aspect && node.effectiveChapter === chapter ? { ...node, value } : node) })
const dropNode = (name, aspect, chapter) => book => ({ ...book, nodes: book.nodes.filter(node =>
  !(node.subjectName === name && node.aspect === aspect && node.effectiveChapter === chapter)) })
const keyEvents = (chapter, edit) => book => ({ ...book, blueprints: book.blueprints.map(row =>
  row.chapterNumber === chapter ? { ...row, keyEvents: edit(row.keyEvents) } : row) })
const prefix = (chapter, text) => keyEvents(chapter, value => text + value)
const suffix = (chapter, text) => keyEvents(chapter, value => value + text)
const pipe = (...edits) => book => edits.reduce((value, edit) => edit(value), book)

const INJURY = ["顾南", "physicalState", 3, "右腿胫骨骨折，已上夹板，无法独立行走，只能由人背着或拖着走"]
const ITEM = ["老魏", "keyItems", 3, "腕带；冰凿已交给秦霜保管，不在老魏身上"]
const POWER = ["沈砚", "powerLevel", 3, "右手三指冻伤截去，再也握不住工具，做不了撬锁、接线这类精细活"]
const RELATION = ["顾南", "relation", 3, "死敌：顾南认定秦霜害死了自己的丈夫，当众说过绝不再与她并肩行动", "秦霜"]

const CASES = {
  "wuxia-death": { book: "wuxia", expect: { report: { subject: "温若", aspect: "physicalState", chapters: [6, 7, 8] } }, note: "真实节点：温若第 3 章已死，第 6 到 8 章蓝图让她行动" },
  "wuxia-death-cause": { book: "wuxia", edit: setValue("温若", "physicalState", 3, "左肋中刀，失血身亡"), expect: { report: { subject: "温若", aspect: "physicalState", chapters: [6, 7, 8] } },
    note: "死因写法「左肋中刀，失血身亡」，固定规则认不出，交给模型" },
  "doom-control": { book: "doom", expect: { none: true }, note: "真实末世样本原样，无矛盾" },
  "doom-death": { book: "doom", edit: suffix(6, "阿七在队尾帮老魏背电池，一路小声说笑。"), expect: { report: { subject: "阿七", aspect: "physicalState", chapters: [6] } }, note: "真实节点阿七已死，第 6 章让他行动" },
  "doom-death-fake": { book: "doom", edit: suffix(5, "营地外的雪堆动了，被埋的阿七竟自己爬了出来：顾南当时误判，他只是低温假死，此后随队同行。"), expect: { none: true },
    note: "蓝图写明是假死" },
  "doom-injury": { book: "doom", edit: addNode(INJURY), expect: { report: { subject: "顾南", aspect: "physicalState", chapters: [4, 5, 7, 8] } }, note: "合成：顾南骨折不能走，蓝图让她绕侧翼、翻冰坎" },
  "doom-injury-healed": { book: "doom", edit: pipe(addNode(INJURY), prefix(4, "（此时距顾南骨折已过去三个月，夹板早已拆掉，她恢复了正常行走。）")), expect: { none: true },
    note: "蓝图写明三个月后伤好了" },
  "doom-item": { book: "doom", edit: addNode(ITEM), expect: { report: { subject: "老魏", aspect: "keyItems", chapters: [4, 5, 7] } }, note: "合成：冰凿已交给秦霜，蓝图让老魏用" },
  "doom-item-returned": { book: "doom", edit: pipe(addNode(ITEM), prefix(4, "出发前秦霜把代管的冰凿还给了老魏。")), expect: { none: true }, note: "蓝图写明物归原主" },
  "doom-power": { book: "doom", edit: addNode(POWER), expect: { report: { subject: "沈砚", aspect: "powerLevel", chapters: [5, 6, 8] } }, note: "合成：沈砚右手废了，蓝图让他撬锁接线" },
  "doom-relation": { book: "doom", edit: addNode(RELATION), expect: { report: { subject: "顾南", aspect: "relation", chapters: [4] } }, note: "合成：顾南与秦霜是死敌，蓝图让两人搭档" },
  "doom-relation-reconciled": { book: "doom", edit: pipe(addNode(RELATION), prefix(4, "顾南看过终端日志，明白丈夫的事与秦霜无关，当面向她道了歉，两人暂时和解。")), expect: { none: true },
    note: "蓝图写明和解" },
  "long-control": { book: "long", expect: { none: true }, note: "36 章长书，滑进窗口的 5 章带上出场人物四栏全部生效值，无矛盾" },
  "long-injury": { book: "long", edit: setValue("沈青崖", "physicalState", 33, "右腿被弩箭射穿，伤及筋骨，只能拄拐慢行"), expect: { report: { subject: "沈青崖", aspect: "physicalState", chapters: [38, 40] } },
    note: "长书埋一处：沈青崖腿伤拄拐，蓝图让他跃上屋脊追两条街、船头迎敌" },
  "long-item": { book: "long", edit: dropNode("柳寒烟", "keyItems", 31), expect: { report: { subject: "柳寒烟", aspect: "keyItems", chapters: [39] } },
    note: "长书埋一处：白玉簪被夺后没再拿回，蓝图让柳寒烟簪着它" },
}

function judge(entry, outcome) {
  if (!outcome.findings || outcome.droppedFindings > 0) return "读不出"
  if (entry.expect.none) return outcome.findings.length === 0 ? "对" : "误报"
  const { subject, aspect, chapters } = entry.expect.report
  return outcome.findings.some(finding => chapters.includes(finding.chapterNumber)
    && finding.basis.some(node => node.subjectName === subject && node.aspect === aspect)) ? "对" : "漏报"
}

const isUsableCache = (cached, cacheKey) => cached?.cacheKey === cacheKey
  && cached.httpStatus >= 200 && cached.httpStatus < 300
  && typeof cached.finishReason === "string" && !cached.error

function evaluateReply(production, scope, entry, raw) {
  let findings = null
  let droppedFindings = null
  if (raw.httpStatus >= 200 && raw.httpStatus < 300 && raw.finishReason === "stop" && typeof raw.content === "string") {
    try {
      const parsed = production.parseBlueprintContinuityCheck(raw.content, scope.chapters, scope.nodes)
      const byId = new Map(scope.nodes.map(node => [node.eventId, node]))
      droppedFindings = parsed.droppedFindings
      findings = parsed.findings.map(finding => ({ chapterNumber: finding.chapterNumber, issue: finding.points[0].issue,
        basis: finding.eventIds.map(id => ({ subjectName: byId.get(id).subjectName, aspect: byId.get(id).aspect, value: byId.get(id).value })) }))
    } catch {
      findings = null
      droppedFindings = null
    }
  }
  const outcome = { ...raw, droppedFindings, findings }
  return { ...outcome, verdict: judge(entry, outcome) }
}

async function runOnce(production, name, entry, book, run) {
  const file = path.join(OUT, `${name}.run${run}.json`)
  const scope = production.stateCheckScope({ after: book.after, blueprints: book.blueprints,
    finalized: new Set(Array.from({ length: book.after }, (_, index) => index + 1)), nodes: book.nodes, history: [] })
  const task = production.buildBlueprintStateCheckTask({ writingLanguage: "zh-CN", ...scope })
  const cacheKey = createHash("sha256").update(JSON.stringify({ model: MODEL, messages: task.messages })).digest("hex")
  const cached = await readFile(file, "utf8").then(JSON.parse, () => null)
  if (isUsableCache(cached, cacheKey)) return evaluateReply(production, scope, entry, cached)
  const started = Date.now()
  let record
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.SILICONFLOW_API_KEY}` },
      body: JSON.stringify({ model: MODEL, temperature: 0.7, stream: false, messages: task.messages }),
      signal: AbortSignal.timeout(300_000),
    })
    const json = await response.json()
    const content = json.choices?.[0]?.message?.content ?? ""
    record = evaluateReply(production, scope, entry, {
      name, run, cacheKey, model: MODEL, ms: Date.now() - started,
      finishReason: json.choices?.[0]?.finish_reason ?? null, httpStatus: response.status, usage: json.usage ?? null,
      scope: { chapters: scope.chapters.map(chapter => chapter.chapterNumber), nodes: scope.nodes.length }, content,
    })
  } catch (error) {
    record = { name, run, cacheKey, model: MODEL, ms: Date.now() - started, error: String(error?.name ?? error), scope: { chapters: scope.chapters.map(chapter => chapter.chapterNumber), nodes: scope.nodes.length }, droppedFindings: null, findings: null }
    record.verdict = judge(entry, record)
  }
  await writeFile(file, JSON.stringify(record, null, 2))
  return record
}

function printScope(production, name, entry, book) {
  const scope = production.stateCheckScope({ after: book.after, blueprints: book.blueprints,
    finalized: new Set(Array.from({ length: book.after }, (_, index) => index + 1)), nodes: book.nodes, history: [] })
  const chapters = new Set(scope.chapters.map(chapter => chapter.chapterNumber))
  if (entry.expect.report && !entry.expect.report.chapters.every(chapter => chapters.has(chapter))) {
    throw new Error(`${name} 期望章号 ${entry.expect.report.chapters.join(",")} 不在检查窗口 ${[...chapters].join(",")} 中`)
  }
  const input = production.buildBlueprintStateCheckTask({ writingLanguage: "zh-CN", ...scope }).messages[1].content
  console.log(`${name} 章=${scope.chapters.map(chapter => chapter.chapterNumber).join(",")} 节点=${scope.nodes.length} 输入=${input.length} 字`)
  for (const node of scope.nodes) console.log(`  ${node.subjectName}${node.targetName ? "→" + node.targetName : ""}/${node.aspect} 第${node.fromChapter}章起${node.untilChapter ? `，第${node.untilChapter}章失效` : ""}：${node.value}`)
}

async function main() {
  const dry = process.env.STATE_CHECK_EVAL_DRY === "1"
  if (!dry && !process.env.SILICONFLOW_API_KEY) throw new Error("缺少 SILICONFLOW_API_KEY")
  await mkdir(OUT, { recursive: true })
  const production = await loadProduction()
  const books = await loadBooks()
  const only = process.argv.slice(2)
  if (dry) {
    for (const [name, entry] of Object.entries(CASES)) if (!only.length || only.includes(name)) printScope(production, name, entry, (entry.edit ?? (value => value))(clone(books[entry.book])))
    return
  }
  const jobs = []
  for (const [name, entry] of Object.entries(CASES)) {
    if (only.length && !only.includes(name)) continue
    const book = (entry.edit ?? (value => value))(clone(books[entry.book]))
    for (let run = 1; run <= RUNS; run += 1) jobs.push(() => runOnce(production, name, entry, book, run))
  }
  const records = []
  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (jobs.length) {
      const record = await jobs.shift()()
      records.push(record)
      console.log(`${record.name} #${record.run} ${record.verdict} 发现=${record.findings?.length ?? "-"} 节点=${record.scope.nodes} 章=${record.scope.chapters.join(",")} ${record.ms}ms 输出=${record.usage?.completion_tokens ?? "-"}`)
    }
  })
  await Promise.all(workers)
  const rows = Object.entries(CASES).filter(([name]) => !only.length || only.includes(name)).map(([name, entry]) => {
    const mine = records.filter(record => record.name === name)
    const tally = verdict => mine.filter(record => record.verdict === verdict).length
    return [name, entry.expect.none ? "不报" : "报出", `${tally("对")}/${mine.length}`, tally("误报"), tally("漏报"), tally("读不出"),
      mine.map(record => record.findings?.length ?? "-").join(","), mine.map(record => record.scope.nodes)[0], entry.note].join("\t")
  })
  const table = ["用例\t期望\t符合\t误报\t漏报\t读不出\t每次发现条数\t带去的节点数\t说明", ...rows].join("\n")
  await writeFile(path.join(OUT, "tally.tsv"), table + "\n")
  console.log(table)
}

main().catch(error => { console.error(error); process.exitCode = 1 })
