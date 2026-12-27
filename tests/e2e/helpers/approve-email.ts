import postgres from 'postgres';

const TEST_DB_URL = 'postgres://scholio:scholio_test@localhost:5434/scholio_test';

/** El registro solo admite emails aprobados en la lista de espera. Idempotente. */
export async function approveEmail(email: string) {
	const sql = postgres(TEST_DB_URL);
	await sql`
		INSERT INTO scholio.waitlist (id, email, status)
		VALUES (gen_random_uuid()::text, ${email}, 'approved')
		ON CONFLICT (email) DO UPDATE SET status = 'approved'
	`;
	await sql.end();
}
