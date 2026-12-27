<script lang="ts">
	// Code + live preview for a 'diagram' document. The third pane (AI chat)
	// is the existing AiEditorPanel sidebar in the parent page — it's already
	// generic over document content, so diagrams reuse it as-is rather than
	// duplicating a chat UI here.
	import DiagramEditor from './DiagramEditor.svelte';
	import DiagramPhotoButtons from './DiagramPhotoButtons.svelte';
	import DiagramPreview from './DiagramPreview.svelte';

	let {
		value = $bindable(''),
		readonly = false,
		ondocchange,
		onphoto
	}: {
		value?: string;
		readonly?: boolean;
		ondocchange?: (content: string) => void;
		/** Offers starting from a photo when given. */
		onphoto?: (file: File) => void;
	} = $props();
</script>

<div class="flex h-full min-h-0 flex-1 overflow-hidden">
	<div class="flex w-1/2 min-w-0 flex-col overflow-hidden border-r border-paper-border">
		<DiagramEditor bind:value {readonly} {ondocchange} />
	</div>
	<div class="flex w-1/2 min-w-0 flex-col overflow-hidden">
		{#if onphoto}
			<div class="border-b border-paper-border px-4 py-2">
				<DiagramPhotoButtons {onphoto} />
			</div>
		{/if}
		<div class="min-h-0 flex-1">
			<DiagramPreview code={value} />
		</div>
	</div>
</div>
