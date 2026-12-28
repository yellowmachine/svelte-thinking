import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { loginAsTestUser } from './helpers/login';
import { TEST_USER } from './helpers/create-test-user';
import { COLLABORATOR_USER } from './helpers/create-collaborator';
import {
	trpcMutate,
	trpcQuery,
	loginViaApi,
	loginViaApiNo2FA
} from './helpers/create-test-document';
import { readFileSync } from 'fs';
import { join } from 'path';

const SECRET_FILE = join(import.meta.dirname, '.totp-secret');

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Espera a que la página responda: un clic antes de hidratar se pierde. */
const open = (page: Page, url: string) => page.goto(url, { waitUntil: 'networkidle' });

/** Quien no tiene acceso recibe un 404, sin nada del contenido (ni en los datos de la página). */
async function expectNotFound(page: Page, url: string, secret: string) {
	const res = await open(page, url);
	expect(res?.status()).toBe(404);
	expect(await res!.text()).not.toContain(secret);
	await expect(page.getByText('This page does not exist or has been moved.')).toBeVisible();
}

async function loginAsCollaborator(page: Page) {
	// Use page.request so Set-Cookie headers are applied directly to the browser context
	const res = await page.request.post('/api/auth/sign-in/email', {
		data: { email: COLLABORATOR_USER.email, password: COLLABORATOR_USER.password }
	});
	if (!res.ok()) throw new Error(`Collab login failed: ${res.status()}`);
	await open(page, '/projects');
	await page.waitForURL('/projects');
}

// ── Shared API helpers ────────────────────────────────────────────────────────

