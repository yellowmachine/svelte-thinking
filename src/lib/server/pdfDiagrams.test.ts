import { describe, it, expect, beforeAll } from 'vitest';
import { asUser, createTestCaller, createTestDb, type TestDb } from '$lib/server/db/test-utils';
import type { Db } from '$lib/server/db';
import { userProfile } from '$lib/server/db/schemas/users.schema';
import { documentTexts } from './documentTexts';
import { drawPdfDiagrams } from './pdfDiagrams';

const OWNER = 'pdf-owner';
const EVE = 'pdf-eve';
const SVG = '<svg viewBox="0 0 10 10"><circle r="3"/></svg>';

let db: TestDb;
let committed: string;
let edited: string;
let empty: string;
let diagram: string;

const rlsOf = (user: string) => (fn: (db: Db) => Promise<unknown>) =>
	asUser(db, user, (tx) => fn(tx as never));

beforeAll(async () => {
	db = await createTestDb();
	await db
		.insert(userProfile)
		.values([OWNER, EVE].map((u) => ({ id: u, userId: u, displayName: u })));
	const { projects, documents } = createTestCaller(db, OWNER);
	const projectId = (await projects.create({ title: 'Paper' })).id;
	let n = 0;
	const create = async (type: 'paper' | 'diagram', content: string) => {
		const { id } = await documents.create({ projectId, title: `${type} ${++n}`, type });
		await documents.saveDraft({ documentId: id, content });
		return id;
	};
	committed = await create('paper', 'v1');
	await documents.commit({ documentId: committed, message: 'v1' });
	edited = await create('paper', 'v1');
	await documents.commit({ documentId: edited, message: 'v1' });
	await documents.saveDraft({ documentId: edited, content: 'v2' });
	empty = await create('paper', '');
	diagram = await create('diagram', SVG);
	await documents.commit({ documentId: diagram, message: 'v1' });
}, 60_000);

describe('documentTexts', () => {
	it('reads the draft, or the last commit when there is no draft', async () => {
		const texts = await rlsOf(OWNER)((tx) => documentTexts(tx, [committed, edited, empty]));
		expect(texts).toEqual(
			new Map([
				[committed, 'v1'],
				[edited, 'v2'],
				[empty, '']
			])
		);
	});
});

describe('drawPdfDiagrams', () => {
	const text = () => `[[diagram:${diagram}|Un dibujo]]`;

	it('draws an embedded diagram', async () => {
		const drawn = await drawPdfDiagrams(rlsOf(OWNER), [text(), text()]);
		expect([...drawn.keys()]).toEqual([diagram]);
		expect(drawn.get(diagram)?.svg).toContain('<circle');
	});

	it('leaves out a diagram the user cannot see', async () => {
		expect((await drawPdfDiagrams(rlsOf(EVE), [text()])).size).toBe(0);
	});
});
