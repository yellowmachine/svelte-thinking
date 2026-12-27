<script lang="ts">
	import './layout.css';
	import { untrack } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { updated } from '$app/state';
	import favicon from '$lib/assets/favicon.svg';
	import { appUpdate } from '$lib/stores/appUpdate.svelte';
	import { einkStore } from '$lib/stores/eink.svelte';
	import { onlineStore } from '$lib/stores/online.svelte';
	import Toaster from '$lib/components/ui/Toaster.svelte';
	import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
	import NavigationProgress from '$lib/components/ui/NavigationProgress.svelte';

	let { children } = $props();

	beforeNavigate((navigation) => appUpdate.onNavigate(navigation));
	$effect(() => appUpdate.watch());
	$effect(() => {
		if (updated.current) untrack(() => appUpdate.announce());
	});

	$effect(() => {
		einkStore.init();
		onlineStore.init();

		if ('serviceWorker' in navigator) {
			navigator.serviceWorker.register('/sw-offline.js', { scope: '/' }).catch(() => {});
		}

		const handler = (e: PageTransitionEvent) => {
			if (e.persisted) {
				console.log('[offline] bfcache: page restored — re-checking network state');
				onlineStore.refresh();
			}
		};
		window.addEventListener('pageshow', handler);
		return () => window.removeEventListener('pageshow', handler);
	});
</script>

<svelte:head><link rel="icon" href={favicon} /></svelte:head>

<a
	href="#main-content"
	class="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-lg focus:bg-accent focus:px-4 focus:py-2 focus:font-sans focus:text-sm focus:font-semibold focus:text-white"
>
	Skip to main content
</a>

{#if !onlineStore.online}
	<div
		class="fixed right-0 bottom-0 left-0 z-50 flex items-center justify-center gap-2 bg-ink px-4 py-2 dark:bg-dark-paper-border"
	>
		<span class="h-2 w-2 rounded-full bg-amber-400"></span>
		<p class="font-sans text-xs font-medium text-paper dark:text-dark-ink">
			Without connection — showing saved content
		</p>
	</div>
{/if}

{@render children()}

<NavigationProgress />
<Toaster />
<ConfirmDialog />
