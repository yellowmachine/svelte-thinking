import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// Todos los tests sobre la app compilada, como en el CI. Los de tests/built solo valen así: en
// `vite dev`, SvelteKit nunca detecta versiones nuevas y Vite recarga la página al volver la red.
export default defineConfig({
	...base,
	forbidOnly: !!process.env.CI,
	reporter: process.env.CI ? [['github'], ['list']] : 'list',
	use: { ...base.use, trace: 'retain-on-failure' },
	webServer: {
		command: 'bun --env-file=.env.test build/index.js',
		env: { PORT: '5175' },
		port: 5175,
		reuseExistingServer: false,
		timeout: 30_000
	},
	projects: [
		{ name: 'setup', testMatch: 'tests/e2e/setup.e2e.ts' },
		{
			name: 'built',
			dependencies: ['setup'],
			testMatch: 'tests/{e2e,built}/**/*.e2e.ts',
			testIgnore: 'tests/e2e/setup.e2e.ts'
		}
	]
});
