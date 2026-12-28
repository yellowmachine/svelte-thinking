-- Resolves or reopens a comment thread, past RLS.
--
-- comment_modify lets only the author change a comment, and RLS can't tell one
-- column from another: opening it to the project owner would also let them
-- rewrite what others said. So the status alone goes through here:
--
-- - the author of the comment and the owner of the project may change it;
-- - nobody else, and replies have no status of their own;
-- - on a private document only its owner's, since the project owner can't see it.
--
-- Raises insufficient_privilege (42501) when the caller may not. Returns the
-- comment id, or nothing when there is no such thread.
CREATE FUNCTION scholio.set_comment_status(p_comment_id text, p_status scholio.comment_status)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = scholio, public
AS $$
DECLARE
	caller text := nullif(current_setting('app.current_user_id', true), '');
	c record;
BEGIN
	IF caller IS NULL THEN
		RAISE EXCEPTION 'No user' USING ERRCODE = 'insufficient_privilege';
	END IF;

	SELECT com.author_id, doc.is_private, p.owner_id
	INTO c
	FROM scholio.comment com
	JOIN scholio.document doc ON doc.id = com.document_id
	JOIN scholio.project p ON p.id = doc.project_id
	WHERE com.id = p_comment_id AND com.parent_comment_id IS NULL;

	IF NOT FOUND THEN
		RETURN NULL;
	END IF;

	IF caller <> c.author_id AND (caller <> c.owner_id OR c.is_private) THEN
		RAISE EXCEPTION 'Only the author of the comment or the project owner can resolve it'
			USING ERRCODE = 'insufficient_privilege';
	END IF;

	UPDATE scholio.comment SET status = p_status, updated_at = now()
	WHERE id = p_comment_id;
	RETURN p_comment_id;
END;
$$;
