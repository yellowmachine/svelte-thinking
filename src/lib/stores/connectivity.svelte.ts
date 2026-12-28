/**
 * Uploads the edits that stayed in this browser (made offline, or on leaving a document).
 *
 * The app layout calls syncAll() when the app opens and when the connection comes back.
 * An edit leaves the queue only when the server has answered about it: anything else
 * (no network, a deploy, an expired session) leaves it 'pending' for the next try.
 */
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { offlineDb, type PendingEdit } from '$lib/offline.db';
import { trpc } from '$lib/utils/trpc';
import { sha256Hex } from '$lib/utils/contentHash';
import { syncOutcome } from '$lib/utils/syncOutcome';
import { flash, toasts } from '$lib/stores/flash.svelte';
import { onlineStore } from '$lib/stores/online.svelte';

export type SyncState = 'idle' | 'syncing';

const SYNCED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const RETRY_MS = 60_000;

/** For edits queued by older versions of the app, which did not say what they were based on:
 * the server then takes them only if they cannot replace anything newer. */
const UNKNOWN_DRAFT = '0'.repeat(64);
const UNKNOWN_VERSION = 'unknown';

class ConnectivityStore {
	syncState = $state<SyncState>('idle');
	/** Edits whose document is open: its page tells the user if they fail. */
	readonly handledByPage = new Set<string>();
	#last: Promise<void> = Promise.resolve();
	#retry: ReturnType<typeof setTimeout> | null = null;

	/** Keeps a full copy of the text in this browser until it is uploaded; returns its id. */
	async queue(edit: {
		documentId: string;
		editorId: string;
		content: string;
		/** The server draft the edit is based on ('' = none), and the version under it. */
		baseDraft: string;
		baseVersionId: string | null;
	}): Promise<string> {
		const { baseDraft, ...rest } = edit;
		const id = crypto.randomUUID();
		await offlineDb.pendingEdits.add({
			...rest,
			id,
			savedAt: new Date(),
			status: 'pending',
			baseDraftHash: await sha256Hex(baseDraft)
		});
		return id;
	}

	/** Resolves once everything queued before the call has been tried. */
	syncAll(): Promise<void> {
		this.#last = this.#last
			.then(() => this.#exclusive())
			.catch((e) => {
				console.error('[offline] sync failed', e);
			});
		return this.#last;
	}

	/** One tab at a time, so two tabs never upload the same edit. */
	async #exclusive() {
		if (!navigator.locks) return this.#run();
		await navigator.locks.request('scholio-sync', () => this.#run());
	}

	async #run() {
		// Synced edits are full snapshots: keep a week for the sync log, then drop them.
		const cutoff = new Date(Date.now() - SYNCED_RETENTION_MS);
		await offlineDb.pendingEdits
			.where('status')
			.equals('synced')
			.and((e) => e.savedAt < cutoff)
			.delete();

		const pending = await offlineDb.pendingEdits
			.where('status')
			.equals('pending')
			.sortBy('savedAt');
		if (pending.length === 0) return;

		// Each edit is the whole text, so the last one of an editor includes the earlier ones.
		// Another tab's text for the same document does not: it is uploaded on its own, and
		// the server refuses it if they clash.
		const groups: Record<string, PendingEdit[]> = {};
		for (const edit of pending) {
			(groups[`${edit.documentId} ${edit.editorId ?? ''}`] ??= []).push(edit);
		}

		this.syncState = 'syncing';
		try {
			await this.#upload(Object.values(groups));
		} finally {
			this.syncState = 'idle';
		}
	}

	async #upload(groups: PendingEdit[][]) {
		let refused = 0;
		let uploaded = 0;
		let unhandled = 0;
		let left = false;

		for (const edits of groups) {
			const latest = edits[edits.length - 1];
			const { documentId } = latest;
			const settle = (changes: Partial<PendingEdit>) =>
				offlineDb.pendingEdits
					.where('id')
					.anyOf(edits.map((e) => e.id))
					.modify(changes);
			try {
				const saved = await trpc.documents.saveDraft.mutate({
					documentId,
					content: latest.content,
					baseDraftHash: latest.baseDraftHash ?? UNKNOWN_DRAFT,
					baseVersionId: latest.baseVersionId === undefined ? UNKNOWN_VERSION : latest.baseVersionId
				});
				await settle({ status: 'synced', draftUpdatedAt: saved.updatedAt });
				await this.#rebase(latest);
				uploaded++;
			} catch (e) {
				const outcome = syncOutcome(e);
				if (outcome.status === 'pending') {
					left = true;
					console.warn(`[offline] document ${documentId} not uploaded yet`, e);
					continue;
				}
				console.warn(`[offline] document ${documentId} not uploaded: ${outcome.message}`);
				refused++;
				if (!this.handledByPage.has(latest.id)) unhandled++;
				await settle({ status: outcome.status, failureReason: outcome.message });
			}
		}

		if (left) this.#retryLater();
		if (unhandled > 0) {
			toasts.push('Some changes kept in this browser could not be uploaded.', 'error', {
				action: { label: 'View', run: () => goto(resolve('/sync-log')) }
			});
		} else if (uploaded > 0 && refused === 0 && !left) {
			flash.set('Synced', 'success');
		}
	}

	/** Edits the same editor queued during the upload are now based on what was uploaded. */
	async #rebase(uploaded: PendingEdit) {
		if (!uploaded.editorId) return;
		const baseDraftHash = await sha256Hex(uploaded.content);
		await offlineDb.pendingEdits
			.where({ documentId: uploaded.documentId, status: 'pending' })
			.and((e) => e.editorId === uploaded.editorId)
			.modify({ baseDraftHash });
	}

	#retryLater() {
		if (this.#retry) clearTimeout(this.#retry);
		this.#retry = setTimeout(() => {
			this.#retry = null;
			// Offline, the layout syncs when the connection comes back.
			if (onlineStore.online) void this.syncAll();
		}, RETRY_MS);
	}
}

export const connectivity = new ConnectivityStore();
