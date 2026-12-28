import { inArray } from 'drizzle-orm';
import type { Db } from '$lib/server/db';
import { document, documentVersion } from '$lib/server/db/schemas/documents.schema';

/** Current text of some documents, by id: the draft if there is one, else the last commit. */
export async function documentTexts(db: Db, ids: string[]): Promise<Map<string, string>> {
	const docs = await db
		.select({
			id: document.id,
			draft: document.draftContent,
			versionId: document.currentVersionId
		})
		.from(document)
		.where(inArray(document.id, ids));
	const versionIds = docs.flatMap((d) => (d.draft === null && d.versionId ? [d.versionId] : []));
	const versions = versionIds.length
		? await db
				.select({ id: documentVersion.id, content: documentVersion.content })
				.from(documentVersion)
				.where(inArray(documentVersion.id, versionIds))
		: [];
	const contentOf = new Map(versions.map((v) => [v.id, v.content]));
	return new Map(docs.map((d) => [d.id, d.draft ?? contentOf.get(d.versionId ?? '') ?? '']));
}
