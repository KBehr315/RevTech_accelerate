import { useEffect, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch, db, unwrap } from '@/lib/db'
import type { TrainingContent, TrainingDraft, TrainingOutput, TrainingPiece, TrainingRevision } from '@/types/domain'

const stillWriting = (draft: Pick<TrainingDraft, 'status'>) => draft.status === 'queued' || draft.status === 'generating'

/** A client's training drafts, newest first: all of them for its Training Administrators, your own otherwise (00111). */
export function useTrainingDrafts(clientId: string) {
  return useQuery({
    queryKey: ['training-drafts', clientId],
    queryFn: async () =>
      unwrap(
        await db
          .from('training_drafts')
          .select('id, title, outputs, status, status_detail, created_at, author:profiles!training_drafts_created_by_fkey(full_name)')
          .eq('client_id', clientId)
          .order('created_at', { ascending: false }),
      ),
    refetchInterval: (query) => (query.state.data?.some(stillWriting) ? 5_000 : false),
  })
}

/** One draft, refreshed while Claude is still writing it. */
export function useTrainingDraft(id: string) {
  return useQuery({
    queryKey: ['training-draft', id],
    queryFn: async () => unwrap(await db.from('training_drafts').select('*').eq('id', id).single()),
    refetchInterval: (query) => (query.state.data && stillWriting(query.state.data) ? 4_000 : false),
  })
}

export type DraftRequest = {
  clientId: string
  brief: string
  outputs: TrainingOutput[]
  pieces: TrainingPiece[]
  assetIds: string[]
  videos: { url: string; note: string }[]
}

/** Queues a draft for Claude to write (start_training_draft, 00111). */
export function useStartTrainingDraft() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (request: DraftRequest) =>
      unwrap(
        await db.rpc('start_training_draft', {
          p_client_id: request.clientId,
          p_brief: request.brief,
          p_outputs: request.outputs,
          p_pieces: request.pieces,
          p_asset_ids: request.assetIds,
          p_videos: request.videos,
        }),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['training-drafts'] }),
  })
}

/** Downloads a finished draft's slides as a PowerPoint file (GET /api/training/:id/slides.pptx, server/training.ts). */
export function useDownloadSlides() {
  return useMutation({
    mutationFn: async ({ id, title }: { id: string; title: string }) => {
      const res = await apiFetch(`/api/training/${id}/slides.pptx`)
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || `The download failed (${res.status}).`)
      const url = URL.createObjectURL(await res.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = `${title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Training'}.pptx`
      link.click()
      URL.revokeObjectURL(url)
    },
  })
}

/**
 * The pictures a lesson places ("image:S<n>"), as addresses the page can show,
 * keyed by that reference. Each is read through GET /api/files/:id, so the
 * caller's own access decides; a picture they can't read is simply missing.
 */
export function useLessonPictures(content: TrainingContent | null | undefined) {
  const wanted = new Set(
    (content?.sections ?? []).flatMap((s) => s.blocks.map((b) => b.media)).filter((m) => m.startsWith('image:')),
  )
  const assetIds = [...wanted].map((m) => content?.sources.find((s) => `image:${s.ref}` === m)?.asset_id).filter((id): id is string => !!id)
  const query = useQuery({
    queryKey: ['lesson-pictures', ...assetIds],
    enabled: assetIds.length > 0,
    staleTime: Infinity,
    queryFn: async () => {
      const assets = unwrap(
        await db
          .from('knowledge_assets')
          .select('id, current:knowledge_asset_versions!knowledge_assets_current_version_id_fkey(file:source_files!knowledge_asset_versions_source_file_id_fkey(id))')
          .in('id', assetIds),
      )
      const urls: Record<string, string> = {}
      for (const source of content?.sources ?? []) {
        const media = `image:${source.ref}`
        const fileId = assets.find((a) => a.id === source.asset_id)?.current?.file?.id
        if (!wanted.has(media) || !fileId) continue
        const res = await apiFetch(`/api/files/${fileId}`)
        if (res.ok) urls[media] = URL.createObjectURL(await res.blob())
      }
      return urls
    },
  })
  return query.data ?? {}
}

