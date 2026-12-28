import { describe, it, expect, beforeAll } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import {
	asAnon,
	asUser,
	createTestDb,
	createTestCaller,
	type TestDb
} from '$lib/server/db/test-utils';
import { rowsOf } from '$lib/server/db/rows';
import { userProfile } from '$lib/server/db/schemas/users.schema';
import { projectCollaborator } from '$lib/server/db/schemas/projects.schema';
import { comment } from '$lib/server/db/schemas/comments.schema';

const OWNER = 'status-owner';
const ANA = 'status-ana';
const BEA = 'status-bea';
const EVE = 'status-eve';

let db: TestDb;
let projectId: string;
let documentId: string;
let commentId: string;

const as = (user: string) => createTestCaller(db, user).comments;
const stored = async (id = commentId) =>
	(await db.select().from(comment).where(eq(comment.id, id)))[0];
const note = (document: string) => ({
	documentId: document,
	content: 'Falta',
	paragraphNumber: 1,
	anchorText: undefined,
	lineStart: undefined,
	lineEnd: undefined,
	characterStart: undefined,
	characterEnd: undefined
});

/** The function on its own, without the router's SELECT under RLS in front. */
const direct = (user: string | null, id: string) => {
	const call = (tx: TestDb) =>
		rowsOf<{ id: string | null }>(
			tx as never,
			sql`SELECT scholio.set_comment_status(${id}, 'resolved') AS id`
		);
	return user === null ? asAnon(db, call) : asUser(db, user, call);
};

beforeAll(async () => {
	db = await createTestDb();
	await db
		.insert(userProfile)
		.values([OWNER, ANA, BEA, EVE].map((u) => ({ id: u, userId: u, displayName: u })));
	const owner = createTestCaller(db, OWNER);
	projectId = (await owner.projects.create({ title: 'Paper' })).id;
	documentId = (await owner.documents.create({ projectId, title: 'Intro', type: 'paper' })).id;
	await db.insert(projectCollaborator).values([
		{ id: 's-ana', projectId, userId: ANA, ownerUserId: OWNER, role: 'reviewer' },
		{ id: 's-bea', projectId, userId: BEA, ownerUserId: OWNER, role: 'coauthor' }
	]);
	commentId = (await as(ANA).createInline(note(documentId))).id;
}, 60_000);

describe('comments.resolve / reopen', () => {
	it("lets the project owner resolve and reopen a collaborator's comment", async () => {
		await as(OWNER).resolve(commentId);
		expect(await stored()).toMatchObject({ status: 'resolved', content: 'Falta', authorId: ANA });
		await as(OWNER).reopen(commentId);
		expect((await stored()).status).toBe('open');
	});

	it('lets its author do it too', async () => {
		await as(ANA).resolve(commentId);
		expect((await stored()).status).toBe('resolved');
		await as(ANA).reopen(commentId);
		expect((await stored()).status).toBe('open');
	});

	it('refuses other collaborators, outsiders and no user', async () => {
		await expect(as(BEA).resolve(commentId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(as(EVE).resolve(commentId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		await expect(direct(EVE, commentId)).rejects.toThrow();
		await expect(direct(null, commentId)).rejects.toThrow();
		expect((await stored()).status).toBe('open');
	});

	it("still doesn't let the owner edit or delete it", async () => {
		await expect(as(OWNER).update({ id: commentId, content: 'x' })).rejects.toMatchObject({
			code: 'NOT_FOUND'
		});
		await expect(as(OWNER).delete(commentId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		expect((await stored()).content).toBe('Falta');
	});

	it('leaves out replies, and private documents of others', async () => {
		const reply = await as(ANA).addReply({ commentId, content: 'Sí' });
		await expect(as(OWNER).resolve(reply.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });

		const ana = createTestCaller(db, ANA);
		const own = await ana.documents.create({
			projectId,
			title: 'Mis notas',
			type: 'notes',
			isPrivate: true
		});
		const mine = await as(ANA).createInline(note(own.id));
		await expect(as(OWNER).resolve(mine.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		await expect(direct(OWNER, mine.id)).rejects.toThrow();
		await as(ANA).resolve(mine.id);
		expect((await stored(mine.id)).status).toBe('resolved');
	});
});
