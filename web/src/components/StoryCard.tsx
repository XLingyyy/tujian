import type { Story } from '../../../shared/types.ts'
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
}

/** The collectible, as a letter: the user's own photo + a stranger's words, verbatim, with credit and a way back to them. */
export function StoryCard({ no, date, label, photo, photos, story, stamp }: Props) {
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
      <blockquote className="excerpt">{story.excerpt}</blockquote>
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
        {r.key === 'gold' ? '去知乎读完，点下第一个赞' : '去知乎读完 TA 的故事'} <span aria-hidden="true">→</span>
      </a>
      <span className="seal" aria-hidden="true">
        已收录
      </span>
    </article>
  )
}
