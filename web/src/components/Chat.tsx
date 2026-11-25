import type { ChatTurn } from '../../../shared/types.ts'
import type { Failure } from '../api.ts'
import { useCountdown } from '../countdown.ts'

interface Props {
  talk: ChatTurn[]
  open: boolean // 刘看山's last line is a question the user can still answer
  answer: string
  onAnswer: (s: string) => void
  replying: boolean
  failed?: Failure // the last answer did not reach 看山; it is back in the box
  onSend: () => void
  onSkip: () => void
}

/** Why the answer did not get through, in words that point at the right next step (复核 R07). */
function failText(f: Failure, wait: number) {
  if (wait) return `${f.message}（${wait} 秒后可以再发）`
  if (f.code === 'network' || f.code === 'timeout' || f.code === 'gateway') return `${f.message}，你的话还在框里。`
  if (f.final) return `${f.message} 你的话还在框里，可以先聊到这。`
  return f.message || '看山没听清，再发一次？'
}

/** The chat under a fresh card: 刘看山's question, the user's answers, his replies (up to 3 rounds). */
export function Chat({ talk, open, answer, onAnswer, replying, failed, onSend, onSkip }: Props) {
  const wait = useCountdown(failed?.retryAt)
  return (
    <div className="chat">
      {talk.map((t, i) => (
        <p key={i} className={`line ${t.by}${t.ask ? ' asking' : ''}`}>
          {t.text}
        </p>
      ))}
      {replying ? (
        <p className="line kanshan typing" aria-label="看山在想">
          <i />
          <i />
          <i />
        </p>
      ) : null}
      {open && !replying ? (
        <>
          <textarea value={answer} onChange={(e) => onAnswer(e.target.value)} maxLength={300} rows={2} placeholder="想说就说，不想说可以跳过" />
          {failed ? (
            <p className="muted small" role="status">
              {failText(failed, wait)}
            </p>
          ) : null}
          <div className="row">
            <button className="btn ghost" onClick={onSkip}>
              {talk.some((t) => t.by === 'user') ? '先聊到这' : '先不说'}
            </button>
            <button className="btn primary" disabled={!answer.trim() || wait > 0} onClick={onSend}>
              {wait ? `${wait} 秒后再发` : '告诉看山'}
            </button>
          </div>
        </>
      ) : null}
    </div>
  )
}
