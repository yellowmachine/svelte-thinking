import { describe, expect, it } from 'vitest';
import { RETRY_MS, shouldTakeUpdate, type UpdateMoment } from './appUpdate';

const link: UpdateMoment = {
	pending: true,
	online: true,
	unsaved: false,
	lastTry: null,
	now: 10 * RETRY_MS,
	type: 'link',
	willUnload: false,
	sameOrigin: true
};

describe('shouldTakeUpdate', () => {
	it('takes the new version on the next link', () => {
		expect(shouldTakeUpdate(link)).toBe(true);
	});

	it.each([
		['there is no new version', { pending: false }],
		['there is no connection', { online: false }],
		['there are unsaved changes', { unsaved: true }],
		['going back', { type: 'popstate' }],
		['navigating after an action', { type: 'goto' }],
		['the page is unloading anyway', { willUnload: true }],
		['the link leaves the app', { sameOrigin: false }],
		['it was just tried', { lastTry: link.now - RETRY_MS + 1 }]
	])('does not when %s', (_, change) => {
		expect(shouldTakeUpdate({ ...link, ...change })).toBe(false);
	});

	it('tries again after a while', () => {
		expect(shouldTakeUpdate({ ...link, lastTry: link.now - RETRY_MS })).toBe(true);
	});
});