async function setupCollabProject(
	ownerCookie: string,
	collabCookie: string,
	title: string,
	{ withComment = false } = {}
) {
	const project = await trpcMutate<{ id: string }>('projects.create', { title }, ownerCookie);

	const doc = await trpcMutate<{ id: string }>(
		'documents.create',
		{ projectId: project.id, title: 'Documento colaborativo', type: 'paper' },
		ownerCookie
	);

	// Invitar + aceptar via API para no depender del UI del Flujo 1
	const invitation = await trpcMutate<{ token: string }>(
		'invitations.create',
		{ projectId: project.id, invitedEmail: COLLABORATOR_USER.email, role: 'reviewer' },
		ownerCookie
	);
	await trpcMutate('invitations.accept', invitation.token, collabCookie);

	if (withComment) {
		await trpcMutate(
			'comments.createInline',
			{ documentId: doc.id, content: 'Este párrafo necesita más referencias.', paragraphNumber: 1 },
			collabCookie
		);
	}

	return { projectId: project.id, docId: doc.id };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

test.describe('Flujo 1 — Registro e invitación colaborativa', () => {
	test.describe.configure({ mode: 'serial' });
	let ownerCookie: string;
	let projectId: string;
	let ownerContext: BrowserContext;
	let collabContext: BrowserContext;

	test.beforeAll(async ({ browser }) => {
		// Login del owner via API para operaciones tRPC
		const totpSecret = readFileSync(SECRET_FILE, 'utf-8').trim();
		ownerCookie = await loginViaApi(TEST_USER.email, TEST_USER.password, totpSecret);

		// Crear proyecto específico para este test
		const project = await trpcMutate<{ id: string }>(
			'projects.create',
			{ title: '_test-invitacion' },
			ownerCookie
		);
		projectId = project.id;

		// Contextos de browser separados para owner y collaborator
		ownerContext = await browser.newContext();
		collabContext = await browser.newContext();
	});

	test.afterAll(async () => {
		// Eliminar el proyecto de test via tRPC
		await trpcMutate('projects.delete', projectId, ownerCookie).catch(() => {});
		await ownerContext.close();
		await collabContext.close();
	});

	test('owner invita a colaborador desde la página del proyecto', async () => {
		const page = await ownerContext.newPage();
		await loginAsTestUser(page);

		await open(page, `/projects/${projectId}`);

		// Abrir panel de colaboradores (si está en un accordion/tab)
		// Rellenar formulario de invitación
		await page.fill('input[type="email"]', COLLABORATOR_USER.email);
		await page.selectOption('select', 'reviewer');
		await page.getByRole('button', { name: 'Invite' }).click();

		await expect(page.getByText('Invitation sent successfully.')).toBeVisible();
		await page.close();
	});

	test('colaborador ve la invitación en /network', async () => {
		const page = await collabContext.newPage();
		await loginAsCollaborator(page);

		await open(page, '/network');

		await expect(page.getByText('_test-invitacion')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Accept' })).toBeVisible();
		await page.close();
	});

	test('colaborador acepta la invitación', async () => {
		const page = await collabContext.newPage();
		// Reusar sesión del contexto (ya logueado en el test anterior)
		await open(page, '/network');

		await page.getByRole('button', { name: 'Accept' }).click();

		// Tras aceptar, la invitación desaparece
		await expect(page.getByText('No pending invitations.')).toBeVisible({
			timeout: 10000
		});
		await page.close();
	});

	test('colaborador ve el proyecto en su lista', async () => {
		const page = await collabContext.newPage();
		await open(page, '/projects');

		await expect(page.getByText('_test-invitacion')).toBeVisible();
		await page.close();
	});

	test('colaborador NO ve botones exclusivos del owner', async () => {
		const page = await collabContext.newPage();
		await open(page, `/projects/${projectId}`);

		// Botones que solo el owner debe ver
		await expect(page.getByRole('button', { name: 'Delete project…' })).not.toBeVisible();
		await expect(page.getByRole('button', { name: /Generate draft/i })).not.toBeVisible();

		// Pero sí debe ver el contenido del proyecto
		await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
		await page.close();
	});

	test('badge de invitaciones desaparece del navbar tras aceptar', async () => {
		// Verificar que el navbar no muestra badge (ya aceptó)
		const page = await collabContext.newPage();
		await open(page, '/projects');

		const badge = page.locator('a[href="/network"] span.rounded-full');
		await expect(badge).not.toBeVisible();
		await page.close();
	});
});

test.describe('Flujo 2 — Colaboración en documentos', () => {
	test.describe.configure({ mode: 'serial' });
	let ownerCookie: string;
	let collabCookie: string;
	let projectId: string;
	let docId: string;
	let ownerContext: BrowserContext;
	let collabContext: BrowserContext;

	test.beforeAll(async ({ browser }) => {
		const totpSecret = readFileSync(SECRET_FILE, 'utf-8').trim();
		ownerCookie = await loginViaApi(TEST_USER.email, TEST_USER.password, totpSecret);
		collabCookie = await loginViaApiNo2FA(COLLABORATOR_USER.email, COLLABORATOR_USER.password);

		({ projectId, docId } = await setupCollabProject(ownerCookie, collabCookie, '_test-documento', {
			withComment: true
		}));

		ownerContext = await browser.newContext();
		collabContext = await browser.newContext();
	});

	test.afterAll(async () => {
		await trpcMutate('projects.delete', projectId, ownerCookie).catch(() => {});
		await ownerContext.close();
		await collabContext.close();
	});

	test('colaborador ve su comentario en el documento', async () => {
		// Comment was created via API in beforeAll; verify it shows in the UI
		const page = await collabContext.newPage();
		await loginAsCollaborator(page);

		await open(page, `/projects/${projectId}/documents/${docId}`);
		await page.getByRole('button', { name: /^comments/i }).click();

		await expect(page.getByText('Este párrafo necesita más referencias.')).toBeVisible();
		await page.close();
	});

	test('owner ve el comentario del colaborador', async () => {
		const page = await ownerContext.newPage();
		await loginAsTestUser(page);

		await open(page, `/projects/${projectId}/documents/${docId}`);
		await page.getByRole('button', { name: /^comments/i }).click();

		await expect(page.getByText('Este párrafo necesita más referencias.')).toBeVisible();
		await expect(page.getByText(COLLABORATOR_USER.name)).toBeVisible();
		await page.close();
	});

	/** Pulsa «Resolve» en el comentario y espera a que quede resuelto. */
	async function resolveComment(context: BrowserContext) {
		const page = await context.newPage();
		await open(page, `/projects/${projectId}/documents/${docId}`);
		await page.getByRole('button', { name: /^comments/i }).click();
		await page.getByRole('button', { name: 'Resolve', exact: true }).click();
		await expect(page.getByRole('button', { name: 'Reopen', exact: true })).toBeVisible();
		await page.close();
	}

	test('owner resuelve el comentario del colaborador', () => resolveComment(ownerContext));

	test('el autor lo reabre, y vuelve a resolverlo', async () => {
		const page = await collabContext.newPage();
		await open(page, `/projects/${projectId}/documents/${docId}`);
		await page.getByRole('button', { name: /^comments/i }).click();
		await page.getByRole('button', { name: 'Reopen', exact: true }).click();
		await expect(page.getByRole('button', { name: 'Resolve', exact: true })).toBeVisible();
		await page.close();
		await resolveComment(collabContext);
	});

	test('owner hace commit del documento', async () => {
		const page = await ownerContext.newPage();
		await open(page, `/projects/${projectId}/documents/${docId}`);

		await page.locator('.cm-content').click();
		await page.keyboard.type('Texto de la primera versión');
		await page.getByRole('button', { name: 'Save', exact: true }).click();
		await page.getByRole('button', { name: 'Save version' }).click();
		await page.getByPlaceholder(/E\.g\. Introduction/i).fill('Primera versión revisada');
		await page.getByRole('button', { name: /create version/i }).click();

		await expect(page.getByRole('dialog')).toHaveCount(0);
		await page.getByRole('button', { name: 'Version history' }).click();
		await expect(page.getByText('Primera versión revisada')).toBeVisible();
		await page.close();
	});

	test('colaborador ve la nueva versión en el historial', async () => {
		const page = await collabContext.newPage();
		await open(page, `/projects/${projectId}/documents/${docId}`);

		await page.getByRole('button', { name: 'Version history' }).click();

		await expect(page.getByText('Primera versión revisada')).toBeVisible();
		await page.close();
	});

	test('colaborador puede abrir el diff de la versión', async () => {
		const page = await collabContext.newPage();
		await open(page, `/projects/${projectId}/documents/${docId}`);

		await page.getByRole('button', { name: 'Version history' }).click();

		// Abrir diff en nueva pestaña
		const [diffPage] = await Promise.all([
			page.context().waitForEvent('page'),
			page
				.getByRole('button', { name: /compare/i })
				.first()
				.click()
		]);

		await diffPage.waitForLoadState();
		await expect(diffPage.getByText('Texto de la primera versión').first()).toBeVisible();

		await diffPage.close();
		await page.close();
	});
});

test.describe('Flujo 3a — Owner expulsa colaborador', () => {
	test.describe.configure({ mode: 'serial' });
	let ownerCookie: string;
	let collabCookie: string;
	let projectId: string;
	let ownerContext: BrowserContext;
	let collabContext: BrowserContext;

	test.beforeAll(async ({ browser }) => {
		const totpSecret = readFileSync(SECRET_FILE, 'utf-8').trim();
		ownerCookie = await loginViaApi(TEST_USER.email, TEST_USER.password, totpSecret);
		collabCookie = await loginViaApiNo2FA(COLLABORATOR_USER.email, COLLABORATOR_USER.password);
		({ projectId } = await setupCollabProject(ownerCookie, collabCookie, '_test-expulsion'));

		ownerContext = await browser.newContext();
		collabContext = await browser.newContext();
	});

	test.afterAll(async () => {
		await trpcMutate('projects.delete', projectId, ownerCookie).catch(() => {});
		await ownerContext.close();
		await collabContext.close();
	});

	test('owner expulsa al colaborador desde la página del proyecto', async () => {
		const page = await ownerContext.newPage();
		await loginAsTestUser(page);

		await open(page, `/projects/${projectId}`);

		await page
			.getByRole('button', { name: /remove/i })
			.first()
			.click();

		// Confirmar en SafeDeleteDialog — introducir el código de 3 caracteres
		const dialog = page.getByRole('dialog');
		await expect(dialog).toBeVisible();
		const code = await dialog.locator('span.font-mono').allTextContents();
		await dialog.locator('input[type="text"]').fill(code.join(''));
		await dialog.getByRole('button', { name: /remove/i }).click();

		await expect(page.getByText(COLLABORATOR_USER.name)).toHaveCount(0);
		await page.close();
	});

	test('colaborador expulsado no puede acceder al proyecto', async () => {
		const page = await collabContext.newPage();
		await loginAsCollaborator(page);

		await expectNotFound(page, `/projects/${projectId}`, '_test-expulsion');
		await page.close();
	});

	test('el proyecto desaparece de la lista del colaborador', async () => {
		const page = await collabContext.newPage();
		await open(page, '/projects');

		await expect(page.getByText('_test-expulsion')).not.toBeVisible();
		await page.close();
	});
});

test.describe('Flujo 3b — Colaborador abandona proyecto', () => {
	test.describe.configure({ mode: 'serial' });
	let ownerCookie: string;
	let collabCookie: string;
	let projectId: string;
	let ownerContext: BrowserContext;
	let collabContext: BrowserContext;

	test.beforeAll(async ({ browser }) => {
		const totpSecret = readFileSync(SECRET_FILE, 'utf-8').trim();
		ownerCookie = await loginViaApi(TEST_USER.email, TEST_USER.password, totpSecret);
		collabCookie = await loginViaApiNo2FA(COLLABORATOR_USER.email, COLLABORATOR_USER.password);

		({ projectId } = await setupCollabProject(ownerCookie, collabCookie, '_test-abandono'));

		ownerContext = await browser.newContext();
		collabContext = await browser.newContext();
	});

	test.afterAll(async () => {
		await trpcMutate('projects.delete', projectId, ownerCookie).catch(() => {});
		await ownerContext.close();
		await collabContext.close();
	});

	test('colaborador abandona el proyecto desde la página del proyecto', async () => {
		const page = await collabContext.newPage();
		await loginAsCollaborator(page);

		await open(page, `/projects/${projectId}`);

		await page.getByRole('button', { name: /leave project/i }).click();

		// Confirmar en SafeDeleteDialog
		const dialog = page.getByRole('dialog');
		await expect(dialog).toBeVisible();
		const code = await dialog.locator('span.font-mono').allTextContents();
		await dialog.locator('input[type="text"]').fill(code.join(''));
		await dialog.getByRole('button', { name: /leave/i }).click();

		// Tras abandonar, redirige fuera del proyecto
		await expect(page).not.toHaveURL(`/projects/${projectId}`);
		await page.close();
	});

	test('el proyecto desaparece de la lista del colaborador', async () => {
		const page = await collabContext.newPage();
		await open(page, '/projects');

		await expect(page.getByText('_test-abandono')).not.toBeVisible();
		await page.close();
	});

	test('owner sigue viendo el proyecto tras la salida del colaborador', async () => {
		const page = await ownerContext.newPage();
		await loginAsTestUser(page);

		await open(page, '/projects');
		await expect(page.getByText('_test-abandono')).toBeVisible();

		await open(page, `/projects/${projectId}`);
		await expect(page.getByText(COLLABORATOR_USER.name)).not.toBeVisible();
		await page.close();
	});
});

test.describe('Flujo 4 — Seguridad RLS', () => {
	test.describe.configure({ mode: 'serial' });
	let ownerCookie: string;
	let collabCookie: string;
	let privateProjectId: string;
	let privateDocId: string;
	let collabContext: BrowserContext;

	test.beforeAll(async ({ browser }) => {
		const totpSecret = readFileSync(SECRET_FILE, 'utf-8').trim();
		ownerCookie = await loginViaApi(TEST_USER.email, TEST_USER.password, totpSecret);
		collabCookie = await loginViaApiNo2FA(COLLABORATOR_USER.email, COLLABORATOR_USER.password);

		// Proyecto privado del owner — colaborador NO está invitado
		const project = await trpcMutate<{ id: string }>(
			'projects.create',
			{ title: '_test-private-project' },
			ownerCookie
		);
		privateProjectId = project.id;

		const doc = await trpcMutate<{ id: string }>(
			'documents.create',
			{ projectId: privateProjectId, title: 'Documento privado', type: 'paper' },
			ownerCookie
		);
		privateDocId = doc.id;

		collabContext = await browser.newContext();
	});

	test.afterAll(async () => {
		await trpcMutate('projects.delete', privateProjectId, ownerCookie).catch(() => {});
		await collabContext.close();
	});

	// ── UI ────────────────────────────────────────────────────────────────────

	test('usuario B no ve el proyecto privado de A en su lista', async () => {
		const page = await collabContext.newPage();
		await loginAsCollaborator(page);

		await open(page, '/projects');
		await expect(page.getByText('_test-private-project')).not.toBeVisible();
		await page.close();
	});

	test('usuario B navegando directamente a la URL del proyecto → 404', async () => {
		const page = await collabContext.newPage();
		await expectNotFound(page, `/projects/${privateProjectId}`, '_test-private-project');
		await page.close();
	});

	test('usuario B navegando a la URL del documento → 404', async () => {
		const page = await collabContext.newPage();
		await expectNotFound(
			page,
			`/projects/${privateProjectId}/documents/${privateDocId}`,
			'Documento privado'
		);
		await page.close();
	});

	// ── API / tRPC ────────────────────────────────────────────────────────────

	test('usuario B: projects.byId con proyecto ajeno → NOT_FOUND', async () => {
		await expect(trpcQuery('projects.byId', privateProjectId, collabCookie)).rejects.toThrow(
			'NOT_FOUND'
		);
	});

	test('usuario B: documents.withContent con documento ajeno → NOT_FOUND', async () => {
		await expect(trpcQuery('documents.withContent', privateDocId, collabCookie)).rejects.toThrow(
			'NOT_FOUND'
		);
	});

	test('usuario B: comments.createGeneral en documento ajeno → error', async () => {
		await expect(
			trpcMutate(
				'comments.createGeneral',
				{ documentId: privateDocId, content: 'Intrusión' },
				collabCookie
			)
		).rejects.toThrow();
	});

	test('usuario B: projects.update con proyecto ajeno → error', async () => {
		await expect(
			trpcMutate('projects.update', { id: privateProjectId, title: 'Hackeado' }, collabCookie)
		).rejects.toThrow();
	});

	test('usuario B: projects.delete con proyecto ajeno → error', async () => {
		await expect(trpcMutate('projects.delete', privateProjectId, collabCookie)).rejects.toThrow();
	});
});
