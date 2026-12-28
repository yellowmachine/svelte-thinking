import { offlineDb } from '$lib/offline.db';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { confirmDialog } from '$lib/stores/confirm.svelte';
import { onlineStore } from '$lib/stores/online.svelte';
import { withTimeout } from './withTimeout';

/** Signing out clears this browser's data: first uploads what is queued, and asks if some
 * of it would be lost. */
export async function signOut(e: SubmitEvent) {
	e.preventDefault();
	const form = e.currentTarget as HTMLFormElement;
	try {
		if (onlineStore.online) await withTimeout(connectivity.syncAll(), 5_000);
		const edits = await offlineDb.pendingEdits.where('status').notEqual('synced').toArray();
		const creates = await offlineDb.pendingCreates.where('status').notEqual('synced').count();
		const count = new Set(edits.map((edit) => edit.documentId)).size + creates;
		if (
			count > 0 &&
			!(await confirmDialog({
				title: 'Sign out and lose changes?',
				message: `This browser keeps changes to ${count} ${count === 1 ? 'document' : 'documents'} that could not be uploaded. You can read and copy them in the sync log.`,
				confirmLabel: 'Sign out',
				cancelLabel: 'Stay',
				danger: true
			}))
		)
			return;
		await offlineDb.delete();
	} catch {
		// Without a working local database there is nothing to upload or clear.
	}
	form.submit();
}
