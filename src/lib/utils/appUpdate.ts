// When a new version of the app is loaded on its own. Done by $lib/stores/appUpdate.

/** Tried, and the page is still the old one: not again so soon, or every link would be a full load. */
export const RETRY_MS = 30 * 60_000;

export type UpdateMoment = {
	/** The server has another version. */
	pending: boolean;
	online: boolean;
	unsaved: boolean;
	/** When it was last tried in this tab, or null. */
	lastTry: number | null;
	now: number;
	/** The navigation about to happen. */
	type: string;
	willUnload: boolean;
	sameOrigin: boolean;
};

/**
 * Whether this navigation should load the page whole, which brings the new version.
 *
 * Only links: going back would mix up the history, and a goto() usually follows an action whose
 * notice ("Deleted · Undo") a full load would drop. With unsaved changes the page asks first,
 * and a full load would get ahead of that question.
 */
export function shouldTakeUpdate(m: UpdateMoment): boolean {
	return (
		m.pending &&
		m.online &&
		!m.unsaved &&
		m.type === 'link' &&
		!m.willUnload &&
		m.sameOrigin &&
		(m.lastTry === null || m.now - m.lastTry >= RETRY_MS)
	);
}
