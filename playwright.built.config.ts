import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// Sobre la app compilada: en `vite dev` SvelteKit nunca detecta versiones nuevas.
export default defineConfig({
	...base,
	webServer: {
		command: 'bun --env-file=.env.test build/index.js',
		env: { PORT: '5175' },
		port: 5175,
		reuseExistingServer: false,
		timeout: 30_000
	},
	projects: [
		{ name: 'setup', testMatch: 'tests/e2e/setup.e2e.ts' },
		{ name: 'built', dependencies: ['setup'], testMatch: 'tests/built/**/*.e2e.ts' }
	]
});
