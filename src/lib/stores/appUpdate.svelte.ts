/**
 * Brings a new version of the app into tabs that were already open.
 *
 * SvelteKit says when there is one (`updated`: every few minutes, see version.pollInterval in
 * svelte.config.js, and when the user comes back to the app). It is then loaded with the next
 * link, as a full page load. Whoever stays on one page gets a notice with a Reload button.
 */
import { updated } from '$app/state';
import type { BeforeNavigate } from '@sveltejs/kit';
import { shouldTakeUpdate } from '$lib/utils/appUpdate';
import { confirmDialog } from './confirm.svelte';
import { toasts } from './flash.svelte';
import { onlineStore } from './online.svelte';

const TRIED_KEY = 'scholio-update-tried';

type UnsavedWork = {
	isDirty: () => boolean;
	/** Saves it; without this, the user is asked before losing it. */
	save?: () => Promise<void>;
};

class AppUpdate {
	/** Loading the new version; NavigationProgress shows it. */
	taking = $state(false);
	#unsaved = new Set<UnsavedWork>();
	#toastId: number | null = null;

	/** For pages with an editor: `$effect(() => appUpdate.protect({ isDirty: () => isDirty }))`. */
	protect(work: UnsavedWork): () => void {
		this.#unsaved.add(work);
		return () => this.#unsaved.delete(work);
	}

	#dirty() {
		return [...this.#unsaved].filter((work) => work.isDirty());
	}

	/** Starts watching; returns the cleanup. */
	watch(): () => void {
		const onVisible = () => {
			if (document.visibilityState === 'visible') void updated.check();
		};
		// Code loaded on demand (Mermaid, charts) that the new version no longer has.
		const onMissingCode = async () => {
			if (await updated.check()) this.announce();
		};
		// Back to this page as it was, from the browser's back/forward cache.
		const onPageShow = () => (this.taking = false);
		document.addEventListener('visibilitychange', onVisible);
		window.addEventListener('vite:preloadError', onMissingCode);
		window.addEventListener('pageshow', onPageShow);
		return () => {
			document.removeEventListener('visibilitychange', onVisible);
			window.removeEventListener('vite:preloadError', onMissingCode);
			window.removeEventListener('pageshow', onPageShow);
		};
	}

	announce() {
		if (toasts.items.some((toast) => toast.id === this.#toastId)) return;
		this.#toastId = toasts.push('A new version of Scholio is available.', 'info', {
			duration: null,
			action: { label: 'Reload', run: () => this.#reload() }
		});
	}

	onNavigate({ type, to, willUnload, cancel }: BeforeNavigate) {
		if (!to) return;
		const take = shouldTakeUpdate({
			pending: updated.current,
			online: onlineStore.online,
			unsaved: this.#dirty().length > 0,
			lastTry: this.#lastTry(),
			now: Date.now(),
			type,
			willUnload,
			sameOrigin: to.url.origin === location.origin
		});
		if (!take) return;
		cancel();
		try {
			sessionStorage.setItem(TRIED_KEY, String(Date.now()));
		} catch {
			// Without storage it could not tell a failed try, and would repeat it with every link.
		}
		this.taking = true;
		location.href = to.url.href;
	}

	#lastTry(): number | null {
		try {
			const at = sessionStorage.getItem(TRIED_KEY);
			return at === null ? null : Number(at);
		} catch {
			return Date.now();
		}
	}

	async #reload() {
		for (const work of this.#dirty()) await work.save?.();
		if (
			this.#dirty().length > 0 &&
			!(await confirmDialog({
				title: 'Reload without saving?',
				message: 'Your latest changes have not been saved and would be lost.',
				confirmLabel: 'Reload',
				cancelLabel: 'Stay',
				danger: true
			}))
		)
			return;
		this.taking = true;
		location.reload();
	}
}

export const appUpdate = new AppUpdate();
