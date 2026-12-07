// The lesson player's rules, kept apart from its screens so they can be tested:
// which steps a lesson has, which pieces the learner must use before Continue
// unlocks, and how the knowledge check is scored.

import type { TrainingBlock, TrainingContent, TrainingQuestion } from '@/types/domain'

/** Until the editor's Settings tab lets a Training Administrator choose one. */
export const PASSING_SCORE = 80

export type Step =
  | { kind: 'intro' }
  | { kind: 'section'; index: number; number: number }
  | { kind: 'quiz' }

/** "Before you begin" (when there's a summary), each section with lesson pieces, then the knowledge check. */
export function lessonSteps(content: TrainingContent): Step[] {
  const steps: Step[] = []
  if (content.summary || content.objectives.length) steps.push({ kind: 'intro' })
  let number = 0
  content.sections.forEach((section, index) => {
    if (section.blocks.length) steps.push({ kind: 'section', index, number: ++number })
  })
  if (content.quiz.length) steps.push({ kind: 'quiz' })
  return steps
}

/** Pieces the learner has to use (open, flip, answer…) before they can continue. */
export function isInteractive(block: TrainingBlock): boolean {
  switch (block.type) {
    case 'reveal':
    case 'timed_activity':
      return true
    case 'multiple_choice':
      return block.items.length >= 2 && block.correct.length > 0
    case 'checklist':
    case 'flip_cards':
    case 'expandable':
    case 'hotspot':
    case 'mistake_better':
    case 'drag_drop':
      return block.items.length > 0
    default:
      return false
  }
}

/** True when the chosen answers are the right ones, no more and no fewer. */
export function isCorrect(correct: number[], chosen: number[]): boolean {
  return correct.length === chosen.length && correct.every((c) => chosen.includes(c))
}

export type QuizResult = { right: number; total: number; percent: number; needed: number; passed: boolean }

export function scoreQuiz(quiz: TrainingQuestion[], answers: Record<string, number[]>, passing = PASSING_SCORE): QuizResult {
  const total = quiz.length
  const right = quiz.filter((q) => isCorrect(q.correct, answers[q.id] ?? [])).length
  const needed = Math.ceil((total * passing) / 100)
  return { right, total, percent: total ? Math.round((right / total) * 100) : 100, needed, passed: right >= needed }
}

/** The categories of a drag & drop piece, in the order they first appear. */
export function dragCategories(block: TrainingBlock): string[] {
  return [...new Set(block.items.map((i) => i.detail.trim()).filter(Boolean))]
}

/**
 * A privacy-friendly embed address for a YouTube link, or null for anything
 * else (those open in a new tab instead).
 */
export function youtubeEmbed(url: string): string | null {
  try {
    const u = new URL(url)
    const host = u.hostname.replace(/^www\.|^m\./, '')
    let id: string | null = null
    if (host === 'youtu.be') id = u.pathname.slice(1)
    else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      if (u.pathname === '/watch') id = u.searchParams.get('v')
      else id = u.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)/)?.[1] ?? null
    }
    return id && /^[\w-]{6,20}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null
  } catch {
    return null
  }
}
