import { pb } from './pocketbase'
import { parseCastingSessionDraft } from '@/domain/casting-session-draft'

export type CastingSessionDraftRecord = {
  id: string; schema_version: number; payload: unknown; status: string
  source_message_id: string; raw_text: string; confidence: number; notes: string
  rejection_reason?: string
  converted_session: string; direct_save: boolean; created: string; updated: string
}
export type CastingSessionDraftView = CastingSessionDraftRecord & { parsed: ReturnType<typeof parseCastingSessionDraft> }
const toView = (row: CastingSessionDraftRecord): CastingSessionDraftView => ({ ...row, parsed: parseCastingSessionDraft(row.schema_version, row.payload) })
export async function loadCastingSessionDraft(id: string): Promise<CastingSessionDraftView> {
  return toView(await pb.collection('casting_session_drafts').getOne(id) as unknown as CastingSessionDraftRecord)
}
export async function loadCastingSessionDraftLane(history: boolean): Promise<CastingSessionDraftView[]> {
  const result = await pb.collection('casting_session_drafts').getFullList({ sort: '-created,-id', filter: history ? undefined : 'status = "pending_review"' })
  return (result as unknown as CastingSessionDraftRecord[]).map(toView)
}
export async function countPendingCastingSessionDrafts(): Promise<number> {
  const result = await pb.collection('casting_session_drafts').getList(1, 1, { filter: 'status = "pending_review"', fields: 'id' })
  return result.totalItems
}
export async function rejectCastingSessionDraft(id: string, reason: string): Promise<void> {
  const explanation = reason.trim()
  if (!explanation || explanation.length > 1000) throw new Error('Enter a rejection reason (1–1000 characters).')
  const draft = await loadCastingSessionDraft(id)
  if (draft.status !== 'pending_review') throw new Error('This draft was already processed.')
  await pb.collection('casting_session_drafts').update(id, { status: 'rejected', rejection_reason: explanation })
}
