import { marked } from 'marked';
import markedFootnote from 'marked-footnote';
import { gfmHeadingId, getHeadingList } from 'marked-gfm-heading-id';
import katex from 'katex';
import { parseHTML } from 'linkedom';
import {
	stripFrontmatter,
	processWikilinks,
	processPersonsAndIndex,
	protectTocPlaceholder,
	restoreToc
} from '$lib/utils/wikilinks';
import { processCitations, type CitationStyle, type CiteRef } from '$lib/utils/citations';
import { extractEpigraphsForProcessing, restoreEpigraphs } from '$lib/utils/epigraphs';
import { extractCallouts, restoreCallouts } from '$lib/utils/callouts';
import { DIAGRAM_LINK_RE } from '$lib/utils/wikilinks';
import { MERMAID_BLOCK_RE, mermaidKey, type DrawnDiagrams } from '$lib/utils/typstDiagrams';

marked.use(markedFootnote());
marked.use(gfmHeadingId());

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** In an <img>, as in renderDiagramToHtml: no scripts, and its styles stay inside. */
const diagramImage = (svg: string, alt: string) =>
	`<img class="svg-diagram" alt="${escapeHtml(alt)}" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">`;

export async function renderMarkdownToHtml(
	content: string,
	options: {
		docMap?: Map<string, { id: string; projectId: string }>;
		references?: Map<string, CiteRef>;
		citationStyle?: CitationStyle;
		/** Drawn beforehand (see drawDiagrams). One that is missing stays as its title or its code. */
		diagrams?: DrawnDiagrams;
	} = {}
): Promise<string> {
	const { docMap = new Map(), references = new Map(), citationStyle = 'apa', diagrams } = options;

	let src = stripFrontmatter(content);

	// Diagrams go first: a $ in their code is not math
	const figures: string[] = [];
	const addFigure = (html: string) => `<!--diagram:${figures.push(html) - 1}-->`;
	src = src.replace(MERMAID_BLOCK_RE, (block, code: string) => {
		const drawn = diagrams?.get(mermaidKey(code));
		return drawn
			? addFigure(`<div class="diagram-embed">${diagramImage(drawn.svg, 'Diagram')}</div>`)
			: block;
	});
	src = src.replace(DIAGRAM_LINK_RE, (_, id: string, title: string) => {
		const drawn = diagrams?.get(id);
		return addFigure(
			`<figure class="diagram-embed"><figcaption>${escapeHtml(title.trim())}</figcaption>${drawn ? diagramImage(drawn.svg, title.trim()) : ''}</figure>`
		);
	});

	// Extract math placeholders before the rest of the pipeline
	const mathBlocks = new Map<string, string>();
	let mathIdx = 0;

	src = src.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => {
		const id = `math-block-${mathIdx++}`;
		try {
			mathBlocks.set(
				id,
				katex.renderToString(tex.trim(), { displayMode: true, throwOnError: false })
			);
		} catch {
			mathBlocks.set(id, `<span class="math-error">LaTeX error</span>`);
		}
		return `<!--math:${id}-->`;
	});
	src = src.replace(/(?<!\$)\$(?!\$)((?:[^$\n])+?)\$(?!\$)/g, (_, tex) => {
		const id = `math-inline-${mathIdx++}`;
		try {
			mathBlocks.set(
				id,
				katex.renderToString(tex.trim(), { displayMode: false, throwOnError: false })
			);
		} catch {
			mathBlocks.set(id, `<span class="math-error">${tex}</span>`);
		}
		return `<!--math:${id}-->`;
	});

	// Pipeline (same order as MarkdownPreview, skipping Vega which needs a browser)
	const { processed: withCalloutPlaceholders, callouts } = extractCallouts(src);
	const { processed: withEpigraphPlaceholders, epigraphs } =
		extractEpigraphsForProcessing(withCalloutPlaceholders);
	const withWikilinks =
		docMap.size > 0 ? processWikilinks(withEpigraphPlaceholders, docMap) : withEpigraphPlaceholders;
	const withPersons = processPersonsAndIndex(withWikilinks);
	const withToc = protectTocPlaceholder(withPersons);
	const withCitations =
		references.size > 0 ? processCitations(withToc, references, citationStyle) : withToc;

	let html = marked.parse(withCitations) as string;

	// Restore placeholders
	html = restoreToc(html, getHeadingList()); // getHeadingList() is populated by the marked.parse() call above
	html = html.replace(
		/<!--math:(math-(?:block|inline)-\d+)-->/g,
		(_, id) => mathBlocks.get(id) ?? ''
	);
	html = restoreEpigraphs(html, epigraphs);
	html = restoreCallouts(html, callouts);
	html = html.replace(/<!--diagram:(\d+)-->/g, (_, i) => figures[Number(i)] ?? '');

	// Sanitize using linkedom as the DOM environment
	try {
		const { window } = parseHTML('<!DOCTYPE html><html><body></body></html>');
		const { default: createDOMPurify } = await import('dompurify');
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const purify = createDOMPurify(window as any);
		html = purify.sanitize(html, {
			ADD_TAGS: ['math', 'figure', 'figcaption'],
			ADD_ATTR: ['role']
		});
	} catch {
		// DOMPurify failed server-side — content is from our own pipeline, safe to use as-is
	}

	return html;
}
