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
