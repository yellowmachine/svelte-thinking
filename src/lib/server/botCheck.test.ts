import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HONEYPOT_FIELD } from '$lib/honeypot';

const { privateEnv, publicEnv } = vi.hoisted(() => ({
	privateEnv: {} as Record<string, string | undefined>,
	publicEnv: {} as Record<string, string | undefined>
}));
vi.mock('$env/dynamic/private', () => ({ env: privateEnv }));
vi.mock('$env/dynamic/public', () => ({ env: publicEnv }));

const { checkBot } = await import('./botCheck');

function form(fields: Record<string, string>) {
	const data = new FormData();
	for (const [k, v] of Object.entries(fields)) data.set(k, v);
	return data;
}

const fetchMock = vi.fn();

beforeEach(() => {
	privateEnv.TURNSTILE_SECRET_KEY = 'secret';
	publicEnv.PUBLIC_TURNSTILE_SITE_KEY = 'site';
	fetchMock.mockReset();
	vi.stubGlobal('fetch', fetchMock);
	for (const level of ['info', 'warn', 'error'] as const)
		vi.spyOn(console, level).mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('checkBot', () => {
	it('atrapa a quien rellena el campo trampa, sin llamar a Cloudflare', async () => {
		const data = form({ [HONEYPOT_FIELD]: 'https://spam.test', 'cf-turnstile-response': 't' });
		expect(await checkBot(data)).toBe('trapped');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('acepta un token que Cloudflare da por bueno', async () => {
		fetchMock.mockResolvedValue(Response.json({ success: true }));
		expect(await checkBot(form({ [HONEYPOT_FIELD]: '', 'cf-turnstile-response': 't' }))).toBe('ok');
		const body = fetchMock.mock.calls[0][1].body as URLSearchParams;
		expect(Object.fromEntries(body)).toEqual({ secret: 'secret', response: 't' });
	});

	it('rechaza sin token, sin llamar a Cloudflare', async () => {
		expect(await checkBot(form({}))).toBe('failed');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('rechaza un token inválido', async () => {
		fetchMock.mockResolvedValue(
			Response.json({ success: false, 'error-codes': ['invalid-input-response'] })
		);
		expect(await checkBot(form({ 'cf-turnstile-response': 't' }))).toBe('failed');
	});

	it('rechaza si Cloudflare no responde', async () => {
		fetchMock.mockRejectedValue(new Error('timeout'));
		expect(await checkBot(form({ 'cf-turnstile-response': 't' }))).toBe('failed');
	});

	it.each(['TURNSTILE_SECRET_KEY', 'PUBLIC_TURNSTILE_SITE_KEY'])(
		'sin %s no se exige Turnstile',
		async (key) => {
			delete privateEnv[key];
			delete publicEnv[key];
			expect(await checkBot(form({}))).toBe('ok');
			expect(fetchMock).not.toHaveBeenCalled();
		}
	);
});
