import { z } from 'zod';
import { eq, desc, asc, and, sql } from 'drizzle-orm';
import { TRPCError } from '@trpc/server';
import { router, protectedProcedure } from '../init';
import { document, documentVersion } from '$lib/server/db/schemas/documents.schema';
import { documentLink } from '$lib/server/db/schemas/documentLinks.schema';
import { projectContextLink } from '$lib/server/db/schemas/contextLinks.schema';
import { project, projectCollaborator } from '$lib/server/db/schemas/projects.schema';
import { notificationRecipients, setDocumentWriter } from '$lib/server/definerFunctions';
import { extractWikilinks } from '$lib/utils/wikilinks';
import { sha256Hex } from '$lib/utils/contentHash';
import { indexDocument, embedQuery } from '$lib/server/embeddings';
import { generateAndSaveDocumentSummary } from '$lib/server/documentSummary';
import { resolveTaskKey } from '$lib/server/trpc/routers/ai';
import { logUsage } from '$lib/server/aiUsage';
import { sendCommitNotification } from '$lib/server/email';
import { env } from '$env/dynamic/private';
import { DOCUMENT_TYPES } from '$lib/domain/document';
import { projectRoleOf } from '$lib/server/projectAccess';
import {
	canCreateDocument,
	canDelegateWriting,
	roleAllowsWrite,
	type CollaboratorRole
} from '$lib/domain/permissions';
import type { Db } from '$lib/server/db';
import { userNameSql } from '$lib/server/db/userName';

type WithRLS = <T>(fn: (db: Db) => Promise<T>) => Promise<T>;

async function notifyCollaboratorsOnCommit(
	withRLS: WithRLS,
	documentId: string,
	projectId: string,
	committerName: string,
	commitMessage: string
) {
	try {
		// As the committer: RLS lets them read the document, and
		// notification_recipients checks they are a member of the project and
		// leaves them out of the list.
		const found = await withRLS(async (db) => {
			const [meta] = await db
				.select({ documentTitle: document.title, projectTitle: project.title })
				.from(document)
				.innerJoin(project, eq(document.projectId, project.id))
				.where(eq(document.id, documentId))
				.limit(1);
			if (!meta) return null;
			return { meta, recipients: await notificationRecipients(db, projectId, false) };
		});
		if (!found) return;
		const { meta } = found;
		const recipients = found.recipients.filter((r) => r.commitEmails);
		if (recipients.length === 0) return;

		const origin = env.ORIGIN ?? 'http://localhost:5174';
		const documentUrl = `${origin}/projects/${projectId}/documents/${documentId}`;

		await Promise.all(
			recipients.map((r) =>
				sendCommitNotification({
					to: r.email,
					committerName,
					documentTitle: meta.documentTitle,
					projectTitle: meta.projectTitle,
					commitMessage,
					documentUrl,
					unsubscribeUrl: `${origin}/notifications/unsubscribe/${r.unsubscribeToken}`
				})
			)
		);
	} catch (e) {
		console.error('[notifications] Error sending commit notification:', e);
	}
}

const documentTypeValues = DOCUMENT_TYPES;

const BOOK_TEMPLATE = `---
layout: academic
subtitle:
edition:
---

> [!epigraph]
> "The beginning is the most important part of the work."
> — Plato
> The Republic

## About this book

Write a brief introduction to your book here.

---

*Reference chapters below using \`[[\` to insert chapter links.*
`;

const READING_NOTE_TEMPLATE = `---
title:
author:
year:
---

`;

const DIAGRAM_TEMPLATE = `graph TD
    A[Start] --> B[End]
`;

function initialContent(type: (typeof documentTypeValues)[number]): string {
	if (type === 'book') return BOOK_TEMPLATE;
	if (type === 'reading_note') return READING_NOTE_TEMPLATE;
	if (type === 'diagram') return DIAGRAM_TEMPLATE;
	return '';
}

