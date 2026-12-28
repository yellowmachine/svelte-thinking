import { error, json } from '@sveltejs/kit';
import { TRPCError } from '@trpc/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { document } from '$lib/server/db/schemas/documents.schema';
import { diagramFromPhoto, DiagramPhotoError } from '$lib/server/diagramFromPhoto';
import { isNetworkError, logUsage, resolveTaskKey } from '$lib/server/trpc/routers/ai';
import type { WithRLS } from '$lib/server/trpc/routers/ai';

// The browser shrinks the photo first (see $lib/utils/photo), so this is generous.
const MAX_SIZE = 5 * 1024 * 1024;

const fieldsSchema = z.object({
	language: z
		.string()
		.regex(/^[a-z]{2,3}(-[a-z\d]{2,8})*$/i)
		.catch('en'),
	failedCode: z.string().max(100_000).optional(),
	problem: z.string().max(2000).optional()
});

/** Reads a photo of a hand-drawn diagram. The photo is only passed on to the model, never stored. */
export const POST: RequestHandler = async (event) => {
	const user = event.locals.user;
	if (!user) error(401, 'Not authenticated');
	const { id: projectId, docId } = event.params;
	const withRLS = event.locals.withRLS as WithRLS;

	const [doc] = (await withRLS((db) =>
		db
			.select({ type: document.type })
			.from(document)
			.where(and(eq(document.id, docId), eq(document.projectId, projectId)))
			.limit(1)
	)) as { type: string }[];
	if (!doc) error(404, 'Document not found');
	if (doc.type !== 'diagram') error(400, 'This document is not a diagram.');

	const form = await event.request.formData().catch(() => null);
	const photo = form?.get('photo');
	if (!(photo instanceof File)) error(400, 'No photo was received.');
	if (photo.size > MAX_SIZE) error(413, 'The photo is too large.');
	const bytes = Buffer.from(await photo.arrayBuffer());
	// By its first bytes: photo.type is no use, Bun makes it up from the file name.
	if (bytes.subarray(0, 3).toString('hex') !== 'ffd8ff') error(400, 'The photo must be a JPEG.');
	const fields = fieldsSchema.safeParse({
		language: form?.get('language'),
		failedCode: form?.get('failedCode') ?? undefined,
		problem: form?.get('problem') ?? undefined
	});
	if (!fields.success) error(400, 'Invalid request');
	const { language, failedCode, problem } = fields.data;

	try {
		const { apiKey, model, resolvedOrgId } = await resolveTaskKey(
			withRLS,
			user.id,
			'diagram-photo',
			projectId
		);
		const draft = await diagramFromPhoto({
			photo: bytes,
			mimeType: 'image/jpeg',
			language,
			apiKey,
			model,
			failed: failedCode && problem ? { code: failedCode, problem } : undefined,
			signal: event.request.signal,
			onUsage: (usage) =>
				logUsage(withRLS, {
					orgId: resolvedOrgId,
					projectId,
					userId: user.id,
					model,
					task: 'diagram-photo',
					usage
				})
		});
		return json(draft);
	} catch (e) {
		if (event.request.signal.aborted) error(499, 'Cancelled');
		if (e instanceof DiagramPhotoError) error(422, e.message);
		if (e instanceof TRPCError) error(e.code === 'PRECONDITION_FAILED' ? 412 : 502, e.message);
		if (e instanceof Error && e.name === 'TimeoutError')
			error(504, 'The AI took too long to answer. Please try again.');
		if (isNetworkError(e)) error(502, 'The connection was interrupted. Please try again.');
		throw e;
	}
};
