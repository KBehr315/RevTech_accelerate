import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { TrainingBlock, TrainingContent } from '@/types/domain'
import { LessonPlayer } from './LessonPlayer'
import { isCorrect, lessonSteps, scoreQuiz, youtubeEmbed } from './lessonModel'

const block = (id: string, type: TrainingBlock['type'], extra: Partial<TrainingBlock> = {}): TrainingBlock => ({
  id,
  type,
  heading: '',
  body: '',
  items: [],
  correct: [],
  seconds: 0,
  media: '',
  citations: [],
  label: 'source',
  ...extra,
})

const content: TrainingContent = {
  title: 'Posting a journal entry',
  audience: 'GL accountants',
  duration_minutes: 15,
  summary: 'How Meridian posts manual journal entries.',
  objectives: ['Post a journal entry'],
  sections: [
    {
      heading: 'Why it matters',
      blocks: [
        block('t1', 'text', { body: 'Manual entries need support.' }),
        block('r1', 'reveal', { heading: 'Who approves?', body: 'The controller.' }),
      ],
      slides: [],
    },
    { heading: 'Slides only', blocks: [], slides: [] },
    {
      heading: 'Doing it',
      blocks: [
        block('f1', 'flip_cards', {
          items: [
            { title: 'FB50', detail: 'Enter G/L document', x: 0, y: 0 },
            { title: 'FB03', detail: 'Display document', x: 0, y: 0 },
          ],
        }),
      ],
      slides: [],
    },
  ],
  quiz: [
    { id: 'q1', question: 'Which app posts?', choices: ['FB50', 'FB03'], correct: [0], explanation: 'FB50 posts.', citations: [], label: 'source' },
    { id: 'q2', question: 'Who approves?', choices: ['Anyone', 'The controller'], correct: [1], explanation: '', citations: [], label: 'source' },
  ],
  review_notes: [],
  sources: [],
  videos: [],
}

describe('lessonModel', () => {
  it('skips sections that have no lesson pieces', () => {
    expect(lessonSteps(content)).toEqual([
      { kind: 'intro' },
      { kind: 'section', index: 0, number: 1 },
      { kind: 'section', index: 2, number: 2 },
      { kind: 'quiz' },
    ])
  })

  it('scores exact answers only', () => {
    expect(isCorrect([0, 2], [2, 0])).toBe(true)
    expect(isCorrect([0, 2], [0])).toBe(false)
    expect(isCorrect([1], [1, 2])).toBe(false)
    expect(scoreQuiz(content.quiz, { q1: [0], q2: [0] }, 80)).toMatchObject({ right: 1, total: 2, needed: 2, passed: false, percent: 50 })
    expect(scoreQuiz(content.quiz, { q1: [0], q2: [1] }, 80)).toMatchObject({ passed: true, percent: 100 })
  })

  it('embeds YouTube links and nothing else', () => {
    expect(youtubeEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')
    expect(youtubeEmbed('https://youtu.be/dQw4w9WgXcQ')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')
    expect(youtubeEmbed('https://example.com/watch?v=dQw4w9WgXcQ')).toBeNull()
    expect(youtubeEmbed('not a url')).toBeNull()
  })
})

describe('LessonPlayer', () => {
  const play = (preview = false) =>
    render(<LessonPlayer content={content} clientName="Meridian" learnerName="Pat Lee" pictures={{}} preview={preview} onClose={vi.fn()} />)

  it('unlocks Continue only after the interactive pieces are used, then certifies a pass', async () => {
    const user = userEvent.setup()
    play()

    await user.click(screen.getByRole('button', { name: 'Continue to Section 1' }))
    const toSection2 = screen.getByRole('button', { name: 'Continue to Section 2' })
    expect(toSection2).toBeDisabled()
    expect(toSection2.parentElement).toHaveTextContent('Finish the activity above to continue.')

    await user.click(screen.getByRole('button', { name: /click to reveal/i }))
    expect(screen.getByText('The controller.')).toBeInTheDocument()
    expect(toSection2).toBeEnabled()
    await user.click(toSection2)

    const toQuiz = screen.getByRole('button', { name: 'Continue to Knowledge Check' })
    expect(toQuiz).toBeDisabled()
    const cards = screen.getAllByRole('button', { name: /click to flip/i })
    await user.click(cards[0])
    expect(toQuiz).toBeDisabled()
    await user.click(cards[1])
    expect(toQuiz).toBeEnabled()
    await user.click(toQuiz)

    const submit = screen.getByRole('button', { name: 'Submit Answers' })
    expect(submit).toBeDisabled()
    await user.click(screen.getByRole('radio', { name: 'FB50' }))
    await user.click(screen.getByRole('radio', { name: 'Anyone' }))
    await user.click(submit)
    expect(screen.getByText('Not quite there yet.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await user.click(screen.getByRole('radio', { name: 'FB50' }))
    await user.click(screen.getByRole('radio', { name: 'The controller' }))
    await user.click(screen.getByRole('button', { name: 'Submit Answers' }))
    expect(screen.getByText('You passed.')).toBeInTheDocument()
    expect(screen.getByText('Pat Lee')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100')
  })

  it('locks sections not reached yet, except in preview', () => {
    const { unmount } = play(false)
    expect(screen.getByRole('button', { name: /Knowledge Check/ })).toBeDisabled()
    expect(screen.queryByText(/nothing is recorded/)).not.toBeInTheDocument()
    unmount()
    play(true)
    expect(screen.getByRole('button', { name: /Knowledge Check/ })).toBeEnabled()
    expect(screen.getByText(/nothing is recorded/)).toBeInTheDocument()
  })
})
