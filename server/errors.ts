import type { ApiErrorCode } from '../shared/types.ts'

const errors = {
  server_busy: [503, '现在一起找故事的人有点多，稍后用这些照片再试。'],
  budget_exhausted: [503, '查找额度暂时用完，仍可翻看图鉴。'],
  service_unavailable: [503, '查找暂时不可用，已收录的卡还可以看。'],
  upstream_timeout: [504, '这次等得有点久，照片还在，可以再试。'],
  upstream_invalid: [502, '看山这次没读明白，可以再试。'],
  invalid_request: [400, '这批内容没能读取，重新查找试试。'],
  rate_limited: [429, '看山跑累了，过几分钟再来吧'],
  zhihu_busy: [503, '知乎那边有点忙，等几秒再试'],
  internal: [500, '出了点问题，再试一次'],
} as const satisfies Record<ApiErrorCode, readonly [number, string]>

export class ApiError extends Error {
  readonly status
  constructor(readonly code: ApiErrorCode, readonly retryAfterSeconds?: number, message: string = errors[code][1]) {
    super(message)
    this.status = errors[code][0]
  }
}
