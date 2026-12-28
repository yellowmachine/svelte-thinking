import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { eq, and } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { userProfile } from '$lib/server/db/schemas/users.schema';
import { blogPost } from '$lib/server/db/schemas/blog.schema';
import { serializeBib, type RefData } from '$lib/utils/export';
import { markdownToTypst } from '$lib/utils/markdownToTypst';
import { escapeTypstLine } from '$lib/utils/typstEscape';
import { diagramFiles, type DrawnDiagrams } from '$lib/utils/typstDiagrams';
import { compileToPdf } from '$lib/server/typst';

// Wraps markdownToTypst's body conversion in a minimal title+content document —
// same preamble style as the simple single-document export (toTypst in
// $lib/utils/export.ts), but using the richer converter so epigraphs, callouts,
// footnotes, and [[person:Name]] wikilinks/index render correctly instead of
// leaking as raw text (markdownToTypst supports these; the simpler mdToTypst
// used by the app's existing "Export" button does not).
function buildPostTypst(
	title: string,
	content: string,
	refs: RefData[],
	diagrams: DrawnDiagrams
): string {
	const body = markdownToTypst(content, undefined, {
		citeKeys: new Set(refs.map((r) => r.citeKey)),
		diagrams
	});
	const bibSection = refs.length > 0 ? '\n#bibliography("refs.bib")\n' : '';
	const escapedTitle = title.replace(/"/g, '\\"');

	return `#set document(title: "${escapedTitle}")
#set page(paper: "a4", margin: (x: 2.5cm, y: 3cm))
#set text(font: "New Computer Modern", size: 11pt)
#set par(justify: true)

#align(center)[
  #text(size: 16pt, weight: "bold")[${escapeTypstLine(title)}]
  #v(0.5em)
]

#v(1em)

${body.trim()}
${bibSection}`;
}

// Public PDF download for a published blog post, sourced entirely from the
// blogPost snapshot (content/refsJson/diagramsJson) so it never needs to touch
// RLS-protected document/documentVersion/reference tables.
export const GET: RequestHandler = async ({ params }) => {
	const handle = params.handle.toLowerCase();

	const profileRows = await db
		.select({ userId: userProfile.userId })
		.from(userProfile)
		.where(eq(userProfile.handle, handle))
		.limit(1);
	if (!profileRows[0]) error(404, 'This blog does not exist');

	const postRows = await db
		.select({
			title: blogPost.title,
			content: blogPost.content,
			refsJson: blogPost.refsJson,
			diagramsJson: blogPost.diagramsJson
		})
		.from(blogPost)
		.where(and(eq(blogPost.userId, profileRows[0].userId), eq(blogPost.slug, params.slug)))
		.limit(1);
	if (!postRows[0]) error(404, 'This post does not exist');
	const post = postRows[0];

	const refs: RefData[] = post.refsJson ? JSON.parse(post.refsJson) : [];
	const diagrams: DrawnDiagrams = new Map(post.diagramsJson ? JSON.parse(post.diagramsJson) : []);
	const typ = buildPostTypst(post.title, post.content, refs, diagrams);
	const bib = serializeBib(refs);
	const files = { ...(bib.trim() && { 'refs.bib': bib }), ...diagramFiles(diagrams) };

	let pdf: Uint8Array;
	try {
		pdf = await compileToPdf(typ, undefined, files);
	} catch (e) {
		error(500, `Error compiling PDF: ${e instanceof Error ? e.message : e}`);
	}

	const slug = params.slug;
	return new Response(pdf.buffer as ArrayBuffer, {
		headers: {
			'Content-Type': 'application/pdf',
			'Content-Disposition': `attachment; filename="${slug}.pdf"`
		}
	});
};
