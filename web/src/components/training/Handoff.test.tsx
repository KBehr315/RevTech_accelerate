import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { HandoffPanel } from './Handoff'

describe('HandoffPanel', () => {
  it('walks through copy, open Claude and paste, and sends the pasted answer', () => {
    const onSubmit = vi.fn()
    render(<HandoffPanel prompt="Write the training." detail="Ready to copy into Claude. Attach 1 picture." what="draft" pending={false} onSubmit={onSubmit} />)

    expect(screen.getByRole('button', { name: /Copy for Claude/ })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Open Claude/ })).toHaveAttribute('href', 'https://claude.ai/new')
    expect(screen.getByText(/Attach 1 picture/)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    const send = screen.getByRole('button', { name: 'Check and save the draft' })
    expect(send).toBeDisabled()
    fireEvent.change(screen.getByPlaceholderText(/Paste Claude's answer/), { target: { value: '{"title":"x"}' } })
    fireEvent.click(send)
    expect(onSubmit).toHaveBeenCalledWith('{"title":"x"}')
  })

  it("shows why the last pasted answer couldn't be used", () => {
    render(<HandoffPanel prompt="x" detail="Claude's answer couldn't be read." what="piece" pending={false} onSubmit={() => {}} />)
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't be read/)
    expect(screen.getByRole('button', { name: 'Check and use this rewrite' })).toBeInTheDocument()
  })
})
