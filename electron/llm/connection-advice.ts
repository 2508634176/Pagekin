import type { MessageKey } from '../../src/i18n/messages/en-US'

interface AdviceRule {
  advice: MessageKey
  status?: (status: number) => boolean
  reply?: 'web-page' | RegExp
}

const WEB_PAGE = /^\s*<(?:!doctype|html)\b/iu
const NO_FUNDS = /(?<![a-z])balance(?![a-z])|insufficient[_ ](?:\w+[_ ])?(?:quota|credits?|funds)|余额|额度不足|欠费/iu
const MENTIONS_MODEL = /(?<!\/[^\s"]*)model/iu
const NOT_CHINESE = String.raw`[^\p{Script=Han}，。；]{0,80}`
const NO_SUCH_MODEL = new RegExp([
  String.raw`${MENTIONS_MODEL.source}(?:[_ ]not[_ ](?:found|exist)|\b.{0,80}\b(?:does not exist|isn't included in))`,
  `模型(?:名称|代码)?${NOT_CHINESE}不存在`,
  `^(?![^]*(?:权限|无权))[^]*没有找到(?:这个|该|名为)?${NOT_CHINESE}的?模型`,
].join('|'), 'iu')
const NOT_ENABLED = /subscription\b.{0,20}\b(?:ended|expired|required)\b|requires global regions/iu
const TRAINING_NOT_ALLOWED = /allow paid endpoints that train on request data/iu
const FREE_MODEL_ONLY_IN_OPENCODE = /free models work in opencode\b/iu
const notServerFault = (status: number) => status < 500
const is = (...statuses: number[]) => (status: number) => statuses.includes(status)

const RULES: readonly AdviceRule[] = [
  { advice: 'error.modelRequestHttp', status: is(407) },
  { advice: 'error.connectionTestNoBalance', status: is(402) },
  { advice: 'error.connectionTestNoBalance', reply: NO_FUNDS },
  { advice: 'error.connectionTestNoBalance', status: is(429), reply: /insufficient/iu },
  { advice: 'error.connectionTestFreeModelOpenCodeOnly', status: is(429), reply: FREE_MODEL_ONLY_IN_OPENCODE },
  { advice: 'error.connectionTestRateLimited', status: is(429) },
  { advice: 'error.connectionTestNotEnabled', status: is(403), reply: NOT_ENABLED },
  { advice: 'error.connectionTestNotEnabled', status: is(400), reply: TRAINING_NOT_ALLOWED },
  { advice: 'error.connectionTestModelNotFound', reply: NO_SUCH_MODEL },
  { advice: 'error.connectionTestKeyRejected', status: is(401) },
  { advice: 'error.connectionTestWebPage', status: notServerFault, reply: 'web-page' },
  { advice: 'error.connectionTestKeyRejected', status: is(403) },
  { advice: 'error.connectionTestNoBalance', status: notServerFault, reply: /quota/iu },
  { advice: 'error.connectionTestModelNotFound', status: is(404), reply: MENTIONS_MODEL },
  { advice: 'error.connectionTestAddressNotFound', status: is(404) },
]

export function connectionAdvice({ status, body }: { status: number; body: string }): MessageKey {
  const webPage = WEB_PAGE.test(body)
  const matches = ({ status: statusFits, reply }: AdviceRule) => (statusFits?.(status) ?? true)
    && (reply === undefined || (reply === 'web-page' ? webPage : !webPage && reply.test(body)))
  return RULES.find(matches)?.advice ?? 'error.modelRequestHttp'
}
