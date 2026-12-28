import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'fs';
import postgres from 'postgres';
import { loginAsTestUser } from '../e2e/helpers/login';
import { TEST_USER } from '../e2e/helpers/create-test-user';
import { DOC_URL_FILE } from '../e2e/helpers/create-test-document';

// Sobre la app compilada: en `vite dev`, volver a tener red recarga la página.

const headers = { Origin: 'http://localhost:5175' };
const projectId = () => readFileSync(DOC_URL_FILE, 'utf-8').trim().split('/')[2];

async function mutate(page: Page, procedure: string, input: unknown) {
	const res = await page.request.post(`/api/trpc/${procedure}`, { data: { json: input }, headers });
	expect(res.ok(), await res.text()).toBe(true);
	return (await res.json()).result.data.json;
}

/** Lo que hay en el servidor, sin pasar por la página. */
async function onServer(page: Page, documentId: string): Promise<string> {
	const input = encodeURIComponent(JSON.stringify({ json: documentId }));
	const res = await page.request.get(`/api/trpc/documents.withContent?input=${input}`, { headers });
	return (await res.json()).result.data.json.content;
}

async function newDocument(page: Page) {
	const { id } = await mutate(page, 'documents.create', {
		projectId: projectId(),
		title: `Sin red ${crypto.randomUUID()}`,
		type: 'notes'
	});
	return { id, url: `/projects/${projectId()}/documents/${id}` };
}

const editor = (page: Page) => page.locator('.cm-content');

async function open(page: Page, url: string) {
	await page.goto(url, { waitUntil: 'networkidle' });
	await editor(page).click();
}

const save = (page: Page) =>
	page
		.getByRole('button', { name: /^Save( offline)?$/ })
		.filter({ visible: true })
		.first()
		.click();
const exploreLink = (page: Page) =>
	page
		.getByRole('navigation')
		.getByRole('link', { name: 'Explore', exact: true })
		.filter({ visible: true })
		.first();

/** Mete en el navegador una edición en cola, como la dejaría una sesión anterior. */
const putPending = (page: Page, edit: Record<string, unknown>) =>
	page.evaluate(
		(edit) =>
			new Promise<void>((resolve, reject) => {
				const req = indexedDB.open('scholio-offline');
				req.onerror = () => reject(req.error);
				req.onsuccess = () => {
					const tx = req.result.transaction('pendingEdits', 'readwrite');
					tx.objectStore('pendingEdits').add({
						id: crypto.randomUUID(),
						status: 'pending',
						savedAt: new Date(Date.now() - 86_400_000),
						...edit
					});
					tx.oncomplete = () => (req.result.close(), resolve());
					tx.onerror = () => reject(tx.error);
				};
			}),
		edit
	);

