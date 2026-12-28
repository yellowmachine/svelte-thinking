import type { PendingEditStatus } from '$lib/domain/document';

export type SyncOutcome =
	| { status: Extract<PendingEditStatus, 'pending'> }
	| { status: Extract<PendingEditStatus, 'failed' | 'writer_lost'>; message: string };

/** The server's refusals: trying again would get the same answer. */
const REFUSED: Record<string, string> = {
	CONFLICT: 'The document was changed elsewhere; your version was not applied',
	NOT_FOUND: 'The document no longer exists, or you no longer have access to it',
	BAD_REQUEST: 'The server did not accept this text',
	PAYLOAD_TOO_LARGE: 'The text is too large'
};

/** What becomes of a queued edit after a failed upload. Anything but a clear refusal
 * (no network, a deploy, an expired session) keeps it 'pending', to be tried again. */
export function syncOutcome(error: unknown): SyncOutcome {
	const code = (error as { data?: { code?: string } } | null)?.data?.code ?? '';
	if (code === 'FORBIDDEN') return { status: 'writer_lost', message: 'Write access lost' };
	if (Object.hasOwn(REFUSED, code)) return { status: 'failed', message: REFUSED[code] };
	return { status: 'pending' };
}
