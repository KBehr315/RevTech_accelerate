// The lesson's pieces as a learner sees them. Each interactive one calls
// onDone once the learner has used it fully (every card flipped, every item
// placed correctly…), which is what unlocks Continue (lessonModel.isInteractive).

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { TrainingBlock, TrainingContent } from '@/types/domain'
import { dragCategories, isCorrect, youtubeEmbed } from './lessonModel'

type PieceProps = { block: TrainingBlock; onDone: () => void }

/** One block, with whatever it needs from the draft (its picture or video). */
export function Piece({
  block,
  content,
  pictures,
  onDone,
}: PieceProps & { content: TrainingContent; pictures: Record<string, string> }) {
  const picture = block.media.startsWith('image:') ? pictures[block.media] : undefined
  switch (block.type) {
    case 'checklist':
      return <Checklist block={block} onDone={onDone} />
    case 'stat':
      return <Stat block={block} />
    case 'reveal':
      return <Reveal block={block} onDone={onDone} />
    case 'hotspot':
      return <Hotspot block={block} picture={picture} onDone={onDone} />
    case 'mistake_better':
      return <MistakeBetter block={block} onDone={onDone} />
    case 'info_cards':
      return <InfoCards block={block} />
    case 'timed_activity':
      return <TimedActivity block={block} onDone={onDone} />
    case 'flip_cards':
      return <FlipCards block={block} onDone={onDone} />
    case 'expandable':
      return <Expandable block={block} onDone={onDone} />
    case 'drag_drop':
      return <DragDrop block={block} onDone={onDone} />
    case 'multiple_choice':
      return <MultipleChoice block={block} onDone={onDone} />
    case 'diagram':
      return <Diagram block={block} />
    case 'image':
      return <Figure block={block} picture={picture} />
    case 'video':
      return <Video block={block} content={content} />
    default:
      return <TextBlock block={block} />
  }
}

const Paragraphs = ({ text, className = 'lp-body' }: { text: string; className?: string }) =>
  text ? (
    <>
      {text
        .split(/\n{2,}/)
        .filter((p) => p.trim())
        .map((p, i) => (
          <p key={i} className={className}>
            {p}
          </p>
        ))}
    </>
  ) : null

function TextBlock({ block }: { block: TrainingBlock }) {
  return (
    <div className="lp-piece">
      {block.heading && <h3 className="lp-h3">{block.heading}</h3>}
      <Paragraphs text={block.body} />
    </div>
  )
}

/** Heading and body above an interactive piece, and a hint of what to do. */
function Intro({ block, hint }: { block: TrainingBlock; hint?: string }) {
  return (
    <>
      {block.heading && <h3 className="lp-h3">{block.heading}</h3>}
      <Paragraphs text={block.body} />
      {hint && <p className="lp-instruction">{hint}</p>}
    </>
  )
}

/** Calls onDone the first time `done` becomes true. */
function useDoneWhen(done: boolean, onDone: () => void) {
  const called = useRef(false)
  useEffect(() => {
    if (done && !called.current) {
      called.current = true
      onDone()
    }
  }, [done, onDone])
}

