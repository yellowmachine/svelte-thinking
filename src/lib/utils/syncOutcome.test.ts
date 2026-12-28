import { describe, it, expect } from 'vitest';
import { syncOutcome } from './syncOutcome';

const trpcError = (code: string) => Object.assign(new Error(code), { data: { code } });

describe('syncOutcome', () => {
	it('keeps the edit queued when the server did not refuse it', () => {
		expect(syncOutcome(new TypeError('Failed to fetch')).status).toBe('pending');
		expect(syncOutcome(new Error('Unexpected token < in JSON')).status).toBe('pending');
		expect(syncOutcome(trpcError('UNAUTHORIZED')).status).toBe('pending');
		expect(syncOutcome(trpcError('INTERNAL_SERVER_ERROR')).status).toBe('pending');
		expect(syncOutcome(trpcError('toString')).status).toBe('pending');
		expect(syncOutcome(null).status).toBe('pending');
	});

	it('stops trying when the server refused it', () => {
		expect(syncOutcome(trpcError('CONFLICT')).status).toBe('failed');
		expect(syncOutcome(trpcError('NOT_FOUND')).status).toBe('failed');
		expect(syncOutcome(trpcError('FORBIDDEN')).status).toBe('writer_lost');
	});
});
