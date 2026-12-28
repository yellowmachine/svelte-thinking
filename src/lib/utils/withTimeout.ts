/** Waits for the promise, but no longer than `ms`. */
export const withTimeout = (promise: Promise<unknown>, ms: number): Promise<void> =>
	Promise.race([promise, new Promise((done) => setTimeout(done, ms))]).then(() => {});
