// The interactive lesson, as a learner takes it: a navy sidebar with progress
// and numbered sections, one section at a time, Continue unlocking once the
// learner has used each interactive piece, then the knowledge check and a
// certificate. In preview nothing is recorded, and the sidebar can jump to any
// section so a reviewer can look around.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useWorkspace } from '@/components/client/workspace'
import { useLessonPictures, useTrainingDraft } from '@/hooks/useTraining'
import { useAuthStore } from '@/store/authStore'
import type { TrainingContent } from '@/types/domain'
import { isInteractive, lessonSteps, PASSING_SCORE, scoreQuiz, type QuizResult, type Step } from './lessonModel'
import { Choices, Piece } from './Pieces'
import './player.css'

/** /c/:slug/training/:draftId/play: a draft's lesson in preview. */
export function LessonPlayerPage() {
  const { draftId } = useParams()
  const { client } = useWorkspace()
  const navigate = useNavigate()
  const profile = useAuthStore((s) => s.profile)
  const { data: draft, isLoading } = useTrainingDraft(draftId!)
  const pictures = useLessonPictures(draft?.content)
  const close = useCallback(() => navigate('..', { relative: 'path' }), [navigate])

  if (isLoading) return <p className="text-sm text-slate-500">Loading…</p>
  if (!draft?.content || draft.status !== 'ready' || !draft.outputs.includes('lesson')) {
    return (
      <p className="text-sm text-slate-600">
        This draft has no lesson to play yet.{' '}
        <Link to=".." relative="path" className="text-brand-700 underline">
          Back to the draft
        </Link>
      </p>
    )
  }
  return (
    <LessonPlayer
      content={draft.content}
      clientName={client.name}
      learnerName={profile?.full_name || 'Learner'}
      pictures={pictures}
      preview
      onClose={close}
    />
  )
}

type Props = {
  content: TrainingContent
  clientName: string
  learnerName: string
  pictures: Record<string, string>
  preview: boolean
  onClose: () => void
  passing?: number
}

