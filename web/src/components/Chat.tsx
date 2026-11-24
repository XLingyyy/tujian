import type { ChatTurn } from '../../../shared/types.ts'

interface Props {
  talk: ChatTurn[]
  open: boolean // 刘看山's last line is a question the user can still answer
  answer: string
  onAnswer: (s: string) => void
  replying: boolean
  failed: boolean
  onSend: () => void
  onSkip: () => void
}

/** The chat under a fresh card: 刘看山's question, the user's answers, his replies (up to 3 rounds). */
export function Chat({ talk, open, answer, onAnswer, replying, failed, onSend, onSkip }: Props) {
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
              看山没听清，再发一次？
            </p>
          ) : null}
          <div className="row">
            <button className="btn ghost" onClick={onSkip}>
              {talk.some((t) => t.by === 'user') ? '先聊到这' : '先不说'}
            </button>
            <button className="btn primary" disabled={!answer.trim()} onClick={onSend}>
              告诉看山
            </button>
          </div>
        </>
      ) : null}
    </div>
  )
}