function Checklist({ block, onDone }: PieceProps) {
  const [ticked, setTicked] = useState<Set<number>>(new Set())
  useDoneWhen(ticked.size === block.items.length, onDone)
  return (
    <div className="lp-piece lp-card">
      <Intro block={block} hint="Tick each item as you confirm it." />
      <ul className="lp-check">
        {block.items.map((item, i) => {
          const on = ticked.has(i)
          return (
            <li key={i}>
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                className={`lp-tick${on ? ' on' : ''}`}
                onClick={() =>
                  setTicked((prev) => {
                    const next = new Set(prev)
                    if (next.has(i)) next.delete(i)
                    else next.add(i)
                    return next
                  })
                }
              >
                {on ? '✓' : ''}
                <span className="sr-only">{item.title}</span>
              </button>
              <span>
                <strong>{item.title}</strong>
                {item.detail && <span className="lp-muted"> {item.detail}</span>}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Stat({ block }: { block: TrainingBlock }) {
  return (
    <div className="lp-piece lp-stat">
      <div className="lp-stat-num">{block.heading}</div>
      <div className="lp-stat-desc">{block.body}</div>
    </div>
  )
}

function Reveal({ block, onDone }: PieceProps) {
  const [open, setOpen] = useState(false)
  useDoneWhen(open, onDone)
  return (
    <button type="button" className={`lp-piece lp-reveal${open ? ' revealed' : ''}`} aria-expanded={open} onClick={() => setOpen(true)}>
      <span className="lp-reveal-label">{open ? 'Answer' : 'Think about it, then click to reveal'}</span>
      <span className="lp-reveal-q">{block.heading}</span>
      {open && <span className="lp-reveal-a">{block.body}</span>}
    </button>
  )
}

function Hotspot({ block, picture, onDone }: PieceProps & { picture?: string }) {
  const [viewed, setViewed] = useState<Set<number>>(new Set())
  const [current, setCurrent] = useState<number | null>(null)
  useDoneWhen(viewed.size === block.items.length, onDone)
  const open = (i: number) => {
    setCurrent(i)
    setViewed((prev) => new Set(prev).add(i))
  }
  const item = current === null ? null : block.items[current]
  return (
    <div className="lp-piece lp-card">
      <Intro block={block} hint="Click each numbered point to learn about it." />
      {picture ? (
        <div className="lp-hs-holder">
          <img src={picture} alt={block.heading || 'Diagram'} />
          {block.items.map((it, i) => (
            <button
              key={i}
              type="button"
              className={`lp-hs${viewed.has(i) ? ' viewed' : ''}`}
              style={{ left: `${clamp(it.x)}%`, top: `${clamp(it.y)}%` }}
              aria-label={`Point ${i + 1}: ${it.title}`}
              onClick={() => open(i)}
            >
              {i + 1}
            </button>
          ))}
        </div>
      ) : (
        <div className="lp-hs-list">
          {block.items.map((it, i) => (
            <button key={i} type="button" className={`lp-chip${viewed.has(i) ? ' viewed' : ''}`} onClick={() => open(i)}>
              {i + 1}. {it.title}
            </button>
          ))}
        </div>
      )}
      <div className="lp-hs-panel" aria-live="polite">
        {item ? (
          <div className="lp-hs-detail">
            <h4>{item.title}</h4>
            <p>{item.detail}</p>
          </div>
        ) : (
          <p className="lp-hs-placeholder">Select a point to see its details.</p>
        )}
        <p className="lp-hs-progress">
          {viewed.size} of {block.items.length} explored
        </p>
      </div>
    </div>
  )
}

const clamp = (n: number) => Math.min(97, Math.max(3, Number.isFinite(n) ? n : 50))

function MistakeBetter({ block, onDone }: PieceProps) {
  const [side, setSide] = useState<'mistake' | 'better'>('mistake')
  const [seenBetter, setSeenBetter] = useState(false)
  useDoneWhen(seenBetter, onDone)
  return (
    <div className="lp-piece">
      <Intro block={block} hint="Compare the common mistakes with the better way." />
      <div className="lp-toggle-bar" role="tablist">
        {(['mistake', 'better'] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={side === s}
            className={`lp-toggle-btn${side === s ? ' active' : ''}${s === 'better' ? ' good' : ' bad'}`}
            onClick={() => {
              setSide(s)
              if (s === 'better') setSeenBetter(true)
            }}
          >
            {s === 'mistake' ? '✕ Common mistake' : '✓ The better way'}
          </button>
        ))}
      </div>
      <div className={`lp-card lp-compare ${side}`} role="tabpanel">
        <ul className="lp-compare-list">
          {block.items.map((item, i) => (
            <li key={i}>{side === 'mistake' ? item.title : item.detail}</li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function InfoCards({ block }: { block: TrainingBlock }) {
  return (
    <div className="lp-piece">
      <Intro block={block} />
      <div className="lp-cards">
        {block.items.map((item, i) => (
          <div key={i} className="lp-demo">
            <div className="lp-num">{i + 1}</div>
            <h4>{item.title}</h4>
            <p>{item.detail}</p>
          </div>
        ))}
      </div>
    </div>
  )
}

function TimedActivity({ block, onDone }: PieceProps) {
  const total = block.seconds > 0 ? block.seconds : 60
  const [left, setLeft] = useState(total)
  const [state, setState] = useState<'ready' | 'running' | 'finished'>('ready')
  useDoneWhen(state === 'finished', onDone)
  useEffect(() => {
    if (state !== 'running') return
    const timer = setInterval(() => {
      setLeft((l) => {
        if (l <= 1) {
          setState('finished')
          return 0
        }
        return l - 1
      })
    }, 1000)
    return () => clearInterval(timer)
  }, [state])
  const r = 52
  const circumference = 2 * Math.PI * r
  return (
    <div className="lp-piece lp-card lp-timed">
      <Intro block={block} />
      <div className="lp-timer-ring" aria-live="polite" aria-label={`${left} seconds left`}>
        <svg width="120" height="120" viewBox="0 0 120 120" aria-hidden>
          <circle className="bg" cx="60" cy="60" r={r} />
          <circle className="fg" cx="60" cy="60" r={r} strokeDasharray={circumference} strokeDashoffset={circumference * (1 - left / total)} />
        </svg>
        <div className="lp-timer-num">{formatSeconds(left)}</div>
      </div>
      <div className="lp-center">
        {state === 'ready' && (
          <button type="button" className="lp-btn" onClick={() => setState('running')}>
            Start the timer
          </button>
        )}
        {state === 'running' && (
          <button type="button" className="lp-btn secondary" onClick={() => setState('finished')}>
            I'm done
          </button>
        )}
        {state === 'finished' && <p className="lp-good">Time's up. Nice work.</p>}
      </div>
    </div>
  )
}

const formatSeconds = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : String(s))

function FlipCards({ block, onDone }: PieceProps) {
  const [flipped, setFlipped] = useState<Set<number>>(new Set())
  const [everFlipped, setEverFlipped] = useState<Set<number>>(new Set())
  useDoneWhen(everFlipped.size === block.items.length, onDone)
  return (
    <div className="lp-piece">
      <Intro block={block} hint="Click each card to flip it." />
      <div className="lp-flip-grid">
        {block.items.map((item, i) => {
          const on = flipped.has(i)
          return (
            <button
              key={i}
              type="button"
              className={`lp-flip${on ? ' flipped' : ''}`}
              aria-pressed={on}
              onClick={() => {
                setFlipped((prev) => {
                  const next = new Set(prev)
                  if (next.has(i)) next.delete(i)
                  else next.add(i)
                  return next
                })
                setEverFlipped((prev) => new Set(prev).add(i))
              }}
            >
              <span className="lp-flip-inner">
                <span className="lp-flip-face lp-flip-front" aria-hidden={on}>
                  <span className="lp-flip-title">{item.title}</span>
                  <span className="lp-flip-hint">Click to flip</span>
                </span>
                <span className="lp-flip-face lp-flip-back" aria-hidden={!on}>
                  <span>{item.detail}</span>
                </span>
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function Expandable({ block, onDone }: PieceProps) {
  const [open, setOpen] = useState<Set<number>>(new Set())
  const [seen, setSeen] = useState<Set<number>>(new Set())
  useDoneWhen(seen.size === block.items.length, onDone)
  return (
    <div className="lp-piece">
      <Intro block={block} hint="Open each item to read more." />
      {block.items.map((item, i) => {
        const on = open.has(i)
        return (
          <div key={i} className={`lp-acc${on ? ' open' : ''}`}>
            <button
              type="button"
              className="lp-acc-head"
              aria-expanded={on}
              onClick={() => {
                setOpen((prev) => {
                  const next = new Set(prev)
                  if (next.has(i)) next.delete(i)
                  else next.add(i)
                  return next
                })
                setSeen((prev) => new Set(prev).add(i))
              }}
            >
              <span className={`lp-num${seen.has(i) ? ' seen' : ''}`}>{seen.has(i) ? '✓' : i + 1}</span>
              <span className="lp-acc-title">{item.title}</span>
              <span className="lp-chev" aria-hidden>
                ▾
              </span>
            </button>
            {on && (
              <div className="lp-acc-body">
                <Paragraphs text={item.detail} className="" />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/**
 * Sort items into categories: drag them, or click an item then a category
 * (which also works from the keyboard). Wrong placements bounce back.
 */
function DragDrop({ block, onDone }: PieceProps) {
  const categories = dragCategories(block)
  const [placed, setPlaced] = useState<Record<number, string>>({})
  const [selected, setSelected] = useState<number | null>(null)
  const [wrong, setWrong] = useState<number | null>(null)
  useDoneWhen(Object.keys(placed).length === block.items.length, onDone)

  const drop = (i: number, category: string) => {
    setSelected(null)
    if (block.items[i].detail.trim() === category) {
      setPlaced((prev) => ({ ...prev, [i]: category }))
      setWrong(null)
    } else {
      setWrong(i)
    }
  }
  const waiting = block.items.map((_, i) => i).filter((i) => !(i in placed))

  return (
    <div className="lp-piece lp-card">
      <Intro block={block} hint="Drag each item into the right group, or click an item and then a group." />
      <div className="lp-dd-pool" aria-label="Items to sort">
        {waiting.map((i) => (
          <button
            key={i}
            type="button"
            draggable
            onDragStart={(e) => e.dataTransfer.setData('text/plain', String(i))}
            className={`lp-chip${selected === i ? ' selected' : ''}${wrong === i ? ' wrong' : ''}`}
            aria-pressed={selected === i}
            onClick={() => setSelected(selected === i ? null : i)}
          >
            {block.items[i].title}
          </button>
        ))}
        {!waiting.length && <p className="lp-good">All sorted correctly.</p>}
      </div>
      {wrong !== null && <p className="lp-bad" role="status">Not quite. "{block.items[wrong].title}" belongs in another group. Try again.</p>}
      <div className="lp-dd-groups">
        {categories.map((category) => (
          <div
            key={category}
            className={`lp-dd-group${selected !== null ? ' ready' : ''}`}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              const i = Number(e.dataTransfer.getData('text/plain'))
              if (Number.isInteger(i)) drop(i, category)
            }}
          >
            <button type="button" className="lp-dd-title" disabled={selected === null} onClick={() => selected !== null && drop(selected, category)}>
              {category}
            </button>
            {Object.entries(placed)
              .filter(([, c]) => c === category)
              .map(([i]) => (
                <span key={i} className="lp-chip placed">
                  ✓ {block.items[Number(i)].title}
                </span>
              ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function MultipleChoice({ block, onDone }: PieceProps) {
  const multi = block.correct.length > 1
  const [chosen, setChosen] = useState<number[]>([])
  const [checked, setChecked] = useState(false)
  useDoneWhen(checked, onDone)
  const right = isCorrect(block.correct, chosen)
  return (
    <div className="lp-piece lp-card">
      {block.heading && <h3 className="lp-h3">{block.heading}</h3>}
      <Paragraphs text={block.body} />
      <p className="lp-instruction">{multi ? 'Choose all that apply, then check your answer.' : 'Choose one answer, then check it.'}</p>
      <Choices
        name={block.id}
        choices={block.items.map((i) => i.title)}
        multi={multi}
        chosen={chosen}
        locked={checked}
        correct={checked ? block.correct : undefined}
        onChange={setChosen}
        explain={(i) => (checked && (chosen.includes(i) || block.correct.includes(i)) ? block.items[i].detail : '')}
      />
      {!checked ? (
        <button type="button" className="lp-btn" disabled={!chosen.length} onClick={() => setChecked(true)}>
          Check answer
        </button>
      ) : (
        <p className={right ? 'lp-good' : 'lp-bad'} role="status">
          {right ? 'Correct.' : 'Not quite. The right answer is highlighted.'}
        </p>
      )}
    </div>
  )
}

/** Radio buttons or checkboxes, shared by the lesson's questions and the knowledge check. */
export function Choices({
  name,
  choices,
  multi,
  chosen,
  locked,
  correct,
  onChange,
  explain,
}: {
  name: string
  choices: string[]
  multi: boolean
  chosen: number[]
  locked: boolean
  correct?: number[]
  onChange: (next: number[]) => void
  explain?: (i: number) => string
}) {
  return (
    <div className="lp-choices" role={multi ? 'group' : 'radiogroup'}>
      {choices.map((choice, i) => {
        const on = chosen.includes(i)
        const state = correct ? (correct.includes(i) ? ' right' : on ? ' wrong' : '') : ''
        const note = explain?.(i)
        return (
          <label key={i} className={`lp-choice${on ? ' on' : ''}${state}`}>
            <input
              type={multi ? 'checkbox' : 'radio'}
              name={name}
              checked={on}
              disabled={locked}
              onChange={() => onChange(multi ? (on ? chosen.filter((c) => c !== i) : [...chosen, i]) : [i])}
            />
            <span>
              {choice}
              {note && <span className="lp-choice-note">{note}</span>}
            </span>
          </label>
        )
      })}
    </div>
  )
}

/** A process flow in RevTech colours: numbered steps joined by arrows. */
function Diagram({ block }: { block: TrainingBlock }) {
  return (
    <figure className="lp-piece lp-dg">
      {block.heading && <h3 className="lp-h3">{block.heading}</h3>}
      <Paragraphs text={block.body} />
      <ol className="lp-flow">
        {block.items.map((item, i) => (
          <li key={i}>
            <span className="lp-flow-num">{i + 1}</span>
            <strong>{item.title}</strong>
            {item.detail && <span>{item.detail}</span>}
          </li>
        ))}
      </ol>
    </figure>
  )
}

function Figure({ block, picture }: { block: TrainingBlock; picture?: string }) {
  return (
    <figure className="lp-piece lp-fig">
      {block.heading && <h3 className="lp-h3">{block.heading}</h3>}
      {picture ? <img src={picture} alt={block.heading || block.body || 'Picture'} /> : <div className="lp-missing">Picture not available</div>}
      {block.body && <figcaption>{block.body}</figcaption>}
    </figure>
  )
}

function Video({ block, content }: { block: TrainingBlock; content: TrainingContent }) {
  const video = content.videos.find((v) => v.ref === block.media)
  const embed = video ? youtubeEmbed(video.url) : null
  let player: ReactNode = <div className="lp-missing">Video not available</div>
  if (embed) {
    player = (
      <div className="lp-video-frame">
        <iframe
          src={embed}
          title={block.heading || video?.note || 'Video'}
          allow="accelerometer; encrypted-media; gyroscope; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </div>
    )
  } else if (video) {
    player = (
      <a className="lp-btn secondary" href={video.url} target="_blank" rel="noreferrer">
        Watch the video (opens in a new tab)
      </a>
    )
  }
  return (
    <figure className="lp-piece lp-video">
      {block.heading && <h3 className="lp-h3">{block.heading}</h3>}
      {player}
      {(block.body || video?.note) && <figcaption>{block.body || video?.note}</figcaption>}
    </figure>
  )
}
