import { useState } from 'react'
import type { Story, StoryMatch } from '../../../shared/types.ts'
import { rarity } from '../store.ts'
import { dateOf, Icon, pad3, Stamp, tierIcon, Waves } from './Art.tsx'

const year = (t: number) => (t > 0 ? new Date(t * 1000).getFullYear() : null)

interface Props {
  no?: number
  date?: number // when the user collected it (ms)
  label: string
  photo: string
  photos?: string[] // extra shots of the same scene
  story: Story
  stamp?: boolean // the card has just been turned over: the postage stamp shows, then 已收录 is stamped
  unsaved?: boolean // only in this page's memory (IndexedDB refused it): 暂存, not 已收录
  match?: StoryMatch // found one step back from the photo: the card says so instead of passing it off as an exact match
}

/** e.g. 照片拍的是澳门巴黎人铁塔，这段故事发生在它的原型埃菲尔铁塔 */
export function matchLine(label: string, match?: StoryMatch) {
  if (!match || match.kind === 'exact' || !match.topic) return ''
  return match.kind === 'prototype' ? `照片拍的是${label}，这段故事发生在它的原型${match.topic}` : `还没人讲过${label}，这段讲的是${match.topic}`
}

/** The collectible, as a letter: the user's own photo + a stranger's words, verbatim, with credit and a way back to them. */
export function StoryCard({ no, date, label, photo, photos, story, stamp, unsaved, match }: Props) {
  const step = matchLine(label, match)
  const r = rarity(story.votes)
  const y = year(story.editTime)
  return (
    <article className={`card card-${r.key}${stamp ? ' landing' : ''}`}>
      <p className="card-meta">
        {no ? <span>No.{pad3(no)}</span> : null}
        {date ? <span>采集于 {dateOf(date)}</span> : null}
      </p>
      <div className="card-figure">
        <div className="mount">
          <img src={photo} alt={label} />
        </div>
        {photos?.length ? (
          <div className="card-extras">
            {photos.map((p, i) => (
              <img key={i} src={p} alt="" />
            ))}
          </div>
        ) : null}
        <Waves className="card-waves" />
        <Stamp r={r} votes={story.votes} size="lg" className="card-stamp" />
      </div>
      <h2 className={`card-label${label.length > 10 ? ' card-label-long' : ''}`}>{label}</h2>
      {step ? <p className="card-match">{step}</p> : null}
      <blockquote className={`excerpt${story.excerptTruncated ? ' excerpt-cut' : ''}`}>{story.excerpt}</blockquote>
      {/* the quote stops mid-sentence; said outside the quote so the quote stays the author's exact words (review 2026-11-24 B14) */}
      {story.excerptTruncated ? <p className="excerpt-more">节选未完，原文还有后续</p> : null}
      <div className="byline">
        {story.avatar ? <img className="avatar" src={story.avatar} alt="" referrerPolicy="no-referrer" /> : <span className="avatar avatar-empty" />}
        <span className="author">{story.author || '一位知乎用户'}</span>
        {y ? <span className="year">· {y}</span> : null}
        <span className="likes">
          <Icon name="thumb" />
          {story.votes} 赞
        </span>
      </div>
      <p className={`rarity-line line-${r.key}`}>
        <Icon name={tierIcon[r.key]} />
        <span>{r.line}</span>
      </p>
      <a className="source" href={story.url} target="_blank" rel="noopener noreferrer">
        {r.key === 'gold' ? '去知乎读完，送 TA 一个赞' : '去知乎读完 TA 的故事'} <span aria-hidden="true">→</span>
      </a>
      <span className={`seal${unsaved ? ' seal-unsaved' : ''}`} aria-hidden="true">
        {unsaved ? '暂存' : '已收录'}
      </span>
    </article>
  )
}

/**
 * Shown under a card that IndexedDB has not taken (private mode, storage full or blocked): say so plainly instead
 * of stamping 已收录, and offer to try again (review 2026-11-24 B03). Pending changes replay in order on retry.
 */
export function UnsavedNote({ onFlush }: { onFlush: () => Promise<boolean> }) {
  const [state, setState] = useState<'idle' | 'trying' | 'failed'>('idle')
  return (
    <div className="unsaved-note" role="status">
      <p>
        {state === 'failed' ? '还是没存上。' : '这张还没存好：'}
        这个浏览器暂时存不了，刷新或关掉页面就没了。
      </p>
      <button
        className="btn ghost small"
        disabled={state === 'trying'}
        onClick={async () => {
          setState('trying')
          setState((await onFlush()) ? 'idle' : 'failed')
        }}
      >
        {state === 'trying' ? '在存……' : '再存一次'}
      </button>
    </div>
  )
}
