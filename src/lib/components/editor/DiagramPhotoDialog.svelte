<script lang="ts">
	// Turns a photo of a hand-drawn diagram into a proposal, shown next to the photo so the
	// two can be compared before using it. Mount it with a photo; it starts right away.
	import { onMount } from 'svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Dialog from '$lib/components/ui/Dialog.svelte';
	import Spinner from '$lib/components/ui/Spinner.svelte';
	import { renderDiagramToHtml } from '$lib/utils/diagramRender';
	import { shrinkPhoto } from '$lib/utils/photo';
	import DiagramPreview from './DiagramPreview.svelte';

	let {
		photo,
		projectId,
		documentId,
		onclose,
		onuse
	}: {
		photo: File;
		projectId: string;
		documentId: string;
		onclose: () => void;
		onuse: (code: string) => void;
	} = $props();

	type Draft = { code: string; doubts: string[]; missingLabels: string[] };

	let photoUrl = $state('');
	let draft = $state<Draft | null>(null);
	let error = $state('');
	let controller: AbortController | undefined;

	async function ask(jpeg: Blob, signal: AbortSignal, failed?: { code: string; problem: string }) {
		const form = new FormData();
		form.append('photo', jpeg, 'photo.jpg');
		form.append('language', navigator.language);
		if (failed) {
			form.append('failedCode', failed.code);
			form.append('problem', failed.problem.slice(0, 2000));
		}
		const res = await fetch(`/api/projects/${projectId}/documents/${documentId}/diagram-photo`, {
			method: 'POST',
			body: form,
			signal
		});
		const body = await res.json().catch(() => null);
		if (!res.ok) throw new Error(body?.message ?? 'Something went wrong. Please try again.');
		return body as Draft;
	}

	/** Why the diagram can't be drawn, or null. The server can't check Mermaid. */
	async function drawingProblem(code: string): Promise<string | null> {
		try {
			await renderDiagramToHtml(code);
			return null;
		} catch (e) {
			return e instanceof Error ? e.message : String(e);
		}
	}

	async function run() {
		controller?.abort();
		const { signal } = (controller = new AbortController());
		draft = null;
		error = '';
		try {
			const jpeg = await shrinkPhoto(photo).catch(() => {
				throw new Error("This image can't be opened. Try a JPEG or PNG photo.");
			});
			let result = await ask(jpeg, signal);
			const problem = await drawingProblem(result.code);
			if (problem) {
				result = await ask(jpeg, signal, { code: result.code, problem });
				if (await drawingProblem(result.code)) {
					throw new Error('The AI could not turn this photo into a valid diagram. Try again.');
				}
			}
			if (!signal.aborted) draft = result;
		} catch (e) {
			if (signal.aborted) return;
			error =
				e instanceof TypeError
					? 'Could not connect. Check your connection and try again.'
					: e instanceof Error
						? e.message
						: String(e);
		}
	}

	onMount(() => {
		photoUrl = URL.createObjectURL(photo);
		run();
		return () => {
			controller?.abort();
			URL.revokeObjectURL(photoUrl);
		};
	});
</script>

<Dialog
	open
	{onclose}
	size="lg"
	title="Diagram from a photo"
	description="The photo is sent to your AI provider to read it. Scholio does not store it."
>
	<div class="grid gap-3 sm:grid-cols-2">
		<div
			class="flex items-center justify-center rounded-lg border border-paper-border bg-paper-ui p-2"
		>
			{#if photoUrl}
				<img
					src={photoUrl}
					alt="Your drawing"
					class="max-h-[18vh] max-w-full object-contain sm:max-h-80"
				/>
			{/if}
		</div>
		<div
			class="flex min-h-40 items-center justify-center overflow-hidden rounded-lg border border-paper-border"
			aria-live="polite"
		>
			{#if draft}
				<DiagramPreview code={draft.code} compact />
			{:else if error}
				<p class="p-4 text-center font-sans text-sm text-danger" role="alert">{error}</p>
			{:else}
				<div class="flex flex-col items-center gap-2 p-4 font-sans text-sm text-ink-muted">
					<Spinner />
					Reading your drawing…
				</div>
			{/if}
		</div>
	</div>

	{#if draft}
		{#if draft.doubts.length > 0 || draft.missingLabels.length > 0}
			<div class="font-sans text-sm text-ink-muted">
				<p class="font-medium text-ink">Check these points:</p>
				<ul class="mt-1 list-disc space-y-0.5 pl-5">
					{#each draft.doubts as doubt, i (i)}
						<li>{doubt}</li>
					{/each}
					{#if draft.missingLabels.length > 0}
						<li>These labels may be missing: {draft.missingLabels.join(', ')}</li>
					{/if}
				</ul>
			</div>
		{/if}
		<p class="font-sans text-sm text-ink-muted">
			Using it replaces the current diagram. You can edit it afterwards.
		</p>
	{/if}

	{#snippet footer()}
		<Button variant="ghost" onclick={onclose}>Cancel</Button>
		{#if draft || error}
			<Button variant="secondary" onclick={run}>Try again</Button>
		{/if}
		{#if draft}
			{@const code = draft.code}
			<Button onclick={() => onuse(code)}>Use this diagram</Button>
		{/if}
	{/snippet}
</Dialog>
