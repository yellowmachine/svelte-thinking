/**
 * Typed wrappers for the SECURITY DEFINER functions of migrations
 * 0011_rls_definer_functions, 0015_hand_over_org_projects,
 * 0016_release_written_documents, 0017_set_document_writer and
 * 0018_set_comment_status: the only operations that cross users past RLS.
 * Each function checks the caller itself, from app.current_user_id, so call
 * them on a `withRLS` transaction (unsubscribeByToken works without one).
 */
import { sql } from 'drizzle-orm';
import type { Db } from '$lib/server/db';
import { rowsOf } from '$lib/server/db/rows';

export type NotificationRecipient = {
	userId: string;
	email: string;
	commentEmails: boolean;
	commitEmails: boolean;
	unsubscribeToken: string;
};

/**
 * Members of the project other than the caller (or only its owner), with
 * their notification preference, created if missing. Empty if the caller is
 * not a member.
 */
export async function notificationRecipients(
	tx: Db,
	projectId: string,
	onlyOwner: boolean
): Promise<NotificationRecipient[]> {
	const rows = await rowsOf<{
		user_id: string;
		email: string;
		comment_emails: boolean;
		commit_emails: boolean;
		unsubscribe_token: string;
	}>(tx, sql`SELECT * FROM scholio.notification_recipients(${projectId}, ${onlyOwner})`);
	return rows.map((r) => ({
		userId: r.user_id,
		email: r.email,
		commentEmails: r.comment_emails,
		commitEmails: r.commit_emails,
		unsubscribeToken: r.unsubscribe_token
	}));
}

export type UnsubscribeResult = 'unsubscribed' | 'already' | 'invalid';

/** Turns off comment and commit emails for the preference behind the token. */
export async function unsubscribeByToken(db: Db, token: string): Promise<UnsubscribeResult> {
	const [row] = await rowsOf<{ result: UnsubscribeResult }>(
		db,
		sql`SELECT scholio.unsubscribe_by_token(${token}) AS result`
	);
	return row.result;
}

export type OrgKeyRow = {
	id: string;
	encryptedApiKey: string;
	encryptedDataKey: string;
	iv: string;
	authTag: string;
	enabled: boolean;
};

/** The organization's enabled AI keys. Empty if the caller is neither owner nor member. */
export async function orgAiKeys(tx: Db, orgId: string): Promise<OrgKeyRow[]> {
	const rows = await rowsOf<{
		id: string;
		encrypted_api_key: string;
		encrypted_data_key: string;
		iv: string;
		auth_tag: string;
		enabled: boolean;
	}>(tx, sql`SELECT * FROM scholio.org_ai_keys(${orgId})`);
	return rows.map((r) => ({
		id: r.id,
		encryptedApiKey: r.encrypted_api_key,
		encryptedDataKey: r.encrypted_data_key,
		iv: r.iv,
		authTag: r.auth_tag,
		enabled: r.enabled
	}));
}

/**
 * Account deletion: hands the caller's projects in organizations owned by
 * someone else to that organization's owner. Returns their ids.
 */
export async function handOverOrgProjects(tx: Db): Promise<string[]> {
	const rows = await rowsOf<{ project_id: string }>(
		tx,
		sql`SELECT * FROM scholio.hand_over_org_projects()`
	);
	return rows.map((r) => r.project_id);
}

/**
 * Gives up write access to every document the caller holds as writer; it goes
 * back to the project owner. Returns their ids.
 */
export async function releaseWrittenDocuments(tx: Db): Promise<string[]> {
	const rows = await rowsOf<{ document_id: string }>(
		tx,
		sql`SELECT * FROM scholio.release_written_documents()`
	);
	return rows.map((r) => r.document_id);
}

/**
 * Sets who may write a shared document, with setWriter's rules: the project
 * owner to NULL or a collaborator who writes, the current writer only to NULL.
 * Throws (42501 / 22023) otherwise. Returns false if there is no such document.
 */
export async function setDocumentWriter(
	tx: Db,
	documentId: string,
	writerUserId: string | null
): Promise<boolean> {
	const [row] = await rowsOf<{ id: string | null }>(
		tx,
		sql`SELECT scholio.set_document_writer(${documentId}, ${writerUserId}::text) AS id`
	);
	return row?.id != null;
}

/**
 * Resolves or reopens a comment thread: its author or the project owner.
 * Throws (42501) for anyone else. Returns false if the caller sees no such thread.
 */
export async function setCommentStatus(
	tx: Db,
	commentId: string,
	status: 'open' | 'resolved'
): Promise<boolean> {
	// FROM comment, under RLS: only threads of documents the caller still has access to.
	const [row] = await rowsOf<{ id: string | null }>(
		tx,
		sql`SELECT scholio.set_comment_status(c.id, ${status}::scholio.comment_status) AS id
			FROM scholio.comment c WHERE c.id = ${commentId}`
	);
	return row?.id != null;
}
