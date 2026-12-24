<script lang="ts" module>
	type Turnstile = {
		render(container: HTMLElement, options: Record<string, unknown>): string;
		reset(widgetId: string): void;
		remove(widgetId: string): void;
	};

	const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
	let loading: Promise<Turnstile> | undefined;

	function loadTurnstile(): Promise<Turnstile> {
		loading ??= new Promise<Turnstile>((resolve, reject) => {
			const script = document.createElement('script');
			script.src = SCRIPT_URL;
			script.async = true;
			script.onload = () => resolve((window as unknown as { turnstile: Turnstile }).turnstile);
			script.onerror = () => {
				script.remove();
				loading = undefined;
				reject(new Error('Turnstile did not load'));
			};
			document.head.append(script);
		});
		return loading;
	}
</script>

<script lang="ts">
	// Va dentro del <form>: Turnstile añade ahí su campo oculto con el token.
	// El servidor lo comprueba con checkBot ($lib/server/botCheck).
	import type { Attachment } from 'svelte/attachments';
	import { env } from '$env/dynamic/public';
	import { HONEYPOT_FIELD } from '$lib/honeypot';

	const siteKey = env.PUBLIC_TURNSTILE_SITE_KEY;

	let failed = $state(false);
	let api: Turnstile | undefined;
	let widgetId: string | undefined;

	/** Cada token vale para un solo envío: tras uno fallido hay que pedir otro. */
	export function reset() {
		if (api && widgetId) api.reset(widgetId);
	}

	const widget: Attachment<HTMLElement> = (node) => {
		let destroyed = false;
		loadTurnstile().then(
			(turnstile) => {
				if (destroyed) return;
				api = turnstile;
				widgetId = turnstile.render(node, {
					sitekey: siteKey,
					size: 'flexible',
					theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
					callback: () => (failed = false),
					'error-callback': () => {
						failed = true;
					}
				});
			},
			() => {
				if (!destroyed) failed = true;
			}
		);
		return () => {
			destroyed = true;
			if (api && widgetId) api.remove(widgetId);
			widgetId = undefined;
		};
	};
</script>

<div class="absolute -left-[9999px]" aria-hidden="true">
	<label>
		Leave this field empty
		<input type="text" name={HONEYPOT_FIELD} tabindex="-1" autocomplete="off" />
	</label>
</div>

{#if siteKey}
	<div {@attach widget}></div>
	<noscript>
		<p class="font-sans text-sm text-ink-muted">Enable JavaScript to send this form.</p>
	</noscript>
	{#if failed}
		<p class="font-sans text-sm text-danger">
			The anti-bot check could not load. Disable any content blocker for this page and reload.
		</p>
	{/if}
{/if}
