<script lang="ts">
	import Camera from '@lucide/svelte/icons/camera';
	import ImageUp from '@lucide/svelte/icons/image-up';
	import Button from '$lib/components/ui/Button.svelte';

	let { onphoto }: { onphoto: (file: File) => void } = $props();

	let cameraInput: HTMLInputElement;
	let fileInput: HTMLInputElement;

	function picked(e: Event & { currentTarget: HTMLInputElement }) {
		const file = e.currentTarget.files?.[0];
		// Cleared so that choosing the same photo again also counts as a change.
		e.currentTarget.value = '';
		if (file) onphoto(file);
	}
</script>

<div class="flex flex-wrap gap-2">
	<!-- Only phones and tablets open the camera with `capture`; a computer would show the file picker. -->
	<span class="hidden pointer-coarse:inline-flex">
		<Button variant="secondary" icon={Camera} onclick={() => cameraInput.click()}>
			Take a photo
		</Button>
	</span>
	<Button variant="secondary" icon={ImageUp} onclick={() => fileInput.click()}>
		Start from a photo
	</Button>
	<input
		bind:this={cameraInput}
		type="file"
		accept="image/*"
		capture="environment"
		class="hidden"
		aria-label="Take a photo of a diagram"
		onchange={picked}
	/>
	<input
		bind:this={fileInput}
		type="file"
		accept="image/*"
		class="hidden"
		aria-label="Choose a photo of a diagram"
		onchange={picked}
	/>
</div>
