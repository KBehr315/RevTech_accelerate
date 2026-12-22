// Writing training in Claude yourself (db/migrations/00114). The platform can't
// call RevTech's Claude Team plan, so a person carries the work across: these
// jobs build the package they paste into Claude, then read the answer they
// paste back and put it through the same checks as a draft written here.

import type { Handler, JobContext } from '../queue.ts'
import {
  buildPrompt,
  buildRevisionPrompt,
  DRAFT_SCHEMA,
  findPart,
  finalize,
  finalizeRevision,
  revisionSchema,
  SYSTEM_PROMPT,
  type Block,
  type Draft,
  type Item,
  type Part,
  type PartKind,
  type Question,
  type Slide,
  type Source,
  type Video,
} from './draft.ts'
import { loadSources } from './generate.ts'

/** Something wrong with the pasted answer that the person can fix by pasting again. */
export class AnswerError extends Error {}

/** How long to wait for newly uploaded documents to be read before building the package without them. */
const READ_WAIT_MS = 5 * 60_000
/** Pictures aren't attached to a package, so their bytes are never read. */
const noBytes = async () => Buffer.alloc(0)
const PICTURE_NOTE = ' (a picture, attached above)'
const PICTURE_HANDOFF = ' (a picture: attach this file to your message if Claude should see it)'

/** The text to paste into Claude: who it is, the request, and the exact answer format. */
export function handoffText(request: string, schema: object, what: string): string {
  return [
    `I'm building training in RevTech's training platform. Please write ${what} following the instructions below, and answer in the exact format described at the end, because the platform reads your answer automatically.`,
    `<instructions>\n${SYSTEM_PROMPT}\n</instructions>`,
    `<request>\n${request.replaceAll(PICTURE_NOTE, PICTURE_HANDOFF)}\n</request>`,
    [
      'How to answer:',
      '- Reply with one JSON object and nothing else, inside a single ```json code block.',
      '- It must follow this JSON Schema exactly: every field present, no extra fields.',
      "- If it's too long for one reply, stop at a natural point. When I say \"continue\", carry on exactly where you stopped, in a new ```json code block, without repeating anything.",
      '```json',
      JSON.stringify(schema),
      '```',
    ].join('\n'),
  ].join('\n\n')
}

/**
 * The JSON in a pasted answer. Accepts one code block, an answer continued
 * across several (joined in order), or bare JSON with text around it.
 */
