import { test, expect } from '@playwright/test';
import { generateTotpCode, TEST_USER } from './helpers/create-test-user';

test.describe('Autenticación con 2FA', () => {
	test('login correcto con 2FA', async ({ page }) => {
		await page.goto('/login', { waitUntil: 'networkidle' });
		await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

		await page.fill('input[name="email"]', TEST_USER.email);
		await page.fill('input[name="password"]', TEST_USER.password);
		await page.click('button[type="submit"]');

		await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();

		await page.fill('input[name="code"]', generateTotpCode());
		await page.click('button[type="submit"]');

		await page.waitForURL('/projects');
		await expect(page).toHaveURL('/projects');
	});

	test('código TOTP incorrecto muestra error', async ({ page }) => {
		await page.goto('/login', { waitUntil: 'networkidle' });

		await page.fill('input[name="email"]', TEST_USER.email);
		await page.fill('input[name="password"]', TEST_USER.password);
		await page.click('button[type="submit"]');

		await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();

		// Código intencionadamente incorrecto
		await page.fill('input[name="code"]', '000000');
		await page.click('button[type="submit"]');

		// Sigue en el paso TOTP con un mensaje de error
		await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
		await expect(page.getByText('Invalid code')).toBeVisible();
	});

	test('credenciales incorrectas muestran error', async ({ page }) => {
		await page.goto('/login', { waitUntil: 'networkidle' });

		await page.fill('input[name="email"]', TEST_USER.email);
		await page.fill('input[name="password"]', 'wrongpassword');
		await page.click('button[type="submit"]');

		await expect(page.getByText('Invalid email or password')).toBeVisible();
		// No pasa al paso TOTP
		await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
	});
});
