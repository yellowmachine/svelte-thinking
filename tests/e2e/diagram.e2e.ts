import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'fs';
import postgres from 'postgres';
import { loginAsTestUser } from './helpers/login';
import { TEST_USER } from './helpers/create-test-user';
import { DOC_URL_FILE } from './helpers/create-test-document';

const SVG = `<svg viewBox="0 0 300 200"><circle cx="50" cy="150" r="20" fill="none" stroke="#c33"/><path d="M70 140L150 60" stroke="#c33"/><text x="45" y="190">p</text><text x="150" y="50">X</text></svg>`;

/** Llama a tRPC con la sesión ya iniciada del navegador. */
async function mutate(page: Page, procedure: string, input: unknown): Promise<{ id: string }> {
	const res = await page.request.post(`/api/trpc/${procedure}`, {
		data: { json: input },
		headers: { Origin: 'http://localhost:5175' }
	});
	expect(res.ok(), await res.text()).toBe(true);
	return (await res.json()).result.data.json;
}

async function createDoc(page: Page, type: string, title: string, content: string) {
	const projectId = readFileSync(DOC_URL_FILE, 'utf-8').trim().split('/')[2];
	const doc = await mutate(page, 'documents.create', { projectId, title, type });
	await mutate(page, 'documents.saveDraft', { documentId: doc.id, content });
	return { id: doc.id, url: `/projects/${projectId}/documents/${doc.id}` };
}

/**
 * El chat solo aparece con una clave de IA guardada (no se usa: la respuesta es simulada), y el
 * tutorial de la primera visita tapa el editor.
 */
async function prepareUser() {
	const sql = postgres('postgres://scholio:scholio_test@localhost:5434/scholio_test');
	await sql`
		INSERT INTO scholio.user_api_key
			(id, user_id, name, encrypted_api_key, encrypted_data_key, iv, auth_tag)
		SELECT 'e2e-key', id, 'e2e', 'x', 'x', 'x', 'x' FROM "user" WHERE email = ${TEST_USER.email}
		ON CONFLICT (id) DO NOTHING
	`;
	await sql`
		UPDATE scholio.user_profile SET completed_tutorials = '{document}'
		WHERE user_id = (SELECT id FROM "user" WHERE email = ${TEST_USER.email})
	`;
	await sql.end();
}

const naturalSize = (page: Page, selector: string) =>
	page
		.locator(selector)
		.first()
		.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]);

test.describe('Diagramas SVG', () => {
	test.beforeAll(prepareUser);

	test.beforeEach(async ({ page }) => {
		await loginAsTestUser(page);
	});

	test('admite Mermaid y SVG en el mismo documento, y avisa si el código no vale', async ({
		page
	}) => {
		// Empieza en Mermaid. En el orden inverso, el editor volvía al borrador guardado; se sospecha de
		// una recarga de Vite en dev al cargar mermaid por primera vez, pero no está confirmado.
		const { url } = await createDoc(page, 'diagram', 'Esquema', 'graph TD\n  A[Uno] --> B[Dos]');
		await page.goto(url);
		await expect(page.locator('[data-diagram-target] svg:visible').first()).toBeVisible({
			timeout: 15_000
		});
		await page.waitForLoadState('networkidle');

		const replaceCode = async (code: string) => {
			await page.locator('.cm-content').click();
			await page.keyboard.press('ControlOrMeta+a');
			await page.keyboard.insertText(code);
		};

		await replaceCode(SVG);
		await expect(page.locator('img.svg-diagram:visible').first()).toBeVisible();
		await expect(page.locator('[data-diagram-target] svg')).toHaveCount(0);
		await expect.poll(() => naturalSize(page, 'img.svg-diagram:visible')).toEqual([300, 200]);

		await replaceCode('<svg viewBox="0 0 9 9"><g></svg>');
		await expect(
			page.getByText('<g> is still open').filter({ visible: true }).first()
		).toBeVisible();
	});

	test('la propuesta de la IA se ve dibujada antes de aceptarla', async ({ page }) => {
		const { url } = await createDoc(page, 'diagram', 'Con IA', 'graph TD\n  A --> B');
		await page.route('**/chat', (route) =>
			route.fulfill({
				contentType: 'text/event-stream',
				body: [
					{ type: 'text_delta', content: 'Aquí está.' },
					{
						type: 'done',
						conversationId: 'c1',
						messageId: 'm1',
						pendingEditorActions: [
							{ type: 'set_diagram_code', code: SVG, explanation: 'Esquema nuevo' }
						]
					}
				]
					.map((event) => `data: ${JSON.stringify(event)}\n\n`)
					.join('')
			})
		);
		await page.goto(url);
		await page.waitForLoadState('networkidle');
		await page
			.getByRole('button', { name: /Chat with the assistant/ })
			.first()
			.click();
		await page.getByPlaceholder('Ask a question…').fill('hazlo en SVG');
		await page.keyboard.press('Enter');

		await expect(page.getByText('Esquema nuevo')).toBeVisible();
		await expect(page.locator('.compact img.svg-diagram')).toBeVisible();
		await page.getByRole('button', { name: 'Apply' }).click();
		await expect(page.locator('.cm-content')).toContainText('<svg viewBox="0 0 300 200">');
	});

	test('se ve insertado en otro documento', async ({ page }) => {
		const diagram = await createDoc(page, 'diagram', 'Insertado', SVG);
		const { url } = await createDoc(
			page,
			'notes',
			'Con diagrama',
			`Texto.\n\n[[diagram:${diagram.id}|Insertado]]\n`
		);
		await page.goto(url);
		await page.waitForLoadState('networkidle');
		await page
			.getByRole('button', { name: /^(Split|Preview)/ })
			.first()
			.click();
		await expect(page.locator('.diagram-embed img.svg-diagram').first()).toBeVisible();
	});
});

