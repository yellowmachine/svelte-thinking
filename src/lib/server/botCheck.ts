/**
 * Freno a los bots en los formularios públicos: campo trampa y Cloudflare Turnstile.
 *
 * Turnstile solo actúa con sus dos claves puestas (PUBLIC_TURNSTILE_SITE_KEY y
 * TURNSTILE_SECRET_KEY); sin ellas queda el campo trampa.
 */
import { env } from '$env/dynamic/private';
import { env as publicEnv } from '$env/dynamic/public';
import { HONEYPOT_FIELD } from '$lib/honeypot';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TOKEN_FIELD = 'cf-turnstile-response';
const MAX_TOKEN_LENGTH = 2048;

export const BOT_CHECK_FAILED = 'We could not verify that you are human. Please try again.';

/**
 * - `ok`: adelante.
 * - `trapped`: cayó en el campo trampa. Responder como si todo hubiera ido bien, sin hacer nada.
 * - `failed`: Turnstile no lo da por bueno (o no responde). Pedir que lo intente de nuevo.
 */
export type BotCheck = 'ok' | 'trapped' | 'failed';

export async function checkBot(data: FormData): Promise<BotCheck> {
	if (data.get(HONEYPOT_FIELD)) {
		console.info('[botCheck] Submission dropped by the honeypot');
		return 'trapped';
	}

	const secret = env.TURNSTILE_SECRET_KEY;
	if (!secret || !publicEnv.PUBLIC_TURNSTILE_SITE_KEY) return 'ok';

	const token = data.get(TOKEN_FIELD);
	if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_LENGTH) return 'failed';

	try {
		const res = await fetch(SITEVERIFY_URL, {
			method: 'POST',
			body: new URLSearchParams({ secret, response: token }),
			signal: AbortSignal.timeout(5000)
		});
		const result = (await res.json()) as { success: boolean; 'error-codes'?: string[] };
		if (result.success === true) return 'ok';
		console.warn('[botCheck] Turnstile rejected a submission:', result['error-codes']);
	} catch (err) {
		console.error('[botCheck] Turnstile siteverify failed:', err);
	}
	return 'failed';
}