test.describe('Cambios hechos sin conexión', () => {
	test.beforeAll(async () => {
		const sql = postgres('postgres://scholio:scholio_test@localhost:5434/scholio_test');
		await sql`
			UPDATE scholio.user_profile SET completed_tutorials = '{document}'
			WHERE user_id = (SELECT id FROM "user" WHERE email = ${TEST_USER.email})
		`;
		await sql.end();
	});

	test.beforeEach(({ page }) => loginAsTestUser(page));

	test('se suben solos al volver la conexión, y se puede seguir escribiendo', async ({
		page,
		context
	}) => {
		const doc = await newDocument(page);
		await open(page, doc.url);
		await context.setOffline(true);
		await page.keyboard.type('escrito sin red ');
		await save(page);
		await expect(page.getByText('Saved offline').first()).toBeVisible();

		await context.setOffline(false);
		await expect.poll(() => onServer(page, doc.id)).toContain('escrito sin red');
		await expect(page.getByText('Saved offline')).toHaveCount(0);

		await editor(page).click();
		await page.keyboard.press('Control+End');
		await page.keyboard.type('y con red');
		await save(page);
		await expect.poll(() => onServer(page, doc.id)).toContain('y con red');
		await expect(page.getByRole('dialog')).toHaveCount(0);
	});

	test('al salir del documento se guardan como borrador', async ({ page }) => {
		const doc = await newDocument(page);
		await open(page, doc.url);
		await page.keyboard.type('salgo con esto a medias');
		await exploreLink(page).click();
		await page.getByRole('button', { name: /leave/i }).click();
		await expect(page).toHaveURL(/\/explore/);
		await expect.poll(() => onServer(page, doc.id)).toContain('salgo con esto a medias');
		await open(page, doc.url);
		await expect(editor(page)).toContainText('salgo con esto a medias');
	});

	test('los de una sesión anterior se suben al abrir la app', async ({ page }) => {
		const doc = await newDocument(page);
		const before = await onServer(page, doc.id);
		await mutate(page, 'documents.saveDraft', { documentId: doc.id, content: 'borrador base' });
		expect(before).not.toBe('borrador base');
		const baseDraftHash = await page.evaluate(async () => {
			const digest = await crypto.subtle.digest(
				'SHA-256',
				new TextEncoder().encode('borrador base')
			);
			return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
		});
		await putPending(page, { documentId: doc.id, content: 'de ayer', baseDraftHash });
		await page.goto(doc.url);
		await expect(editor(page)).toContainText('de ayer');
		expect(await onServer(page, doc.id)).toBe('de ayer');
	});

	test('uno viejo no pisa lo que se escribió después: avisa y se puede copiar', async ({
		page
	}) => {
		const committed = await newDocument(page);
		await mutate(page, 'documents.saveDraft', { documentId: committed.id, content: 'definitivo' });
		await mutate(page, 'documents.commit', { documentId: committed.id, message: 'v2' });
		const drafted = await newDocument(page);
		await mutate(page, 'documents.saveDraft', { documentId: drafted.id, content: 'más nuevo' });
		// Como los guardaba la app antes: sin decir en qué texto se basaban.
		await putPending(page, { documentId: committed.id, content: 'antiguo uno' });
		await putPending(page, { documentId: drafted.id, content: 'antiguo dos' });

		await page.goto('/explore');
		await page.getByRole('button', { name: 'View' }).click();
		await expect(page).toHaveURL(/\/sync-log/);
		await expect(page.getByText('Failed', { exact: true })).toHaveCount(2);
		await expect(page.getByRole('button', { name: 'Copy text' })).toHaveCount(2);
		await page.screenshot({ path: 'test-results/sync-log.png' });
		await page.setViewportSize({ width: 390, height: 800 });
		await page.screenshot({ path: 'test-results/sync-log-mobile.png' });
		expect(await onServer(page, committed.id)).toBe('definitivo');
		expect(await onServer(page, drafted.id)).toBe('más nuevo');
	});

	test('un fallo pasajero del servidor no los da por perdidos', async ({ page, context }) => {
		const doc = await newDocument(page);
		await open(page, doc.url);
		await context.setOffline(true);
		await page.keyboard.type('aguanta un despliegue');
		await save(page);
		await expect(page.getByText('Saved offline').first()).toBeVisible();
		let down = 0;
		await page.route('**/api/trpc/documents.saveDraft**', (route) => {
			down++;
			return route.fulfill({ status: 502, body: 'Bad gateway' });
		});
		await context.setOffline(false);
		await expect.poll(() => down).toBeGreaterThan(0);
		await page.unroute('**/api/trpc/documents.saveDraft**');
		await page.goto('/explore');
		await expect.poll(() => onServer(page, doc.id)).toContain('aguanta un despliegue');
	});

	test('si otro dispositivo cambió el borrador, deja elegir', async ({ page, context }) => {
		const doc = await newDocument(page);
		await open(page, doc.url);
		await context.setOffline(true);
		await page.keyboard.type('mi versión');
		await save(page);
		await expect(page.getByText('Saved offline').first()).toBeVisible();
		await mutate(page, 'documents.saveDraft', { documentId: doc.id, content: 'la del móvil' });
		await context.setOffline(false);
		await expect(page.getByRole('dialog')).toContainText('la del móvil');
		await expect(editor(page)).toContainText('mi versión');
		expect(await onServer(page, doc.id)).toBe('la del móvil');
	});

	test('cerrar sesión avisa si algo no se pudo subir', async ({ page }) => {
		const doc = await newDocument(page);
		await page.goto('/explore', { waitUntil: 'networkidle' });
		await putPending(page, { documentId: doc.id, content: 'sin sitio', baseVersionId: 'otra' });
		await page.getByRole('button', { name: 'Sign out' }).filter({ visible: true }).click();
		await expect(page.getByText('Sign out and lose changes?')).toBeVisible();
		await page.getByRole('button', { name: 'Stay' }).click();
		await expect(page).toHaveURL(/\/explore/);
	});

	test('cerrar sesión los sube antes de borrar los datos locales', async ({ page }) => {
		const doc = await newDocument(page);
		await page.goto('/explore', { waitUntil: 'networkidle' });
		const input = encodeURIComponent(JSON.stringify({ json: doc.id }));
		const res = await page.request.get(`/api/trpc/documents.versionStatus?input=${input}`);
		const baseVersionId = (await res.json()).result.data.json.currentVersionId;
		await putPending(page, { documentId: doc.id, content: 'justo antes de salir', baseVersionId });
		await page.getByRole('button', { name: 'Sign out' }).filter({ visible: true }).click();
		await expect(page).not.toHaveURL(/\/explore/);

		const sql = postgres('postgres://scholio:scholio_test@localhost:5434/scholio_test');
		const [row] = await sql`SELECT draft_content FROM scholio.document WHERE id = ${doc.id}`;
		await sql.end();
		expect(row.draft_content).toBe('justo antes de salir');
	});
});