export function LessonPlayer({ content, clientName, learnerName, pictures, preview, onClose, passing = PASSING_SCORE }: Props) {
  const steps = useMemo(() => lessonSteps(content), [content])
  const numbered = steps.filter((s) => s.kind === 'section').length
  const [current, setCurrent] = useState(0)
  const [reached, setReached] = useState(0)
  const [completed, setCompleted] = useState<Set<number>>(new Set())
  const [done, setDone] = useState<Set<string>>(new Set())
  const [finished, setFinished] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  const markDone = useCallback((id: string) => setDone((prev) => (prev.has(id) ? prev : new Set(prev).add(id))), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const go = (i: number) => {
    setCurrent(i)
    setReached((r) => Math.max(r, i))
    root.current?.scrollTo?.({ top: 0 })
  }
  const complete = (i: number) => setCompleted((prev) => new Set(prev).add(i))
  const next = (i: number) => {
    complete(i)
    if (i + 1 < steps.length) go(i + 1)
    else setFinished(true)
  }

  const percent = Math.round((completed.size / Math.max(steps.length, 1)) * 100)
  const stepTitle = (s: Step) => (s.kind === 'intro' ? 'Before You Begin' : s.kind === 'quiz' ? 'Knowledge Check' : content.sections[s.index].heading)
  const nextLabel = (i: number) => {
    const following = steps[i + 1]
    if (!following) return 'Finish'
    if (following.kind === 'quiz') return 'Continue to Knowledge Check'
    return following.kind === 'section' ? `Continue to Section ${following.number}` : 'Continue'
  }

  return (
    <div className="lp" ref={root} role="dialog" aria-modal="true" aria-label={content.title}>
      <div className="lp-topbar">
        {preview && <span className="lp-preview-tag">Preview — nothing is recorded</span>}
        <button type="button" className="lp-close" onClick={onClose}>
          ✕ Close
        </button>
      </div>
      <div className="lp-app">
        <nav className="lp-side" aria-label="Sections">
          <div className="lp-logo">
            <img src="/revtech-logo.png" alt="RevTech" />
          </div>
          <h1>{content.title}</h1>
          <div className="lp-prog-label">
            <span>Your progress</span>
            <span>{percent}%</span>
          </div>
          <div className="lp-prog-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
            <div className="lp-prog-fill" style={{ width: `${percent}%` }} />
          </div>
          <ul className="lp-nav">
            {steps.map((s, i) => {
              const locked = !preview && i > reached
              const state = i === current && !finished ? ' active' : completed.has(i) ? ' done' : locked ? ' locked' : ''
              return (
                <li key={i}>
                  <button
                    type="button"
                    className={`lp-nav-item${state}`}
                    disabled={locked}
                    aria-current={i === current && !finished ? 'step' : undefined}
                    onClick={() => {
                      setFinished(false)
                      go(i)
                    }}
                  >
                    <span className="lp-badge">{completed.has(i) ? '✓' : s.kind === 'section' ? s.number : s.kind === 'intro' ? 'i' : '?'}</span>
                    <span>{stepTitle(s)}</span>
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="lp-foot">
            Built for {clientName} by RevTech.
            <br />
            Questions about this training? Contact your training administrator.
          </div>
        </nav>

        <main className="lp-main">
          {finished ? (
            <Finished content={content} clientName={clientName} learnerName={learnerName} preview={preview} onReview={() => { setFinished(false); go(0) }} />
          ) : (
            steps.map((s, i) => (
              <section key={i} className="lp-section" hidden={i !== current} aria-labelledby={`lp-title-${i}`}>
                {s.kind === 'intro' && (
                  <>
                    <div className="lp-eyebrow">Before You Begin</div>
                    <h2 className="lp-title" id={`lp-title-${i}`}>
                      {content.title}
                    </h2>
                    <div className="lp-sub">
                      {[content.duration_minutes ? `About ${content.duration_minutes} minutes` : '', content.audience ? `For ${content.audience}` : '']
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                    {content.summary && <p className="lp-body lp-lead">{content.summary}</p>}
                    {content.objectives.length > 0 && (
                      <div className="lp-card">
                        <h4>By the end of this training, you will be able to:</h4>
                        <ul className="lp-check">
                          {content.objectives.map((o, j) => (
                            <li key={j}>
                              <span className="lp-tick on static" aria-hidden>
                                ✓
                              </span>
                              <span>{o}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <Continue label={nextLabel(i)} remaining={0} onBack={i > 0 ? () => go(i - 1) : undefined} onNext={() => next(i)} />
                  </>
                )}

                {s.kind === 'section' && (
                  <>
                    <div className="lp-eyebrow">
                      Section {s.number} of {numbered}
                    </div>
                    <h2 className="lp-title" id={`lp-title-${i}`}>
                      {content.sections[s.index].heading}
                    </h2>
                    <div className="lp-pieces">
                      {content.sections[s.index].blocks.map((block) => (
                        <Piece key={block.id} block={block} content={content} pictures={pictures} onDone={() => markDone(block.id)} />
                      ))}
                    </div>
                    <Continue

                      label={nextLabel(i)}
                      remaining={content.sections[s.index].blocks.filter((b) => isInteractive(b) && !done.has(b.id)).length}
                      onBack={i > 0 ? () => go(i - 1) : undefined}
                      onNext={() => next(i)}
                    />
                  </>
                )}

                {s.kind === 'quiz' && (
                  <KnowledgeCheck
                    content={content}
                    titleId={`lp-title-${i}`}
                    passing={passing}
                    clientName={clientName}
                    learnerName={learnerName}
                    preview={preview}
                    onBack={i > 0 ? () => go(i - 1) : undefined}
                    onPassed={() => complete(i)}
                  />
                )}
              </section>
            ))
          )}
        </main>
      </div>
    </div>
  )
}

function Continue({
  label,
  remaining,
  onBack,
  onNext,
}: {
  label: string
  remaining: number
  onBack?: () => void
  onNext: () => void
}) {
  return (
    <div className="lp-continue">
      {onBack && (
        <button type="button" className="lp-btn secondary" onClick={onBack}>
          Back
        </button>
      )}
      <button type="button" className="lp-btn" disabled={remaining > 0} onClick={onNext}>
        {label}
      </button>
      {remaining > 0 && (
        <span className="lp-hint">
          Finish the {remaining === 1 ? 'activity' : `${remaining} activities`} above to continue.
        </span>
      )}
    </div>
  )
}

function KnowledgeCheck({
  content,
  titleId,
  passing,
  clientName,
  learnerName,
  preview,
  onBack,
  onPassed,
}: {
  content: TrainingContent
  titleId: string
  passing: number
  clientName: string
  learnerName: string
  preview: boolean
  onBack?: () => void
  onPassed: () => void
}) {
  const [answers, setAnswers] = useState<Record<string, number[]>>({})
  const [result, setResult] = useState<QuizResult | null>(null)
  const quiz = content.quiz
  const answered = quiz.filter((q) => answers[q.id]?.length).length
  const needed = Math.ceil((quiz.length * passing) / 100)

  const submit = () => {
    const r = scoreQuiz(quiz, answers, passing)
    setResult(r)
    if (r.passed) onPassed()
  }

  return (
    <>
      <div className="lp-eyebrow">Final Step</div>
      <h2 className="lp-title" id={titleId}>
        Knowledge Check
      </h2>
      <div className="lp-sub">
        {quiz.length} question{quiz.length === 1 ? '' : 's'} · {passing}% ({needed} of {quiz.length}) required to complete this training
      </div>
      {quiz.map((q, i) => (
        <div key={q.id} className="lp-card lp-question">
          <h4>
            {i + 1}. {q.question}
          </h4>
          {q.correct.length > 1 && <p className="lp-instruction">Choose all that apply.</p>}
          <Choices
            name={`quiz-${q.id}`}
            choices={q.choices}
            multi={q.correct.length > 1}
            chosen={answers[q.id] ?? []}
            locked={!!result}
            correct={result ? q.correct : undefined}
            onChange={(next) => setAnswers((prev) => ({ ...prev, [q.id]: next }))}
          />
          {result && q.explanation && <p className="lp-explain">{q.explanation}</p>}
        </div>
      ))}

      {!result ? (
        <div className="lp-continue">
          {onBack && (
            <button type="button" className="lp-btn secondary" onClick={onBack}>
              Back
            </button>
          )}
          <button type="button" className="lp-btn" disabled={answered < quiz.length} onClick={submit}>
            Submit Answers
          </button>
          {answered < quiz.length && (
            <span className="lp-hint">
              Answer all {quiz.length} questions, then submit. ({answered} of {quiz.length} answered)
            </span>
          )}
        </div>
      ) : (
        <div className="lp-results" role="status">
          <div className={`lp-score ${result.passed ? 'pass' : 'fail'}`}>
            <div className="lp-score-num">{result.percent}%</div>
            <div>
              <strong>{result.passed ? 'You passed.' : 'Not quite there yet.'}</strong>
              <p>
                You answered {result.right} of {result.total} correctly. {result.passed ? '' : `You need ${result.needed} to pass. Review the explanations above, then try again.`}
              </p>
            </div>
          </div>
          {result.passed ? (
            <Certificate title={content.title} clientName={clientName} learnerName={learnerName} percent={result.percent} preview={preview} />
          ) : (
            <div className="lp-continue">
              <button
                type="button"
                className="lp-btn"
                onClick={() => {
                  setAnswers({})
                  setResult(null)
                }}
              >
                Try again
              </button>
            </div>
          )}
        </div>
      )}
    </>
  )
}

/** The end of a lesson without a knowledge check. */
function Finished({
  content,
  clientName,
  learnerName,
  preview,
  onReview,
}: {
  content: TrainingContent
  clientName: string
  learnerName: string
  preview: boolean
  onReview: () => void
}) {
  return (
    <section className="lp-section">
      <div className="lp-eyebrow">Complete</div>
      <h2 className="lp-title">You've finished this training</h2>
      <Certificate title={content.title} clientName={clientName} learnerName={learnerName} preview={preview} />
      <div className="lp-continue">
        <button type="button" className="lp-btn secondary" onClick={onReview}>
          Review from the start
        </button>
      </div>
    </section>
  )
}

function Certificate({
  title,
  clientName,
  learnerName,
  percent,
  preview,
}: {
  title: string
  clientName: string
  learnerName: string
  percent?: number
  preview: boolean
}) {
  const date = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
  return (
    <div className="lp-cert-wrap">
      <div className="lp-cert">
        {preview && <div className="lp-cert-preview">Preview — not a record of completion</div>}
        <img src="/revtech-logo.png" alt="RevTech" className="lp-cert-logo" />
        <div className="lp-cert-kicker">Certificate of Completion</div>
        <div className="lp-cert-small">This certifies that</div>
        <div className="lp-cert-name">{learnerName}</div>
        <div className="lp-cert-small">has successfully completed</div>
        <div className="lp-cert-title">{title}</div>
        <div className="lp-cert-meta">
          {clientName} · {date}
          {percent !== undefined && ` · Score ${percent}%`}
        </div>
      </div>
      <button type="button" className="lp-btn secondary lp-no-print" onClick={() => window.print()}>
        Print certificate
      </button>
    </div>
  )
}
