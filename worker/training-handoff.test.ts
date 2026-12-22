// Writing training in Claude yourself (00114, worker/training/handoff.ts): the
// package to paste into Claude, and the pasted answer, end to end against a
// real (PGlite) database. No AI provider is involved at any point.

import { randomBytes } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { as, createDb, makeProfile, sql } from '../db/tests/harness.js'
import { makeHandlers } from './handlers.ts'
import { runOnce, type Db } from './queue.ts'
import type { Draft } from './training/draft.ts'
import { normalizeRevision, parseAnswer } from './training/handoff.ts'

let pglite: PGlite
let db: Db
const quiet = { info: () => {}, error: () => {} }
const noModel = async () => {
  throw new Error('No AI provider should be called when writing in Claude yourself.')
}
const handlers = makeHandlers({ adapters: { anthropic: noModel }, scanVerdict: async () => null, readBlob: async () => Buffer.from('') })

let calder: string, meridian: string, cta: string, author: string, otherAuthor: string, doc: string

const answer: Draft = {
  title: 'Accruals at month end',
  audience: 'GL accountants',
  duration_minutes: 15,
  summary: 'How Codan Defense accrues.',
  objectives: ['Post an accrual'],
  sections: [
    {
      heading: 'Accruing',
      blocks: [
        { type: 'text', heading: '', body: 'Codan Defense accrues rent with FB50.', items: [], correct: [], seconds: 0, media: '', citations: ['S1.1'] },
        { type: 'reveal', heading: 'Who approves?', body: 'The controller.', items: [], correct: [], seconds: 0, media: '', citations: [] },
      ],
      slides: [{ title: 'Accruing', bullets: ['Use FB50'], notes: 'Say this.', media: '', citations: ['S1.1'] }],
    },
  ],
  quiz: [{ question: 'Which app?', choices: ['FB50', 'ME21N'], correct: [0], explanation: 'FB50 posts.', citations: ['S1.1'] }],
  review_notes: [],
  other_companies: ['Codan Defense'],
}

async function member(client: string, email: string, roles: string[]) {
  const id = await makeProfile(pglite, email)
  await sql(pglite, 'insert into client_memberships (client_id, profile_id, roles) values ($1, $2, $3)', [client, id, roles])
  return id
}

async function documentWith(who: string, client: string, title: string, text: string) {
  const [file] = await as(pglite, who)('select * from start_upload($1, $2, null, 100)', [client, `${title}.docx`])
  let asset: { id: string; current_version_id: string } = { id: '', current_version_id: '' }
  await pglite.transaction(async (tx) => {
    await tx.query('set local role service_role')
    asset = (await tx.query('select * from complete_upload($1, 100, $2)', [file.id, randomBytes(32).toString('hex')])).rows[0] as typeof asset
  })
  await sql(pglite, `update source_files set scan_status = 'not_scanned' where id = $1`, [file.id])
  await sql(pglite, `select save_extraction($1, 'done', 'Read 1 page.', $2)`, [asset.current_version_id, JSON.stringify([{ text, locator: { page: 1 } }])])
  await sql(pglite, `delete from jobs where status = 'queued'`)
  return asset.id
}

const runJobs = async () => {
  while ((await runOnce(db, 'w', handlers, { log: quiet })) > 0) {}
}
const draftRow = async (id: string) =>
  (await sql(pglite, 'select * from training_drafts where id = $1', [id]))[0] as {
    status: string
    status_detail: string
    handoff_prompt: string
    content: Draft
    model: string
    title: string
    method: string
  }
const startHandoff = (who: string, assets: string[] = []) =>
  as(pglite, who)(`select * from start_training_handoff($1, 'Month-end accruals', '{slides,lesson}', '{reveal}', $2, '[]')`, [calder, assets])
const submit = (who: string, draftId: string, text: string) => as(pglite, who)('select * from submit_training_answer($1, $2)', [draftId, text])