/** Which pieces of a draft have been ticked as checked, and by whom (00112). */
export function useTrainingReviews(draftId: string) {
  return useQuery({
    queryKey: ['training-reviews', draftId],
    queryFn: async () =>
      unwrap(
        await db
          .from('training_reviews')
          .select('part_id, checked_at, checker:profiles!training_reviews_checked_by_fkey(full_name)')
          .eq('draft_id', draftId),
      ),
  })
}

const stillRevising = (r: Pick<TrainingRevision, 'status'>) => r.status === 'queued' || r.status === 'running'

/**
 * Claude's rewrites of a draft's pieces, newest first, refreshed while one is
 * running. When one finishes, the draft and its checks are read again.
 */
export function useTrainingRevisions(draftId: string) {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ['training-revisions', draftId],
    queryFn: async () =>
      unwrap(
        await db
          .from('training_revisions')
          .select('*')
          .eq('draft_id', draftId)
          .order('created_at', { ascending: false }),
      ),
    refetchInterval: (q) => (q.state.data?.some(stillRevising) ? 4_000 : false),
  })
  const running = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!query.data) return
    const now = new Set(query.data.filter(stillRevising).map((r) => r.id))
    if ([...running.current].some((id) => !now.has(id))) {
      queryClient.invalidateQueries({ queryKey: ['training-draft', draftId] })
      queryClient.invalidateQueries({ queryKey: ['training-reviews', draftId] })
    }
    running.current = now
  }, [query.data, draftId, queryClient])
  return query
}

/** Ticks or unticks a piece as checked. */
export function useCheckTrainingPart(draftId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ partId, checked }: { partId: string; checked: boolean }) =>
      unwrap(await db.rpc('check_training_part', { p_draft_id: draftId, p_part_id: partId, p_checked: checked })),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['training-reviews', draftId] }),
  })
}

/** Saves a reviewer's own wording for a piece; it then counts as checked by them. */
export function useEditTrainingPart(draftId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ partId, part }: { partId: string; part: Record<string, unknown> }) =>
      unwrap(await db.rpc('edit_training_part', { p_draft_id: draftId, p_part_id: partId, p_part: part })),
    onSuccess: (draft) => queryClient.setQueryData(['training-draft', draftId], draft),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['training-reviews', draftId] }),
  })
}

/** Asks Claude to rewrite a piece from an instruction. */
export function useReviseTrainingPart(draftId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ partId, instruction }: { partId: string; instruction: string }) =>
      unwrap(await db.rpc('revise_training_part', { p_draft_id: draftId, p_part_id: partId, p_instruction: instruction })),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['training-revisions', draftId] }),
  })
}

// ============================================================================
// Writing in Claude yourself (00114): the platform prepares a package to paste
// into Claude, and the person pastes Claude's answer back.
// ============================================================================

/** Records a draft to write in Claude; the worker prepares the package (start_training_handoff). */
export function useStartTrainingHandoff() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (request: DraftRequest) =>
      unwrap(
        await db.rpc('start_training_handoff', {
          p_client_id: request.clientId,
          p_brief: request.brief,
          p_outputs: request.outputs,
          p_pieces: request.pieces,
          p_asset_ids: request.assetIds,
          p_videos: request.videos,
        }),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['training-drafts'] }),
  })
}

/** Sends Claude's pasted answer to be checked and saved as the draft. */
export function useSubmitTrainingAnswer(draftId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (answer: string) => unwrap(await db.rpc('submit_training_answer', { p_draft_id: draftId, p_answer: answer })),
    onSuccess: (draft) => queryClient.setQueryData(['training-draft', draftId], draft),
  })
}

/** Asks for a package to rewrite one piece in Claude. */
export function useStartRevisionHandoff(draftId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ partId, instruction }: { partId: string; instruction: string }) =>
      unwrap(await db.rpc('start_revision_handoff', { p_draft_id: draftId, p_part_id: partId, p_instruction: instruction })),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['training-revisions', draftId] }),
  })
}

/** Sends Claude's pasted rewrite of one piece to be checked and put in place. */
export function useSubmitRevisionAnswer(draftId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ revisionId, answer }: { revisionId: string; answer: string }) =>
      unwrap(await db.rpc('submit_revision_answer', { p_revision_id: revisionId, p_answer: answer })),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['training-revisions', draftId] }),
  })
}