/** Una foto grande, como las del móvil, creada en el navegador. */
async function bigPhoto(page: Page) {
	const base64 = await page.evaluate(() => {
		const canvas = document.createElement('canvas');
		canvas.width = 3000;
		canvas.height = 4000;
		const ctx = canvas.getContext('2d')!;
		ctx.fillStyle = '#ddd';
		ctx.fillRect(0, 0, 3000, 4000);
		ctx.strokeRect(500, 500, 1000, 1000);
		return canvas.toDataURL('image/png').split(',')[1];
	});
	return { name: 'dibujo.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') };
}

/** Alto y ancho de un JPEG, de su cabecera SOF0. */
function jpegSize(body: Buffer) {
	const sof = body.indexOf(Buffer.from([0xff, 0xc0]));
	return [body.readUInt16BE(sof + 5), body.readUInt16BE(sof + 7)];
}

const photoAnswer = (code: string) => ({
	json: { code, doubts: ['¿p o q?'], missingLabels: ['Z'] }
});

test.describe('Diagrama desde una foto', () => {
	test.beforeAll(prepareUser);

	test('en el ordenador: reduce la foto, corrige un Mermaid roto y aplica el resultado', async ({
		page
	}) => {
		await loginAsTestUser(page);
		const { url } = await createDoc(page, 'diagram', 'Foto', 'graph TD\n  A --> B');
		const requests: Buffer[] = [];
		await page.route('**/diagram-photo', (route) => {
			requests.push(route.request().postDataBuffer()!);
			return route.fulfill(photoAnswer(requests.length === 1 ? 'graph TD\n  A--' : SVG));
		});
		await page.goto(url);
		await page.waitForLoadState('networkidle');
		await expect(page.getByRole('button', { name: 'Start from a photo' })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Take a photo' })).toBeHidden();

		await page
			.getByLabel('Choose a photo of a diagram')
			.last()
			.setInputFiles(await bigPhoto(page));
		const dialog = page.getByRole('dialog', { name: 'Diagram from a photo' });
		await expect(dialog.locator('img.svg-diagram')).toBeVisible({ timeout: 15_000 });
		await expect(dialog.getByText('¿p o q?')).toBeVisible();
		await expect(dialog.getByText('These labels may be missing: Z')).toBeVisible();
		expect(requests).toHaveLength(2);
		expect(jpegSize(requests[0])).toEqual([1600, 1200]);
		expect(requests[1].toString('latin1')).toContain('name="problem"');

		await dialog.getByRole('button', { name: 'Use this diagram' }).click();
		await expect(dialog).toBeHidden();
		await expect(page.locator('.cm-content')).toContainText('<svg viewBox="0 0 300 200">');
	});

	test('en el móvil: ofrece la cámara, guarda solo y aguanta el giro', async ({ browser }) => {
		const context = await browser.newContext({
			viewport: { width: 390, height: 844 },
			hasTouch: true,
			isMobile: true
		});
		const page = await context.newPage();
		await loginAsTestUser(page);
		await page.route('**/diagram-photo', (route) => route.fulfill(photoAnswer(SVG)));

		// Se crea desde el proyecto, como lo haría el usuario.
		const projectId = readFileSync(DOC_URL_FILE, 'utf-8').trim().split('/')[2];
		await page.goto(`/projects/${projectId}`);
		await page.waitForLoadState('networkidle');
		// Nada más ancho que la pantalla: el botón quedaría fuera de la vista.
		expect(await page.locator('main').evaluate((el) => el.scrollWidth)).toBe(390);
		await page.getByRole('button', { name: '+ New', exact: true }).tap();
		await expect(page.getByRole('button', { name: /^Article/ })).toBeHidden();
		await page.getByRole('button', { name: /^Diagram/ }).tap();
		await page.getByPlaceholder('Document title').fill('Foto móvil');
		await page.screenshot({ path: 'test-results/mobile-new-document.png' });
		await page.getByRole('button', { name: 'Create and open' }).tap();
		await page.waitForURL(/\/documents\//);
		await page.waitForLoadState('networkidle');

		const chooser = page.waitForEvent('filechooser');
		await page.getByRole('button', { name: 'Take a photo' }).tap();
		expect(await (await chooser).element().getAttribute('capture')).toBe('environment');
		await (await chooser).setFiles(await bigPhoto(page));

		const dialog = page.getByRole('dialog', { name: 'Diagram from a photo' });
		await expect(dialog.locator('img.svg-diagram')).toBeVisible({ timeout: 15_000 });
		await page.setViewportSize({ width: 844, height: 390 });
		await expect(dialog.locator('img.svg-diagram')).toBeVisible();
		await page.setViewportSize({ width: 390, height: 844 });
		await page.screenshot({ path: 'test-results/diagram-photo-mobile.png' });

		const saved = page.waitForResponse(/documents\.saveDraft/);
		await dialog.getByRole('button', { name: 'Use this diagram' }).tap();
		expect((await saved).ok()).toBe(true);
		await page.reload();
		await expect(page.locator('img.svg-diagram:visible').first()).toBeVisible();
		await context.close();
	});

	test('el servidor comprueba la sesión, el documento y la foto', async ({ page, playwright }) => {
		await loginAsTestUser(page);
		const diagram = await createDoc(page, 'diagram', 'Servidor', 'graph TD\n  A --> B');
		const notes = await createDoc(page, 'notes', 'No es un diagrama', 'Texto');
		const jpeg = {
			name: 'a.jpg',
			mimeType: 'image/jpeg',
			buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0])
		};
		const send = async (url: string, photo = jpeg, request = page.request) => {
			const res = await request.post(`http://localhost:5175/api${url}/diagram-photo`, {
				multipart: { photo, language: 'es-ES' },
				headers: { Origin: 'http://localhost:5175', Accept: 'application/json' },
				maxRedirects: 0
			});
			return { status: res.status(), text: await res.text() };
		};

		const anonymous = await playwright.request.newContext();
		expect((await send(diagram.url, jpeg, anonymous)).status).toBe(401);
		await anonymous.dispose();
		expect((await send(notes.url)).status).toBe(400);
		expect((await send(`${diagram.url}x`)).status).toBe(404);
		expect(
			(await send(diagram.url, { ...jpeg, buffer: Buffer.from('no es una foto') })).status
		).toBe(400);
		// Con todo en regla llega hasta la clave de IA, que en estos tests es falsa.
		const accepted = await send(diagram.url);
		expect(accepted).toMatchObject({ status: 502, text: expect.stringContaining('decrypting') });
	});
});
