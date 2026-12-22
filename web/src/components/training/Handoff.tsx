// Writing in Claude yourself (00114): copy the package the platform prepared,
// paste it into Claude (RevTech's Claude Team account), and paste Claude's
// whole answer back. The platform then checks it like any draft.

import { useState } from 'react'
import { toast } from 'sonner'
import { AlertTriangle, ClipboardCopy, Download, ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label, Textarea } from '@/components/ui/input'

const READY = 'Ready to copy into Claude.'

export function HandoffPanel({
  prompt,
  detail,
  what,
  pending,
  onSubmit,
}: {
  prompt: string
  /** The worker's message: what the package holds, or why the last pasted answer couldn't be read. */
  detail: string | null
  what: 'draft' | 'piece'
  pending: boolean
  onSubmit: (answer: string) => void
}) {
  const [answer, setAnswer] = useState('')
  const words = Math.round(prompt.split(/\s+/).length / 100) * 100
  const problem = detail && !detail.startsWith(READY) ? detail : null
  const note = detail?.startsWith(READY) ? detail.slice(READY.length).trim() : ''

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt)
      toast.success('Copied. Now paste it into Claude.')
    } catch {
      toast.error("Your browser didn't allow copying. Use Download instead, and attach the file in Claude.")
    }
  }
  const download = () => {
    const url = URL.createObjectURL(new Blob([prompt], { type: 'text/plain' }))
    const link = document.createElement('a')
    link.href = url
    link.download = what === 'draft' ? 'Training request for Claude.txt' : 'Rewrite request for Claude.txt'
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <ol className="flex flex-col gap-5 text-sm">
      {problem && (
        <li className="flex gap-2 rounded-lg border border-status-yellow bg-status-yellow-bg p-3 text-slate-800" role="alert">
          <AlertTriangle className="h-4 w-4 shrink-0 text-status-yellow" aria-hidden />
          <span>{problem}</span>
        </li>
      )}
      <Step n={1} title="Copy the request">
        <p className="text-slate-600">
          It holds the instructions, your description and the passages from your documents (about {words.toLocaleString()} words).
          {note && ` ${note}`}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void copy()}>
            <ClipboardCopy className="h-4 w-4" aria-hidden />
            Copy for Claude
          </Button>
          <Button variant="outline" onClick={download}>
            <Download className="h-4 w-4" aria-hidden />
            Download as a file
          </Button>
        </div>
      </Step>
      <Step n={2} title="Paste it into Claude">
        <p className="text-slate-600">
          Use RevTech's Claude account. Paste the request (or attach the downloaded file) and send it. If Claude stops part-way, type{' '}
          <span className="font-medium">continue</span>.
        </p>
        <Button asChild variant="outline" className="w-fit">
          <a href="https://claude.ai/new" target="_blank" rel="noreferrer">
            <ExternalLink className="h-4 w-4" aria-hidden />
            Open Claude
          </a>
        </Button>
      </Step>
      <Step n={3} title="Paste Claude's whole answer here">
        <p className="text-slate-600">
          Copy everything Claude wrote. If it answered in more than one part, paste every part, in order. If it made a file or artifact, copy
          from there.
        </p>
        <Label htmlFor={`answer-${what}`} className="sr-only">
          Claude's answer
        </Label>
        <Textarea
          id={`answer-${what}`}
          rows={8}
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          placeholder="Paste Claude's answer here"
          className="font-mono text-xs"
        />
        <Button className="w-fit" disabled={!answer.trim() || pending} onClick={() => onSubmit(answer)}>
          {pending ? 'Sending…' : what === 'draft' ? 'Check and save the draft' : 'Check and use this rewrite'}
        </Button>
      </Step>
    </ol>
  )
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-100 font-semibold text-brand-800">{n}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p className="font-medium text-slate-900">{title}</p>
        {children}
      </div>
    </li>
  )
}
