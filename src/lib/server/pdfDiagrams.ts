import type { Db } from '$lib/server/db';
import { documentTexts } from '$lib/server/documentTexts';
import { renderMermaidToSvgServer } from '$lib/server/kroki';
import { isSvgDiagram, sanitizeSvg } from '$lib/utils/svgDiagram';
import { DIAGRAM_LINK_RE } from '$lib/utils/wikilinks';
import { MERMAID_BLOCK_RE, mermaidKey, type PdfDiagrams } from '$lib/utils/typstDiagrams';

/** Kroki draws Mermaid in a browser: a book with many diagrams would make it time out. */
const AT_ONCE = 4;

/**
 * Draws the diagrams that some Markdown texts use: [[diagram:id|Title]] embeds (their draft
 * if there is one, as in the preview) and ```mermaid blocks. One that does not exist, that the
 * user cannot see or that fails to draw is left out, and the PDF falls back to text.
 */
export async function drawPdfDiagrams(
	withRLS: (fn: (db: Db) => Promise<unknown>) => Promise<unknown>,
	texts: string[]
): Promise<PdfDiagrams> {
	const sources = new Map<string, string>();
	const ids = new Set<string>();
	for (const text of texts) {
		for (const [, id] of text.matchAll(DIAGRAM_LINK_RE)) ids.add(id);
		for (const [, code] of text.matchAll(MERMAID_BLOCK_RE)) sources.set(mermaidKey(code), code);
	}
	if (ids.size > 0) {
		const texts = (await withRLS((db) => documentTexts(db, [...ids]))) as Map<string, string>;
		for (const [id, source] of texts) sources.set(id, source);
	}

	const diagrams: PdfDiagrams = new Map();
	const queue = [...sources].map(([key, source], i) => ({
		key,
		source,
		file: `diagram-${i + 1}.svg`
	}));
	const work = async () => {
		for (let next = queue.shift(); next; next = queue.shift()) {
			const { key, source, file } = next;
			try {
				const svg = isSvgDiagram(source)
					? sanitizeSvg(source)
					: await renderMermaidToSvgServer(source);
				diagrams.set(key, { file, svg });
			} catch (e) {
				console.warn('[pdf] diagram left out:', e instanceof Error ? e.message : e);
			}
		}
	};
	await Promise.all(Array.from({ length: AT_ONCE }, work));
	return diagrams;
}
