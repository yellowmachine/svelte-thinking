<script lang="ts">
	import { resolve } from '$app/paths';
	import { SvelteMap } from 'svelte/reactivity';
	import { offlineDb, type PendingEdit } from '$lib/offline.db';
	import { connectivity } from '$lib/stores/connectivity.svelte';
	import { onlineStore } from '$lib/stores/online.svelte';
	import { flash } from '$lib/stores/flash.svelte';

	let edits = $state<PendingEdit[]>([]);
	let loading = $state(true);
	let retrying = $state(false);

	/** Title and project of the documents visited in this browser. */
	const visited = new SvelteMap<string, { title: string; projectId?: string }>();

	async function load() {
		for (const entry of await offlineDb.offlineIndex.where('type').equals('document').toArray())
			visited.set(entry.url.split('/documents/')[1], entry);
		edits = await offlineDb.pendingEdits.orderBy('savedAt').reverse().toArray();
		loading = false;
	}

	// Also after each sync, which may run while this page is open.
	$effect(() => {
		if (connectivity.syncState === 'idle') void load();
	});

	async function copy(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			flash.set('Copied', 'success');
		} catch {
			flash.set('Could not copy the text', 'error');
		}
	}

	async function retryAll() {
		retrying = true;
		await connectivity.syncAll();
		await load();
		retrying = false;
	}

	async function discardFailed() {
		await offlineDb.pendingEdits.where('status').anyOf(['failed', 'writer_lost']).delete();
		await load();
	}

	const statusLabel: Record<string, string> = {
		pending: 'Pending',
		synced: 'Synced',
		failed: 'Failed',
		writer_lost: 'Writer lost'
	};

	const statusStyle: Record<string, string> = {
		pending: 'bg-warning-bg text-warning',
		synced: 'bg-success-bg text-success',
		failed: 'bg-danger-bg text-danger',
		writer_lost: 'bg-paper-border text-ink-muted'
	};

	const hasPending = $derived(edits.some((e) => e.status === 'pending'));
</script>

<div class="mx-auto max-w-2xl px-6 py-10">
	<div class="mb-6 flex items-center justify-between">
		<div>
			<h1 class="font-serif text-2xl font-semibold text-ink">Sync log</h1>
			<p class="mt-1 font-sans text-sm text-ink-muted">
				Changes kept in this browser and whether they were uploaded.
			</p>
		</div>
		<div class="flex gap-2">
			{#if hasPending && onlineStore.online}
				<button
					onclick={retryAll}
					disabled={retrying || connectivity.syncState === 'syncing'}
					class="rounded-md bg-accent px-3 py-1.5 font-sans text-sm font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
				>
					{retrying || connectivity.syncState === 'syncing' ? 'Syncing…' : 'Sync now'}
				</button>
			{/if}
			<button
				onclick={discardFailed}
				disabled={!edits.some((e) => e.status === 'failed' || e.status === 'writer_lost')}
				class="rounded-md border border-paper-border px-3 py-1.5 font-sans text-sm text-ink-muted transition-colors hover:bg-paper-ui disabled:opacity-40"
			>
				Discard failed
			</button>
		</div>
	</div>

	{#if loading}
		<p class="font-sans text-sm text-ink-faint">Loading…</p>
	{:else if edits.length === 0}
		<div class="rounded-xl border border-paper-border bg-paper p-10 text-center">
			<p class="font-sans text-sm text-ink-muted">No offline edits recorded.</p>
		</div>
	{:else}
		<div class="overflow-hidden rounded-xl border border-paper-border bg-paper">
			{#each edits as edit, i (edit.id)}
				{@const doc = visited.get(edit.documentId)}
				<div
					class="flex items-center gap-3 px-4 py-3 {i > 0 ? 'border-t border-paper-border' : ''}"
				>
					<div class="min-w-0 flex-1">
						{#if doc?.projectId}
							<a
								href={resolve('/(app)/projects/[id]/documents/[docId]', {
									id: doc.projectId,
									docId: edit.documentId
								})}
								class="font-sans text-sm text-ink underline-offset-2 hover:underline"
							>
								{doc.title}
							</a>
						{:else}
							<p class="font-mono text-xs text-ink-muted">{edit.documentId}</p>
						{/if}
						<p class="mt-0.5 font-sans text-xs text-ink-faint">
							{new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(
								edit.savedAt
							)}
							· {edit.content.length} chars
						</p>
						{#if edit.failureReason && edit.status !== 'synced'}
							<p class="mt-0.5 font-sans text-xs text-danger">{edit.failureReason}</p>
						{/if}
					</div>
					<button
						type="button"
						onclick={() => copy(edit.content)}
						class="shrink-0 rounded-md border border-paper-border px-2.5 py-1 font-sans text-xs text-ink-muted transition-colors hover:bg-paper-ui"
					>
						Copy text
					</button>
					<span
						class="shrink-0 rounded-full px-2.5 py-0.5 font-sans text-xs font-medium {statusStyle[
							edit.status
						] ?? ''}"
					>
						{statusLabel[edit.status] ?? edit.status}
					</span>
				</div>
			{/each}
		</div>
	{/if}
</div>
