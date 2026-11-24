import { Icon } from './Art.tsx'

export interface Shot {
  big: string // sent to identify (<=1024px JPEG)
  thumb: string // kept on the card (<=480px JPEG)
}

export const MAX_SHOTS = 3

interface Props {
  shots: Shot[]
  processing: boolean // a photo is still being resized: no scan, no more photos until it is in
  note: string
  onNote: (s: string) => void
  onRemove: (i: number) => void
  onMain: (i: number) => void
  onAddCamera: () => void
  onAddAlbum: () => void
  onGo: () => void
  onCancel: () => void
}

/** Before a scan: the main shot, up to two more of the same scene, and an optional line from the user. */
export function Stager({ shots, processing, note, onNote, onRemove, onMain, onAddCamera, onAddAlbum, onGo, onCancel }: Props) {
  const [main, ...rest] = shots
  return (
    <div className="stager">
      {main ? (
        <div className="shot-main mount">
          <img src={main.thumb} alt="" />
          <span className="shot-tag">主角</span>
          {shots.length > 1 ? (
            <button className="shot-x" aria-label="移除这张" onClick={() => onRemove(0)}>
              ×
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="shot-row">
        {rest.map((s, i) => (
          <div key={i} className="shot-mini">
            <button className="shot-pick" aria-label="设为主角" onClick={() => onMain(i + 1)}>
              <img src={s.thumb} alt="" />
            </button>
            <button className="shot-x" aria-label="移除这张" onClick={() => onRemove(i + 1)}>
              ×
            </button>
          </div>
        ))}
        {shots.length < MAX_SHOTS ? (
          <div className="shot-add">
            <button disabled={processing} onClick={onAddCamera}>
              <Icon name="camera" />
              {processing ? '在收照片……' : '拍一张'}
            </button>
            <button disabled={processing} onClick={onAddAlbum}>
              <Icon name="picture" />
              相册
            </button>
          </div>
        ) : null}
      </div>
      <p className="hint">可以再加周围的环境或别的角度，看山会看得更明白。点小图可以换主角。</p>
      <textarea
        value={note}
        onChange={(e) => onNote(e.target.value)}
        maxLength={100}
        rows={2}
        placeholder="想跟看山说点什么？比如它是谁给你的，或者想看什么样的故事（可以不写）"
      />
      <div className="row">
        <button className="btn ghost" onClick={onCancel}>
          重新选
        </button>
        <button className="btn primary grow" disabled={processing} onClick={onGo}>
          {processing ? '等照片收好……' : '让看山去找'}
        </button>
      </div>
    </div>
  )
}
