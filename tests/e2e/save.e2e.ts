import { test, expect } from '@playwright/test';
import { readFileSync } from 'fs';
import postgres from 'postgres';
import { loginAsTestUser } from './helpers/login';
import { TEST_USER } from './helpers/create-test-user';
import { DOC_URL_FILE } from './helpers/create-test-document';

const TEST_CONTENT = 'Contenido de prueba para verificar el guardado.';

function getDocUrl() {
	return readFileSync(DOC_URL_FILE, 'utf-8').trim();
}

test.describe('Guardado de documentos', () => {
	test.beforeAll(async () => {
		// El tutorial de la primera visita tapa el botón Guardar.
		const sql = postgres('postgres://scholio:scholio_test@localhost:5434/scholio_test');
		await sql`
			UPDATE scholio.user_profile SET completed_tutorials = '{document}'
			WHERE user_id = (SELECT id FROM "user" WHERE email = ${TEST_USER.email})
		`;
		await sql.end();
	});

	test('botón Guardar persiste el contenido tras recargar', async ({ page }) => {
		await loginAsTestUser(page);
		await page.goto(getDocUrl());

		// Escribir en CodeMirror
		const editor = page.locator('.cm-content');
		await editor.click();
		await page.keyboard.type(TEST_CONTENT);

		// El status cambia a "Cambios sin guardar"
		await expect(page.getByText('Unsaved changes')).toBeVisible();

		// Guardar y esperar a que el servidor confirme el draft
		await Promise.all([
			page.waitForResponse(
				(res) => res.url().includes('/api/trpc/') && res.request().method() === 'POST'
			),
			page.getByRole('button', { name: 'Save', exact: true }).click()
		]);

		// Status cambia a "Guardado"
		await expect(page.getByText('Saved').last()).toBeVisible();

		// Recargar y verificar que el contenido persiste
		await page.reload();
		await page.waitForLoadState('networkidle');

		// El contenido debe estar en el editor
		await expect(page.locator('.cm-content')).toContainText(TEST_CONTENT, { timeout: 8000 });
	});

	test('botón Guardar está deshabilitado sin cambios', async ({ page }) => {
		await loginAsTestUser(page);
		await page.goto(getDocUrl());

		// Sin editar, el botón Guardar del desktop está disabled
		const saveButton = page.getByRole('button', { name: 'Save', exact: true });
		await expect(saveButton).toBeDisabled();
	});
});