export const documentsRouter = router({
	list: protectedProcedure.input(z.string()).query(async ({ ctx, input: projectId }) => {
		return ctx.withRLS((db) => db.select().from(document).where(eq(document.projectId, projectId)));
	}),

	byId: protectedProcedure.input(z.string()).query(async ({ ctx, input }) => {
		const rows = await ctx.withRLS((db) =>
			db.select().from(document).where(eq(document.id, input)).limit(1)
		);
		if (!rows[0]) throw new TRPCError({ code: 'NOT_FOUND' });
		return rows[0];
	}),

	// Documento con contenido listo para el editor:
	// si hay draft lo devuelve, si no devuelve el último commit
	withContent: protectedProcedure.input(z.string()).query(async ({ ctx, input }) => {
		const rows = await ctx.withRLS(async (db) => {
			const docs = await db.select().from(document).where(eq(document.id, input)).limit(1);
			if (!docs[0]) return [];

			// Draft tiene prioridad sobre la versión commiteada
			if (docs[0].draftContent !== null) {
				return [{ ...docs[0], content: docs[0].draftContent, hasDraft: true }];
			}

			if (!docs[0].currentVersionId) {
				return [{ ...docs[0], content: '', hasDraft: false }];
			}

			const versions = await db
				.select()
				.from(documentVersion)
				.where(eq(documentVersion.id, docs[0].currentVersionId))
				.limit(1);

			return [{ ...docs[0], content: versions[0]?.content ?? '', hasDraft: false }];
		});

		if (!rows[0]) throw new TRPCError({ code: 'NOT_FOUND' });
		return rows[0];
	}),

	// Consulta ligera para polling de versión y draft. Solo devuelve metadatos sin contenido.
	// Usado para detectar nuevas versiones (commit) o borradores externos (draft desde otro dispositivo).
	versionStatus: protectedProcedure.input(z.string()).query(async ({ ctx, input: documentId }) => {
		const rows = await ctx.withRLS((db) =>
			db
				.select({
					currentVersionId: document.currentVersionId,
					versionNumber: documentVersion.versionNumber,
					committedAt: documentVersion.createdAt,
					committerName: userNameSql<string | null>(documentVersion.createdBy),
					// updatedAt cambia en cada saveDraft o commit — sirve para detectar drafts externos
					draftUpdatedAt: document.updatedAt
				})
				.from(document)
				.leftJoin(documentVersion, eq(documentVersion.id, document.currentVersionId))
				.where(eq(document.id, documentId))
				.limit(1)
		);
		if (!rows[0]) throw new TRPCError({ code: 'NOT_FOUND' });
		const row = rows[0];
		return {
			currentVersionId: row.currentVersionId ?? null,
			versionNumber: row.versionNumber ?? null,
			committedAt: row.committedAt ?? null,
			committerName: row.committerName ?? null,
			draftUpdatedAt: row.draftUpdatedAt
		};
	}),

	create: protectedProcedure
		.input(
			z.object({
				projectId: z.string(),
				title: z.string().min(1).max(255),
				type: z.enum(documentTypeValues).default('paper'),
				isPrivate: z.boolean().optional().default(false)
			})
		)
		.mutation(async ({ ctx, input }) => {
			const docId = crypto.randomUUID();

			return ctx.withRLS(async (db) => {
				const role = await projectRoleOf(db, input.projectId, ctx.user.id);
				if (!canCreateDocument(role, input.isPrivate)) {
					throw new TRPCError({
						code: 'FORBIDDEN',
						message: role
							? 'Your role in this project only lets you add private notes.'
							: 'Project not found.'
					});
				}
				try {
					const [created] = await db
						.insert(document)
						.values({
							id: docId,
							projectId: input.projectId,
							title: input.title,
							type: input.type,
							isPrivate: input.isPrivate,
							ownerUserId: ctx.user.id
						})
						.returning();

					// Versión inicial (v1) — con plantilla si el tipo la tiene
					const versionId = crypto.randomUUID();
					await db.insert(documentVersion).values({
						id: versionId,
						documentId: docId,
						content: initialContent(input.type),
						versionNumber: 1,
						changeDescription: 'Initial version',
						createdBy: ctx.user.id
					});

					const [updated] = await db
						.update(document)
						.set({ currentVersionId: versionId })
						.where(eq(document.id, created.id))
						.returning();

					return updated;
				} catch (e: unknown) {
					if (e instanceof Error && e.message.includes('document_project_title_idx')) {
						throw new TRPCError({
							code: 'CONFLICT',
							message: `A document titled "${input.title}" already exists in this project.`
						});
					}
					throw e;
				}
			});
		}),

	update: protectedProcedure
		.input(
			z.object({
				id: z.string(),
				title: z.string().min(1).max(255).optional(),
				isPublic: z.boolean().optional(),
				isReadonly: z.boolean().optional(),
				spellLanguage: z.string().nullable().optional()
			})
		)
		.mutation(async ({ ctx, input }) => {
			const { id, ...data } = input;
			return ctx.withRLS(async (db) => {
				// Unlock: convert stored HTML → markdown so the editor has something to work with
				let extra: { draftContent?: string; renderedHtml?: null } = {};
				if (data.isReadonly === false) {
					const [current] = await db
						.select({ renderedHtml: document.renderedHtml })
						.from(document)
						.where(eq(document.id, id))
						.limit(1);
					if (current?.renderedHtml) {
						const { default: TurndownService } = await import('turndown');
						const td = new TurndownService({
							headingStyle: 'atx',
							codeBlockStyle: 'fenced',
							bulletListMarker: '-'
						});
						extra = { draftContent: td.turndown(current.renderedHtml), renderedHtml: null };
					}
				}
				try {
					const rows = await db
						.update(document)
						.set({ ...data, ...extra, updatedAt: new Date() })
						.where(eq(document.id, id))
						.returning();
					if (!rows[0]) throw new TRPCError({ code: 'NOT_FOUND' });
					return rows[0];
				} catch (e: unknown) {
					if (e instanceof Error && e.message.includes('document_project_title_idx')) {
						throw new TRPCError({
							code: 'CONFLICT',
							message: `A document with that title already exists in this project.`
						});
					}
					throw e;
				}
			});
		}),

	delete: protectedProcedure.input(z.string()).mutation(async ({ ctx, input }) => {
		const rows = await ctx.withRLS((db) =>
			db.delete(document).where(eq(document.id, input)).returning({ id: document.id })
		);
		if (!rows[0]) throw new TRPCError({ code: 'NOT_FOUND' });
		return rows[0];
	}),

	// Auto-save: persiste el borrador sin crear versión.
	// Llamado cada ~30s mientras el usuario escribe.
	// baseDraftHash: SHA-256 of the draft the client last knew was on the server
	// ('' when it knew of none). If the server's draft has changed since — another
	// tab or device saved — the save is refused with CONFLICT instead of
	// overwriting it. Without the hash (old clients, mobile notes) it saves as before.
	saveDraft: protectedProcedure
		.input(
			z.object({
				documentId: z.string(),
				content: z.string(),
				baseDraftHash: z
					.string()
					.regex(/^[0-9a-f]{64}$/)
					.optional(),
				// Only for text uploaded later than it was written: the version it was based on.
				baseVersionId: z.string().nullable().optional()
			})
		)
		.mutation(async ({ ctx, input }) => {
			return ctx.withRLS(async (db) => {
				const [current] = await db
					.select({
						draftContent: document.draftContent,
						currentVersionId: document.currentVersionId,
						updatedAt: document.updatedAt
					})
					.from(document)
					.where(eq(document.id, input.documentId))
					.for('update')
					.limit(1);
				if (!current) throw new TRPCError({ code: 'NOT_FOUND' });

				const serverDraft = current.draftContent ?? '';
				if (
					input.baseDraftHash !== undefined &&
					serverDraft !== '' &&
					serverDraft !== input.content &&
					(await sha256Hex(serverDraft)) !== input.baseDraftHash
				) {
					throw new TRPCError({
						code: 'CONFLICT',
						message: 'This draft was changed in another tab or device since you opened it.'
					});
				}

				// No draft to compare with, but a version was saved since: the text may be older.
				if (
					input.baseVersionId !== undefined &&
					serverDraft === '' &&
					current.currentVersionId !== null &&
					current.currentVersionId !== input.baseVersionId
				) {
					const [version] = await db
						.select({ content: documentVersion.content })
						.from(documentVersion)
						.where(eq(documentVersion.id, current.currentVersionId))
						.limit(1);
					// Already in that version: nothing to save.
					if (version?.content === input.content)
						return { id: input.documentId, updatedAt: current.updatedAt };
					if (!version || (await sha256Hex(version.content)) !== input.baseDraftHash) {
						throw new TRPCError({
							code: 'CONFLICT',
							message: 'A new version of this document was saved after this text was written.'
						});
					}
				}

				const rows = await db
					.update(document)
					.set({ draftContent: input.content, updatedAt: new Date() })
					.where(eq(document.id, input.documentId))
					.returning({ id: document.id, updatedAt: document.updatedAt });
				// Readable but not writable: someone else holds the writer slot now.
				if (!rows[0])
					throw new TRPCError({
						code: 'FORBIDDEN',
						message: 'You no longer have write access to this document.'
					});
				return rows[0];
			});
		}),

	// Commit: crea una versión numerada a partir del draft actual.
	// Requiere mensaje. Limpia el draft tras commitear.
	commit: protectedProcedure
		.input(
			z.object({
				documentId: z.string(),
				message: z.string().min(1).max(500)
			})
		)
		.mutation(async ({ ctx, input }) => {
			const result = await ctx.withRLS(async (db) => {
				const docs = await db
					.select()
					.from(document)
					.where(eq(document.id, input.documentId))
					.limit(1);

				if (!docs[0]) throw new TRPCError({ code: 'NOT_FOUND' });

				// El contenido a commitear es el draft; si no hay draft, no hay nada nuevo
				const contentToCommit = docs[0].draftContent;
				if (contentToCommit === null) {
					throw new TRPCError({
						code: 'BAD_REQUEST',
						message: 'No changes since the last saved version'
					});
				}

				const latest = await db
					.select({ versionNumber: documentVersion.versionNumber })
					.from(documentVersion)
					.where(eq(documentVersion.documentId, input.documentId))
					.orderBy(desc(documentVersion.versionNumber))
					.limit(1);

				const nextVersion = (latest[0]?.versionNumber ?? 0) + 1;
				const versionId = crypto.randomUUID();

				await db.insert(documentVersion).values({
					id: versionId,
					documentId: input.documentId,
					content: contentToCommit,
					versionNumber: nextVersion,
					changeDescription: input.message,
					createdBy: ctx.user.id
				});

				const [updated] = await db
					.update(document)
					.set({ currentVersionId: versionId, draftContent: null, updatedAt: new Date() })
					.where(eq(document.id, input.documentId))
					.returning();

				// ── Update wikilink index ──────────────────────────────────────
				// Handles [[title]] (same project), [[title:hash]] (external),
				// and [[doc:uuid|Title]] (book→chapter, UUID-stable).
				const { uuids: linkedUuids, titles } = extractWikilinks(contentToCommit);

				await db.delete(documentLink).where(eq(documentLink.sourceDocumentId, input.documentId));

				if ((titles.length > 0 || linkedUuids.length > 0) && updated.projectId) {
					const [sameProjectDocs, externalDocs] = await Promise.all([
						// Same-project: resolve by title
						db
							.select({ id: document.id, title: document.title })
							.from(document)
							.where(eq(document.projectId, updated.projectId)),

						// External context links: resolve by [[title:hash]] (first 8 chars of ID)
						db
							.select({ id: document.id, title: document.title })
							.from(projectContextLink)
							.innerJoin(document, eq(document.id, projectContextLink.linkedDocumentId))
							.where(eq(projectContextLink.projectId, updated.projectId))
					]);

					const titleToId = new Map(sameProjectDocs.map((d) => [d.title, d.id]));
					// External: keyed as "title:hash"
					for (const d of externalDocs) {
						titleToId.set(`${d.title}:${d.id.slice(0, 8)}`, d.id);
					}

					const titleLinks = titles
						.map((t) => titleToId.get(t))
						.filter((id): id is string => !!id && id !== input.documentId);

					// UUID links are already resolved — just exclude self-links
					const uuidLinks = linkedUuids.filter((id) => id !== input.documentId);

					const newLinks = [...titleLinks, ...uuidLinks];

					if (newLinks.length > 0) {
						await db.insert(documentLink).values(
							[...new Set(newLinks)].map((targetId) => ({
								id: crypto.randomUUID(),
								sourceDocumentId: input.documentId,
								targetDocumentId: targetId
							}))
						);
					}
				}

				return {
					document: updated,
					versionNumber: nextVersion,
					_projectId: updated.projectId,
					_content: contentToCommit,
					_versionId: versionId,
					_title: updated.title,
					_type: updated.type
				};
			});

			// Fire-and-forget outside the transaction so tx is already committed
			ctx
				.withRLS((db) => indexDocument(db, input.documentId, result._projectId, result._content))
				.catch((err) => console.error('[embeddings] indexDocument failed:', err));

			// Fire-and-forget: generate AI summary for the project chat agent
			void (async () => {
				try {
					const { apiKey, model, resolvedOrgId } = await resolveTaskKey(
						ctx.withRLS as never,
						ctx.user.id,
						'summary',
						result._projectId
					);
					const usage = (await ctx.withRLS((db) =>
						generateAndSaveDocumentSummary(
							db as Db,
							result._versionId,
							result._content,
							result._title,
							result._type,
							apiKey,
							model
						)
					)) as Awaited<ReturnType<typeof generateAndSaveDocumentSummary>>;
					if (usage)
						await logUsage(ctx.withRLS, {
							orgId: resolvedOrgId,
							projectId: result._projectId,
							userId: ctx.user.id,
							model,
							task: 'summary',
							usage
						});
				} catch (err) {
					console.error('[summary] generateDocumentSummary failed:', err);
				}
			})();

			notifyCollaboratorsOnCommit(
				ctx.withRLS,
				input.documentId,
				result._projectId,
				ctx.user.name ?? ctx.user.email,
				input.message
			);

			return { document: result.document, versionNumber: result.versionNumber };
		}),

	// Historial de versiones (commits), sin contenido
	versions: protectedProcedure.input(z.string()).query(async ({ ctx, input: documentId }) => {
		return ctx.withRLS((db) =>
			db
				.select({
					id: documentVersion.id,
					versionNumber: documentVersion.versionNumber,
					changeDescription: documentVersion.changeDescription,
					createdBy: documentVersion.createdBy,
					createdAt: documentVersion.createdAt
				})
				.from(documentVersion)
				.where(eq(documentVersion.documentId, documentId))
				.orderBy(desc(documentVersion.versionNumber))
		);
	}),

	// Contenido completo de una versión específica (para diff o restaurar)
	versionContent: protectedProcedure.input(z.string()).query(async ({ ctx, input: versionId }) => {
		const rows = await ctx.withRLS((db) =>
			db.select().from(documentVersion).where(eq(documentVersion.id, versionId)).limit(1)
		);
		if (!rows[0]) throw new TRPCError({ code: 'NOT_FOUND' });
		return rows[0];
	}),

	// Diff de una versión respecto a su predecesora inmediata.
	// Devuelve { current, previous } donde previous es null si es la primera versión.
	versionDiff: protectedProcedure
		.input(z.object({ documentId: z.string(), versionId: z.string() }))
		.query(async ({ ctx, input }) => {
			const rows = (await ctx.withRLS((db) =>
				db
					.select({
						id: documentVersion.id,
						versionNumber: documentVersion.versionNumber,
						content: documentVersion.content
					})
					.from(documentVersion)
					.where(eq(documentVersion.documentId, input.documentId))
					.orderBy(asc(documentVersion.versionNumber))
			)) as { id: string; versionNumber: number; content: string }[];

			const idx = rows.findIndex((v) => v.id === input.versionId);
			if (idx === -1) throw new TRPCError({ code: 'NOT_FOUND' });

			return {
				current: rows[idx],
				previous: idx > 0 ? rows[idx - 1] : null
			};
		}),

	// Crea un documento nuevo copiando el contenido de un template.
	// El tipo del nuevo documento es el mismo que el template original.
	createFromTemplate: protectedProcedure
		.input(
			z.object({
				templateDocId: z.string(),
				projectId: z.string(),
				title: z.string().min(1).max(255)
			})
		)
		.mutation(async ({ ctx, input }) => {
			return ctx.withRLS(async (db) => {
				const [tmpl] = await db
					.select()
					.from(document)
					.where(eq(document.id, input.templateDocId))
					.limit(1);

				if (!tmpl) throw new TRPCError({ code: 'NOT_FOUND', message: 'Template not found' });
				if (!tmpl.isTemplate)
					throw new TRPCError({ code: 'BAD_REQUEST', message: 'Document is not a template' });

				// Resolver contenido: draft > versión actual > ''
				let content = tmpl.draftContent ?? '';
				if (!content && tmpl.currentVersionId) {
					const [ver] = await db
						.select({ content: documentVersion.content })
						.from(documentVersion)
						.where(eq(documentVersion.id, tmpl.currentVersionId))
						.limit(1);
					content = ver?.content ?? '';
				}

				const docId = crypto.randomUUID();
				try {
					const [created] = await db
						.insert(document)
						.values({ id: docId, projectId: input.projectId, title: input.title, type: tmpl.type })
						.returning();

					const versionId = crypto.randomUUID();
					await db.insert(documentVersion).values({
						id: versionId,
						documentId: docId,
						content,
						versionNumber: 1,
						changeDescription: `Created from template "${tmpl.title}"`,
						createdBy: ctx.user.id
					});

					const [updated] = await db
						.update(document)
						.set({ currentVersionId: versionId })
						.where(eq(document.id, created.id))
						.returning();

					return updated;
				} catch (e: unknown) {
					if (e instanceof Error && e.message.includes('document_project_title_idx')) {
						throw new TRPCError({
							code: 'CONFLICT',
							message: `A document titled "${input.title}" already exists in this project.`
						});
					}
					throw e;
				}
			});
		}),

	// Crea una copia del documento actual como template (isTemplate = true).
	saveAsTemplate: protectedProcedure
		.input(
			z.object({
				documentId: z.string(),
				templateTitle: z.string().min(1).max(255)
			})
		)
		.mutation(async ({ ctx, input }) => {
			return ctx.withRLS(async (db) => {
				const [src] = await db
					.select()
					.from(document)
					.where(eq(document.id, input.documentId))
					.limit(1);

				if (!src) throw new TRPCError({ code: 'NOT_FOUND' });

				let content = src.draftContent ?? '';
				if (!content && src.currentVersionId) {
					const [ver] = await db
						.select({ content: documentVersion.content })
						.from(documentVersion)
						.where(eq(documentVersion.id, src.currentVersionId))
						.limit(1);
					content = ver?.content ?? '';
				}

				const docId = crypto.randomUUID();
				try {
					const [created] = await db
						.insert(document)
						.values({
							id: docId,
							projectId: src.projectId,
							title: input.templateTitle,
							type: src.type,
							isTemplate: true
						})
						.returning();

					const versionId = crypto.randomUUID();
					await db.insert(documentVersion).values({
						id: versionId,
						documentId: docId,
						content,
						versionNumber: 1,
						changeDescription: `Template saved from "${src.title}"`,
						createdBy: ctx.user.id
					});

					const [updated] = await db
						.update(document)
						.set({ currentVersionId: versionId })
						.where(eq(document.id, created.id))
						.returning();

					return updated;
				} catch (e: unknown) {
					if (e instanceof Error && e.message.includes('document_project_title_idx')) {
						throw new TRPCError({
							code: 'CONFLICT',
							message: `A template titled "${input.templateTitle}" already exists in this project.`
						});
					}
					throw e;
				}
			});
		}),

	// Transfiere o revoca el rol de escritor en el documento.
	// El propietario del proyecto puede delegar, reclamar, o transferir.
	// El writer actual puede liberar su slot (set to null) incluso si su rol fue degradado.
	// writerUserId = null → owner recupera el acceso; SET → delega a un colaborador.
	setWriter: protectedProcedure
		.input(
			z.object({
				documentId: z.string(),
				writerUserId: z.string().nullable()
			})
		)
		.mutation(async ({ ctx, input }) => {
			return ctx.withRLS(async (db) => {
				const [doc] = await db
					.select({ projectId: document.projectId, writerUserId: document.writerUserId })
					.from(document)
					.where(eq(document.id, input.documentId))
					.limit(1);

				if (!doc) throw new TRPCError({ code: 'NOT_FOUND' });

				const [proj] = await db
					.select({ ownerId: project.ownerId })
					.from(project)
					.where(eq(project.id, doc.projectId))
					.limit(1);

				if (!proj) throw new TRPCError({ code: 'NOT_FOUND' });

				if (
					!canDelegateWriting({
						userId: ctx.user.id,
						ownerId: proj.ownerId,
						writerUserId: doc.writerUserId
					})
				) {
					throw new TRPCError({
						code: 'FORBIDDEN',
						message: 'Only the owner or the current writer can change who has write access'
					});
				}

				// A downgraded writer can only release (set to null), not transfer to another user.
				const isProjectOwner = ctx.user.id === proj.ownerId;
				if (!isProjectOwner && input.writerUserId !== null) {
					throw new TRPCError({
						code: 'FORBIDDEN',
						message: 'Only the owner can hand write access to another user'
					});
				}

				if (input.writerUserId !== null) {
					const [collab] = await db
						.select({ userId: projectCollaborator.userId, role: projectCollaborator.role })
						.from(projectCollaborator)
						.where(
							and(
								eq(projectCollaborator.projectId, doc.projectId),
								eq(projectCollaborator.userId, input.writerUserId)
							)
						)
						.limit(1);

					if (!collab) {
						throw new TRPCError({
							code: 'BAD_REQUEST',
							message: 'This user is not a collaborator on this project'
						});
					}

					if (!roleAllowsWrite(collab.role as CollaboratorRole)) {
						throw new TRPCError({
							code: 'BAD_REQUEST',
							message: "This collaborator's role doesn't allow writing"
						});
					}
				}

				// RLS can't let the writer column change (see 0017_set_document_writer),
				// so the change goes through a SECURITY DEFINER function with these rules.
				await setDocumentWriter(db, input.documentId, input.writerUserId);

				const [updated] = await db.select().from(document).where(eq(document.id, input.documentId));
				return updated;
			});
		}),

	setSourceReference: protectedProcedure
		.input(z.object({ documentId: z.string(), referenceId: z.string().nullable() }))
		.mutation(async ({ ctx, input }) => {
			const [updated] = await ctx.withRLS((db) =>
				db
					.update(document)
					.set({ sourceReferenceId: input.referenceId })
					.where(eq(document.id, input.documentId))
					.returning({ id: document.id, sourceReferenceId: document.sourceReferenceId })
			);
			if (!updated) throw new TRPCError({ code: 'NOT_FOUND' });
			return updated;
		}),

	// Restaura una versión anterior: la copia como nuevo draft (sin commitear)
	// El usuario puede revisar antes de hacer commit
	restoreVersion: protectedProcedure
		.input(z.object({ documentId: z.string(), versionId: z.string() }))
		.mutation(async ({ ctx, input }) => {
			return ctx.withRLS(async (db) => {
				// The version must belong to this document, not just be readable.
				const source = await db
					.select()
					.from(documentVersion)
					.where(
						and(
							eq(documentVersion.id, input.versionId),
							eq(documentVersion.documentId, input.documentId)
						)
					)
					.limit(1);

				if (!source[0]) throw new TRPCError({ code: 'NOT_FOUND' });

				// Restaurar = poner el contenido como draft, el usuario confirma con commit
				const [updated] = await db
					.update(document)
					.set({ draftContent: source[0].content, updatedAt: new Date() })
					.where(eq(document.id, input.documentId))
					.returning();

				return { document: updated, restoredFromVersion: source[0].versionNumber };
			});
		}),

	searchInDocument: protectedProcedure
		.input(z.object({ documentId: z.string(), query: z.string().min(1).max(500) }))
		.query(async ({ ctx, input }) => {
			if (!env.OPENAI_API_KEY) return [];
			const queryVec = await embedQuery(input.query);
			const vecLiteral = `[${queryVec.join(',')}]`;
			const rows = (await ctx.withRLS((db) =>
				db.execute(sql`
					SELECT dc.text, dc.chunk_index,
					       1 - (dc.embedding <=> ${vecLiteral}::vector) AS similarity
					FROM scholio.document_chunk dc
					WHERE dc.document_id = ${input.documentId}
					ORDER BY dc.embedding <=> ${vecLiteral}::vector
					LIMIT 8
				`)
			)) as unknown as { text: string; chunk_index: number; similarity: number }[];
			return rows;
		})
});
