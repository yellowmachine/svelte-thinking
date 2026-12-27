<script lang="ts">
	import { renderDiagramToHtml } from '$lib/utils/diagramRender';

	let { code = '', compact = false }: { code?: string; compact?: boolean } = $props();

	let container: HTMLDivElement | null = null;
	let error = $state<string | null>(null);

	// Debounce: avoid re-rendering on every keystroke while the user is typing.
	let renderTimer: ReturnType<typeof setTimeout> | null = null;

	let latest = 0;

	async function render(src: string) {
		const current = ++latest;
		// The diagram renders into a nested, non-Svelte-managed target rather than
		// the bind:this container itself, so we don't fight Svelte's own DOM
		// bookkeeping for that element (svelte/no-dom-manipulating).
		const target = container?.querySelector<HTMLElement>('[data-diagram-target]');
		if (!target) return;
		const trimmed = src.trim();
		if (!trimmed) {
			error = null;
			target.innerHTML = '';
			return;
		}
		try {
			const html = await renderDiagramToHtml(trimmed);
			// The source may have changed while we were awaiting the render.
			if (current !== latest) return;
			target.innerHTML = html;
			error = null;
		} catch (e) {
			if (current !== latest) return;
			error = e instanceof Error ? e.message : String(e);
		}
	}

	$effect(() => {
		const src = code;
		if (renderTimer) clearTimeout(renderTimer);
		renderTimer = setTimeout(() => render(src), 300);
		return () => {
			if (renderTimer) clearTimeout(renderTimer);
		};
	});
</script>

<div
	class="flex h-full flex-col items-center justify-center overflow-auto {compact ? 'p-2' : 'p-6'}"
	class:compact
>
	<div bind:this={container} class="diagram-preview-container max-w-full">
		<div data-diagram-target></div>
	</div>
	{#if error}
		<div
			class="mt-3 max-w-md rounded-lg border border-danger-border bg-danger-bg px-3 py-2 font-mono text-xs whitespace-pre-wrap text-danger"
		>
			{error}
		</div>
	{/if}
</div>

<style>
	.diagram-preview-container :global(:is(svg, img)) {
		max-width: 100%;
		height: auto;
	}
	.compact .diagram-preview-container :global(:is(svg, img)) {
		max-height: 16rem;
	}
</style>