beforeAll(async () => {
  pglite = await createDb()
  const wrap = (q: Pick<PGlite, 'query'>): Db => ({
    query: (text, params) => q.query(text, params) as never,
    transaction: (fn) => pglite.transaction((tx) => fn(wrap(tx))),
  })
  db = wrap(pglite)
  await sql(pglite, `update platform_settings set malware_scanning = 'off'`)
  // Calder allows no AI provider at all: writing in Claude yourself doesn't need one.
  ;[{ id: calder }] = await sql(pglite, `insert into clients (name, slug) values ('Calder', 'calder') returning id`)
  ;[{ id: meridian }] = await sql(pglite, `insert into clients (name, slug) values ('Meridian', 'meridian') returning id`)
  cta = await member(calder, 'cta@calder.example', ['client_training_admin'])
  author = await member(calder, 'author@calder.example', ['contributor'])
  otherAuthor = await member(calder, 'other@calder.example', ['contributor'])
  doc = await documentWith(cta, calder, 'Accrual procedure', 'Codan Defense accrues rent monthly with FB50.')
}, 30_000)

describe('writing a draft in Claude yourself', () => {
  it('builds the package to paste, with the instructions, the passages and the answer format, without any AI provider', async () => {
    const [started] = await startHandoff(cta, [doc])
    expect(started.method).toBe('handoff')
    await runJobs()
    const draft = await draftRow(started.id)

    expect(draft.status).toBe('handoff')
    expect(draft.status_detail).toMatch(/Ready to copy into Claude/)
    expect(draft.handoff_prompt).toMatch(/You are an instructional designer at RevTech/)
    expect(draft.handoff_prompt).toMatch(/The training is for Calder/)
    expect(draft.handoff_prompt).toMatch(/\[S1\.1\] Codan Defense accrues rent/)
    expect(draft.handoff_prompt).toMatch(/reveal: Reveal card/)
    expect(draft.handoff_prompt).toMatch(/"review_notes"/)
    expect(await sql(pglite, 'select * from ai_calls')).toEqual([])
  })

  it('sends an unreadable answer back with the reason, to paste again', async () => {
    const [started] = await startHandoff(cta, [doc])
    await runJobs()
    await submit(cta, started.id, 'Sure! Here is a great training about accruals.')
    await runJobs()
    const draft = await draftRow(started.id)
    expect(draft.status).toBe('handoff')
    expect(draft.status_detail).toMatch(/couldn't be read/)
    expect(draft.handoff_prompt).toMatch(/instructional designer/)
  })

  it('checks a pasted answer like any draft: citations, labels, and only the client named', async () => {
    const [started] = await startHandoff(cta, [doc])
    await runJobs()
    await submit(cta, started.id, `Here you go:\n\n\`\`\`json\n${JSON.stringify(answer, null, 2)}\n\`\`\`\nLet me know if you'd like changes.`)
    await runJobs()
    const draft = await draftRow(started.id)

    expect(draft.status).toBe('ready')
    expect(draft.model).toBe('Claude (pasted in)')
    expect(draft.status_detail).toMatch(/Written in Claude and pasted in, from 1 document/)
    const [text, reveal] = draft.content.sections[0].blocks
    expect(text).toMatchObject({ label: 'source', citations: ['S1.1'], body: 'Calder accrues rent with FB50.' })
    expect(reveal.label).toBe('ai_generated')
    expect(reveal.id).toBeTruthy()
    expect(draft.content.summary).toBe('How Calder accrues.')
    const { renamed, review_notes: notes, ...shown } = draft.content
    expect(notes.join(" ")).toMatch(/were replaced with Calder/)
    expect(renamed).toContain("Codan Defense")
    expect(JSON.stringify(shown)).not.toMatch(/Codan/)
    expect(draft.content.sources).toEqual([expect.objectContaining({ ref: 'S1', asset_id: doc })])
  })

  it('only takes an answer from the author or a Training Administrator, while one is awaited', async () => {
    const [started] = await startHandoff(author, [])
    await expect(submit(author, started.id, '{}')).rejects.toThrow(/isn't waiting/)
    await runJobs()
    await expect(submit(otherAuthor, started.id, '{}')).rejects.toThrow(/can't change it/)
    await expect(submit(cta, started.id, '   ')).rejects.toThrow(/Paste Claude's answer first/)
    await submit(cta, started.id, JSON.stringify(answer))
    await runJobs()
    expect((await draftRow(started.id)).status).toBe('ready')
  })
})

describe('rewriting one piece in Claude yourself', () => {
  it('builds the package for one piece and puts the pasted rewrite in place, to be checked again', async () => {
    const [started] = await startHandoff(cta, [doc])
    await runJobs()
    await submit(cta, started.id, JSON.stringify(answer))
    await runJobs()
    const reveal = (await draftRow(started.id)).content.sections[0].blocks[1]
    await as(pglite, cta)('select check_training_part($1, $2, true)', [started.id, reveal.id])

    const [revision] = await as(pglite, cta)('select * from start_revision_handoff($1, $2, $3)', [started.id, reveal.id, 'Name the approver as the Controller.'])
    await runJobs()
    const [waiting] = await sql(pglite, 'select * from training_revisions where id = $1', [revision.id])
    expect(waiting.status).toBe('handoff')
    expect(waiting.handoff_prompt).toMatch(/Name the approver as the Controller/)
    expect(waiting.handoff_prompt).toMatch(/one rewritten piece/)

    const rewrite = { part: { ...answer.sections[0].blocks[1], body: 'The Controller approves.' }, review_notes: [], other_companies: [] }
    await as(pglite, cta)('select * from submit_revision_answer($1, $2)', [revision.id, `\`\`\`json\n${JSON.stringify(rewrite)}\n\`\`\``])
    await runJobs()

    const [done] = await sql(pglite, 'select * from training_revisions where id = $1', [revision.id])
    expect(done.status).toBe('done')
    const updated = (await draftRow(started.id)).content.sections[0].blocks[1]
    expect(updated).toMatchObject({ id: reveal.id, body: 'The Controller approves.', label: 'ai_generated' })
    expect(await sql(pglite, 'select * from training_reviews where draft_id = $1 and part_id = $2', [started.id, reveal.id])).toEqual([])
  })

  it("keeps Meridian's drafts out of Calder's people's hands", async () => {
    const meridianCta = await member(meridian, 'cta@meridian.example', ['client_training_admin'])
    const [started] = await as(pglite, meridianCta)(`select * from start_training_handoff($1, 'Accruals', '{lesson}', '{}', '{}', '[]')`, [meridian])
    await runJobs()
    await expect(submit(cta, started.id, JSON.stringify(answer))).rejects.toThrow(/can't change it/)
  })
})

describe('reading a pasted answer', () => {
  it('joins an answer Claude continued across several code blocks', () => {
    const text = JSON.stringify({ a: 1, b: [1, 2, 3] })
    const fence = '```'
    const pasted = `Part one:\n${fence}json\n${text.slice(0, 10)}\n${fence}\ncontinue\n${fence}json\n${text.slice(10)}\n${fence}`
    expect(parseAnswer(pasted)).toEqual({ a: 1, b: [1, 2, 3] })
  })

  it('reads bare JSON with text around it, and accepts a piece on its own', () => {
    expect(parseAnswer('Here it is: {"title": "x"} Hope that helps!')).toEqual({ title: 'x' })
    expect(normalizeRevision({ question: 'Q?', choices: ['a', 'b'], correct: [1], explanation: '' }, 'question').part).toMatchObject({ question: 'Q?', correct: [1] })
    expect(() => parseAnswer('no json here')).toThrow(/couldn't be read/)
  })
})