export function parseAnswer(text: string): unknown {
  // Each block without the line break before its closing fence, so a value split across replies joins up.
  const blocks = [...text.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```/g)].map((m) => m[1])
  const candidates = blocks.length > 1 ? [blocks.join(''), ...blocks] : [...blocks]
  const first = text.indexOf('{')
  const last = text.lastIndexOf('}')
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1))
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate)
    } catch {
      // Try the next reading.
    }
  }
  throw new AnswerError(
    "Claude's answer couldn't be read. Copy all of it, from the first { to the last }. If Claude stopped part-way, say \"continue\" in Claude and paste every part, in order.",
  )
}

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v))
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const strs = (v: unknown) => list(v).map(str).filter(Boolean)
const int = (v: unknown) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0)
const ints = (v: unknown) => list(v).map(int)
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

const item = (v: unknown): Item => {
  const o = obj(v)
  return { title: str(o.title), detail: str(o.detail), x: int(o.x), y: int(o.y) }
}
const block = (v: unknown): Block => {
  const o = obj(v)
  return {
    type: (str(o.type) || 'text') as Block['type'],
    heading: str(o.heading),
    body: str(o.body),
    items: list(o.items).map(item),
    correct: ints(o.correct),
    seconds: int(o.seconds),
    media: str(o.media),
    citations: strs(o.citations),
  }
}
const slide = (v: unknown): Slide => {
  const o = obj(v)
  return { title: str(o.title), bullets: strs(o.bullets), notes: str(o.notes), media: str(o.media), citations: strs(o.citations) }
}
const question = (v: unknown): Question => {
  const o = obj(v)
  return { question: str(o.question), choices: strs(o.choices), correct: ints(o.correct), explanation: str(o.explanation), citations: strs(o.citations) }
}

/** A pasted draft in the shape finalize() expects, with anything missing filled in empty. */
export function normalizeDraft(raw: unknown): Draft {
  const o = obj(raw)
  const sections = list(o.sections)
  if (!sections.length) {
    throw new AnswerError("That doesn't look like a training draft: it has no sections. Copy Claude's whole answer and paste it again.")
  }
  return {
    title: str(o.title) || 'Untitled training',
    audience: str(o.audience),
    duration_minutes: int(o.duration_minutes),
    summary: str(o.summary),
    objectives: strs(o.objectives),
    sections: sections.map((s) => {
      const so = obj(s)
      return { heading: str(so.heading), blocks: list(so.blocks).map(block), slides: list(so.slides).map(slide) }
    }),
    quiz: list(o.quiz).map(question),
    review_notes: strs(o.review_notes),
    other_companies: strs(o.other_companies),
  }
}

/** A pasted rewrite of one piece. Accepts the piece on its own as well as wrapped in { part, … }. */
export function normalizeRevision(raw: unknown, kind: PartKind): { part: Part; review_notes: string[]; other_companies: string[] } {
  const o = obj(raw)
  const inner = 'part' in o ? obj(o.part) : o
  if (!Object.keys(inner).length) throw new AnswerError("That doesn't look like a rewritten piece. Copy Claude's whole answer and paste it again.")
  const part = kind === 'block' ? block(inner) : kind === 'slide' ? slide(inner) : question(inner)
  return { part, review_notes: strs(o.review_notes), other_companies: strs(o.other_companies) }
}

type DraftTarget = {
  id: string
  client_id: string
  brief: string
  outputs: string[]
  pieces: string[]
  asset_ids: string[]
  videos: Video[]
  client_name: string
  other_clients: string[]
}

const PASTED = 'Claude (pasted in)'

/** prepare_training_handoff: reads the documents as the requester and stores the package. */
export function prepareTrainingHandoff({ pause }: { pause?: (ms: number) => Promise<void> } = {}): Handler {
  const wait = pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  return async (job, ctx) => {
    const { db } = ctx
    const draftId = String(job.payload.draft_id)
    const [target] = (await db.query<DraftTarget>('select * from public.training_draft_to_write($1)', [draftId])).rows
    if (!target) return { skipped: 'The draft no longer exists.' }

    await db.query('select public.save_training_draft($1, $2, $3)', [draftId, 'queued', 'Getting your documents ready…'])
    const { sources, unread } = await loadSources(ctx, target.asset_ids, noBytes, wait, READ_WAIT_MS)
    const prompt = buildPrompt(target, { name: target.client_name, otherClients: target.other_clients }, sources, target.videos)
    const text = handoffText(prompt.text, DRAFT_SCHEMA, 'a training draft')
    const pictures = sources.filter((s) => s.image).length
    const detail = [
      'Ready to copy into Claude.',
      unread.length ? `Not read yet, so left out: ${unread.join(', ')}.` : '',
      pictures ? `${pictures} picture${pictures === 1 ? ' is' : 's are'} named in it: attach ${pictures === 1 ? 'it' : 'them'} in Claude if Claude should see ${pictures === 1 ? 'it' : 'them'}.` : '',
    ]
      .filter(Boolean)
      .join(' ')
    await db.query('select public.save_training_handoff($1, $2, $3, $4)', [draftId, text, detail, sources.map((s) => s.asset_id)])
    return { characters: text.length, documents: sources.length, unread: unread.length }
  }
}

/** finish_training_handoff: reads the pasted answer and saves it as a draft, or sends it back with the reason. */
export function finishTrainingHandoff(): Handler {
  return async (job, ctx) => {
    const { db } = ctx
    const draftId = String(job.payload.draft_id)
    const [target] = (await db.query<DraftTarget>('select * from public.training_draft_to_write($1)', [draftId])).rows
    if (!target) return { skipped: 'The draft no longer exists.' }
    const answer = (await db.query<{ answer: string | null }>('select public.training_handoff_answer($1) as answer', [draftId])).rows[0]?.answer ?? ''

    try {
      const raw = normalizeDraft(parseAnswer(answer))
      const sources = await sourcesAsBefore(ctx, target.asset_ids)
      const client = { name: target.client_name, otherClients: target.other_clients }
      const { truncated } = buildPrompt(target, client, sources, target.videos)
      const draft = finalize(raw, client, sources, target.videos, truncated)
      const used = sources.length ? `from ${sources.length} document${sources.length === 1 ? '' : 's'}` : 'without library documents'
      const checks = draft.review_notes.length
      await db.query('select public.save_training_draft($1, $2, $3, $4, $5, $6)', [
        draftId,
        'ready',
        `Written in Claude and pasted in, ${used}. ${checks ? `${checks} thing${checks === 1 ? '' : 's'} to check.` : 'Nothing flagged.'}`,
        draft.title,
        JSON.stringify(draft),
        PASTED,
      ])
      return { sections: draft.sections.length, questions: draft.quiz.length, notes: checks }
    } catch (err) {
      if (!(err instanceof AnswerError)) throw err
      await db.query('select public.save_training_handoff($1, null, $2)', [draftId, err.message])
      return { unreadable: err.message }
    }
  }
}

type RevisionTarget = DraftTarget & { revision_id: string; draft_id: string; part_id: string; instruction: string; content: Draft }

async function revisionContext(ctx: JobContext, revisionId: string) {
  const [target] = (await ctx.db.query<RevisionTarget>('select * from public.training_revision_to_write($1)', [revisionId])).rows
  if (!target) return null
  const found = findPart(target.content, target.part_id)
  const known = target.content.sources ?? []
  const { sources: loaded } = await loadSources(ctx, known.map((s) => s.asset_id), noBytes, async () => {}, 0)
  const sources: Source[] = known.map((s) => loaded.find((l) => l.asset_id === s.asset_id) ?? { asset_id: s.asset_id, title: s.title, passages: [] })
  return { target, found, sources, client: { name: target.client_name, otherClients: target.other_clients } }
}

const saveRevision = (ctx: JobContext, id: string, status: string, detail: string, part: Part | null = null, notes: string[] = []) =>
  ctx.db.query('select public.save_training_revision($1, $2, $3, $4, $5)', [id, status, detail, part ? JSON.stringify(part) : null, notes])

/** prepare_revision_handoff: the package for rewriting one piece. */
export function prepareRevisionHandoff(): Handler {
  return async (job, ctx) => {
    const revisionId = String(job.payload.revision_id)
    const found = await revisionContext(ctx, revisionId)
    if (!found) return { skipped: 'The revision no longer exists.' }
    if (!found.found) {
      await saveRevision(ctx, revisionId, 'failed', 'The piece is no longer in the draft.')
      return { failed: 'The piece is no longer in the draft.' }
    }
    const request = buildRevisionPrompt(found.target.content, found.found, found.target.instruction, found.target, found.client, found.sources)
    const text = handoffText(request, revisionSchema(found.found.kind), 'one rewritten piece of a training draft')
    await ctx.db.query('select public.save_revision_handoff($1, $2, $3)', [revisionId, text, 'Ready to copy into Claude.'])
    return { characters: text.length }
  }
}

/** finish_revision_handoff: reads the pasted rewrite and puts it in place, or sends it back with the reason. */
export function finishRevisionHandoff(): Handler {
  return async (job, ctx) => {
    const revisionId = String(job.payload.revision_id)
    const found = await revisionContext(ctx, revisionId)
    if (!found) return { skipped: 'The revision no longer exists.' }
    if (!found.found) {
      await saveRevision(ctx, revisionId, 'failed', 'The piece is no longer in the draft.')
      return { failed: 'The piece is no longer in the draft.' }
    }
    const answer = (await ctx.db.query<{ answer: string | null }>('select public.revision_handoff_answer($1) as answer', [revisionId])).rows[0]?.answer ?? ''
    try {
      const raw = normalizeRevision(parseAnswer(answer), found.found.kind)
      const result = finalizeRevision(raw, found.found, found.target.content, found.client, found.sources, found.target.videos)
      if ('error' in result) throw new AnswerError(result.error)
      await saveRevision(ctx, revisionId, 'done', 'Rewritten in Claude and pasted in. Check it again.', result.part, result.notes)
      return { kind: found.found.kind, notes: result.notes.length }
    } catch (err) {
      if (!(err instanceof AnswerError)) throw err
      await ctx.db.query('select public.save_revision_handoff($1, null, $2)', [revisionId, err.message])
      return { unreadable: err.message }
    }
  }
}

/** The draft's documents as they are now, numbered as when the package was built; already read, so no waiting. */
async function sourcesAsBefore(ctx: JobContext, assetIds: string[]): Promise<Source[]> {
  return (await loadSources(ctx, assetIds, noBytes, async () => {}, 0)).sources
}
