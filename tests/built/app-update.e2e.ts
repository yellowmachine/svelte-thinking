import { readFileSync } from 'fs';
import { test, expect, type Page } from '@playwright/test';
import postgres from 'postgres';
import { loginAsTestUser } from '../e2e/helpers/login';
import { TEST_USER } from '../e2e/helpers/create-test-user';
import { DOC_URL_FILE } from '../e2e/helpers/create-test-document';

type Marked = Window & { sameLoad?: boolean };

/** Una marca en esta carga de la página: con una carga entera desaparece. */
const mark = (page: Page) => page.evaluate(() => void ((window as Marked).sameLoad = true));
const sameLoad = (page: Page) => page.evaluate(() => !!(window as Marked).sameLoad);

/** El servidor dice que hay otra versión, y el usuario vuelve a la app. */
async function deploy(page: Page) {
	await page.route('**/_app/version.json', (route) => route.fulfill({ json: { version: 'new' } }));
	await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
	await expect(notice(page)).toBeVisible();
}

const notice = (page: Page) => page.getByText('A new version of Scholio is available.');
const navLink = (page: Page, name: string) =>
	page
		.getByRole('navigation')
		.getByRole('link', { name, exact: true })
		.filter({ visible: true })
		.first();
const docUrl = () => readFileSync(DOC_URL_FILE, 'utf-8').trim();

async function openDocument(page: Page) {
	await page.goto(docUrl(), { waitUntil: 'networkidle' });
	await page.locator('.cm-content').click();
}

test.describe('Versión nueva de la app', () => {
	test.beforeAll(async () => {
		// El tutorial de la primera visita tapa el editor.
		const sql = postgres('postgres://scholio:scholio_test@localhost:5434/scholio_test');
		await sql`
			UPDATE scholio.user_profile SET completed_tutorials = '{document}'
			WHERE user_id = (SELECT id FROM "user" WHERE email = ${TEST_USER.email})
		`;
		await sql.end();
	});

	test.beforeEach(({ page }) => loginAsTestUser(page));

	test('entra con el siguiente enlace, y no se repite si no entró', async ({ page }) => {
		await page.waitForLoadState('networkidle');
		await mark(page);
		await navLink(page, 'Explore').click();
		await expect(page).toHaveURL(/\/explore/);
		expect(await sameLoad(page)).toBe(true);

		await deploy(page);
		await navLink(page, 'Projects').click();
		await expect(page).toHaveURL(/\/projects$/);
		await expect.poll(() => sameLoad(page)).toBe(false);

		// Sigue habiendo «otra»: el siguiente enlace ya no carga la página entera.
		await page.waitForLoadState('networkidle');
		await deploy(page);
		await mark(page);
		await navLink(page, 'Explore').click();
		await expect(page).toHaveURL(/\/explore/);
		expect(await sameLoad(page)).toBe(true);
	});

	test('con cambios sin guardar, un enlace pregunta antes y no recarga', async ({ page }) => {
		await openDocument(page);
		await page.keyboard.type('sin guardar ');
		await mark(page);
		await deploy(page);
		await navLink(page, 'Explore').click();
		await expect(page.getByText('Leave without saving?')).toBeVisible();
		await page.getByRole('button', { name: 'Stay' }).click();
		expect(await sameLoad(page)).toBe(true);
		await expect(page.locator('.cm-content')).toContainText('sin guardar');
	});

	test('el botón Reload guarda el documento antes de recargar', async ({ page }) => {
		await openDocument(page);
		await page.keyboard.type('guardado al recargar ');
		await mark(page);
		await deploy(page);
		await page.getByRole('button', { name: 'Reload' }).click();
		await expect.poll(() => sameLoad(page).catch(() => true)).toBe(false);
		await expect(page.locator('.cm-content')).toContainText('guardado al recargar');
	});

	test('avisa si falta código que se carga al usarlo', async ({ page }) => {
		const projectId = docUrl().split('/')[2];
		const res = await page.request.post('/api/trpc/documents.create', {
			data: { json: { projectId, title: 'Diagrama', type: 'diagram' } },
			headers: { Origin: 'http://localhost:5175' }
		});
		const { id } = (await res.json()).result.data.json;

		// El despliegue se ha llevado el archivo de Mermaid.
		let missing = 0;
		await page.route('**/_app/immutable/**/*.js', async (route) => {
			const response = await route.fetch();
			if (!(await response.text()).includes('mermaidAPI')) return route.fulfill({ response });
			missing++;
			return route.fulfill({ status: 404 });
		});
		await page.route('**/_app/version.json', (route) =>
			route.fulfill({ json: { version: 'new' } })
		);
		await page.goto(`/projects/${projectId}/documents/${id}`);
		await expect(notice(page)).toBeVisible({ timeout: 15_000 });
		expect(missing).toBeGreaterThan(0);
		await page.screenshot({ path: 'test-results/app-update-notice.png' });
	});
});
