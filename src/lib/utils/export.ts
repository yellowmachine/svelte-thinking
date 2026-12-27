import { replaceCitations } from './citationSyntax';
import { escapeTypstText, escapeTypstLine, typstCitation } from './typstEscape';
export type ExportFormat = 'latex' | 'typst';

export interface RefData {
	citeKey: string;
	type: string;
	title: string;
	authors: { first: string; last: string }[];
	editors: { first: string; last: string }[];
	year?: string | null;
	journal?: string | null;
	volume?: string | null;
	issue?: string | null;
	pages?: string | null;
	publisher?: string | null;
	booktitle?: string | null;
	school?: string | null;
	institution?: string | null;
	address?: string | null;
	edition?: string | null;
	doi?: string | null;
	url?: string | null;
	note?: string | null;
	series?: string | null;
	reportNumber?: string | null;
	isbn?: string | null;
}

// ─── Shared: BibTeX serialization ────────────────────────────────────────────

export function serializeBib(refs: RefData[]): string {
	return refs
		.map((ref) => {
			const fields: string[] = [];
			const authors = (ref.authors ?? [])
				.map((a) => [a.last, a.first].filter(Boolean).join(', '))
				.join(' and ');
			if (authors) fields.push(`  author    = {${authors}}`);
			fields.push(`  title     = {${ref.title}}`);
			if (ref.year) fields.push(`  year      = {${ref.year}}`);
			if (ref.journal) fields.push(`  journal   = {${ref.journal}}`);
			if (ref.volume) fields.push(`  volume    = {${ref.volume}}`);
			if (ref.issue) fields.push(`  number    = {${ref.issue}}`);
			if (ref.pages) fields.push(`  pages     = {${ref.pages}}`);
			if (ref.publisher) fields.push(`  publisher = {${ref.publisher}}`);
			if (ref.booktitle) fields.push(`  booktitle = {${ref.booktitle}}`);
			if (ref.school) fields.push(`  school    = {${ref.school}}`);
			if (ref.institution) fields.push(`  institution = {${ref.institution}}`);
			if (ref.address) fields.push(`  address   = {${ref.address}}`);
			if (ref.edition) fields.push(`  edition   = {${ref.edition}}`);
			if (ref.doi) fields.push(`  doi       = {${ref.doi}}`);
			if (ref.url) fields.push(`  url       = {${ref.url}}`);
			if (ref.note) fields.push(`  note      = {${ref.note}}`);
			return `@${ref.type}{${ref.citeKey},\n${fields.join(',\n')}\n}`;
		})
		.join('\n\n');
}

// ─── LaTeX ────────────────────────────────────────────────────────────────────

function convertListsLatex(text: string): string {
	const lines = text.split('\n');
	const result: string[] = [];
	let inList = false;
	for (const line of lines) {
		const match = line.match(/^[-*]\s+(.+)/);
		if (match) {
			if (!inList) {
				result.push('\\begin{itemize}');
				inList = true;
			}
			result.push(`  \\item ${match[1]}`);
		} else {
			if (inList) {
				result.push('\\end{itemize}');
				inList = false;
			}
			result.push(line);
		}
	}
	if (inList) result.push('\\end{itemize}');
	return result.join('\n');
}

function mdToLatex(md: string): string {
	let t = md.replace(/^---\r?\n[\s\S]*?\n---[ \t]*(\r?\n|$)/, '');

	// Protect display math $$...$$ (before any other substitutions)
	const displayMath: string[] = [];
	t = t.replace(/\$\$([\s\S]*?)\$\$/g, (_, m) => {
		displayMath.push(`\\[\n${m.trim()}\n\\]`);
		return `%%DM${displayMath.length - 1}%%`;
	});

	// Protect inline math $...$
	const inlineMath: string[] = [];
	t = t.replace(/\$([^\n$]+)\$/g, (_, m) => {
		inlineMath.push(`$${m}$`);
		return `%%IM${inlineMath.length - 1}%%`;
	});

	// Protect code blocks
	const codeBlocks: string[] = [];
	t = t.replace(/```[\w]*\n([\s\S]*?)```/g, (_, code) => {
		codeBlocks.push(`\\begin{verbatim}\n${code}\\end{verbatim}`);
		return `%%CB${codeBlocks.length - 1}%%`;
	});

	// Citations: [[@key]] / [[@key1; @key2]] (and the older [@key])
	t = replaceCitations(t, (keys) => `\\cite{${keys.join(',')}}`);

	// Diagram embeds [[diagram:uuid|Title]] → text placeholder. No server-side
	// Mermaid rendering here, so the diagram itself can't be embedded — protect
	// it from the generic wikilink rule below, which would otherwise take the
	// "diagram" prefix (everything before the first ":") as the title.
	const diagramPlaceholdersLatex: string[] = [];
	t = t.replace(/\[\[diagram:[a-f0-9-]{36}\|([^\]]+)\]\]/g, (_m, title: string) => {
		diagramPlaceholdersLatex.push(`\\fbox{Diagrama: ${title.trim()}}`);
		return `%%DIAG${diagramPlaceholdersLatex.length - 1}%%`;
	});

	// Wikilinks → plain title
	t = t.replace(/\[\[([^\]]+)\]\]/g, (_, c) => (c.includes(':') ? c.split(':')[0] : c));

	// Headers
	t = t.replace(/^#### (.+)$/gm, '\\subsubsection{$1}');
	t = t.replace(/^### (.+)$/gm, '\\subsubsection{$1}');
	t = t.replace(/^## (.+)$/gm, '\\subsection{$1}');
	t = t.replace(/^# (.+)$/gm, '\\section{$1}');

	// Inline formatting
	t = t.replace(/\*\*\*(.+?)\*\*\*/g, '\\textbf{\\textit{$1}}');
	t = t.replace(/\*\*(.+?)\*\*/g, '\\textbf{$1}');
	t = t.replace(/\*(.+?)\*/g, '\\textit{$1}');
	t = t.replace(/__(.+?)__/g, '\\textbf{$1}');
	t = t.replace(/_(.+?)_/g, '\\textit{$1}');

	// Inline code
	t = t.replace(/`([^`]+)`/g, '\\texttt{$1}');

	// Links
	t = t.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '\\href{$2}{$1}');

	// Lists
	t = convertListsLatex(t);

	// Restore protected blocks
	t = t.replace(/%%CB(\d+)%%/g, (_, i) => codeBlocks[parseInt(i)]);
	t = t.replace(/%%DM(\d+)%%/g, (_, i) => displayMath[parseInt(i)]);
	t = t.replace(/%%IM(\d+)%%/g, (_, i) => inlineMath[parseInt(i)]);
	t = t.replace(/%%DIAG(\d+)%%/g, (_, i) => diagramPlaceholdersLatex[parseInt(i)]);

	return t;
}

export function toLatex(content: string, docTitle: string, refs: RefData[]): string {
	const body = mdToLatex(content);
	const bib = serializeBib(refs);
	const hasCitations = /\\cite\{/.test(body);
	const hasBib = refs.length > 0 && hasCitations;

	// filecontents* embeds the .bib inline — fully self-contained .tex file
	const fileContents = hasBib
		? `\\begin{filecontents*}{references.bib}\n${bib}\n\\end{filecontents*}\n\n`
		: '';
	const natbibPkg = hasBib ? '\\usepackage[numbers]{natbib}\n' : '';
	const bibCmd = hasBib ? '\n\\bibliographystyle{unsrt}\n\\bibliography{references}\n' : '';

	return `${fileContents}\\documentclass[12pt,a4paper]{article}
\\usepackage[utf8]{inputenc}
\\usepackage[T1]{fontenc}
\\usepackage{amsmath,amssymb}
\\usepackage{hyperref}
\\usepackage{geometry}
${natbibPkg}\\geometry{margin=2.5cm}

\\title{${docTitle}}
\\date{\\today}

\\begin{document}
\\maketitle

${body.trim()}
${bibCmd}
\\end{document}
`;
}

// ─── Typst ────────────────────────────────────────────────────────────────────

/** Diagram document uuid → its source (Mermaid or SVG) already resolved to an SVG string. */
export type DiagramSvgMap = Map<string, { svg: string; title: string }>;

function mdToTypst(
	md: string,
	diagrams?: DiagramSvgMap,
	citeKeys?: Set<string>
): { body: string; diagramFiles: Record<string, string> } {
	let t = md.replace(/^---\r?\n[\s\S]*?\n---[ \t]*(\r?\n|$)/, '');

	// Protect fenced code blocks: Typst uses the same ``` syntax, but the text
	// escaping below must not touch their contents.
	const codeBlocks: string[] = [];
	t = t.replace(/^```[^\n]*\n[\s\S]*?^```/gm, (block) => {
		codeBlocks.push(block);
		return `%%CB${codeBlocks.length - 1}%%`;
	});

	// Protect display math $$...$$ → Typst display: $ ... $
	const displayMath: string[] = [];
	t = t.replace(/\$\$([\s\S]*?)\$\$/g, (_, m) => {
		displayMath.push(`$ ${m.trim()} $`);
		return `%%DM${displayMath.length - 1}%%`;
	});

	// Inline math stays as $...$ (Typst uses same syntax)
	const inlineMath: string[] = [];
	t = t.replace(/\$([^\n$]+)\$/g, (_, m) => {
		inlineMath.push(`$${m}$`);
		return `%%IM${inlineMath.length - 1}%%`;
	});

	// Citations: [[@key1; @key2]] (and the older [@key]) → @key1 @key2, behind
	// placeholders so the text escaping below leaves the @ alone.
	const citations: string[] = [];
	t = replaceCitations(t, (keys) => {
		citations.push(typstCitation(keys, citeKeys));
		return `%%CITE${citations.length - 1}%%`;
	});

	// Diagram embeds [[diagram:uuid|Title]] → an embedded image when the caller
	// already resolved the Mermaid source to an SVG (see `diagrams`), otherwise
	// a text placeholder. Either way, protect the result from the generic
	// wikilink rule below, which would otherwise take the "diagram" prefix
	// (everything before the first ":") as the title.
	const diagramPlaceholdersTypst: string[] = [];
	const diagramFiles: Record<string, string> = {};
	t = t.replace(/\[\[diagram:([a-f0-9-]{36})\|([^\]]+)\]\]/g, (_m, uuid: string, title: string) => {
		const resolved = diagrams?.get(uuid);
		if (resolved) {
			const filename = `diagram-${uuid.slice(0, 8)}.svg`;
			diagramFiles[filename] = resolved.svg;
			diagramPlaceholdersTypst.push(`#figure(image("${filename}"), caption: [${title.trim()}])`);
		} else {
			diagramPlaceholdersTypst.push(`#quote(block: true)[Diagrama: ${title.trim()}]`);
		}
		return `%%DIAG${diagramPlaceholdersTypst.length - 1}%%`;
	});

	// Wikilinks → plain title
	t = t.replace(/\[\[([^\]]+)\]\]/g, (_, c) => (c.includes(':') ? c.split(':')[0] : c));

	// Escape what is left of the plain text (@, #, $, <, ~, //)
	t = escapeTypstText(t);

	// Headers: # → =, ## → ==, etc.
	t = t.replace(/^#### (.+)$/gm, '==== $1');
	t = t.replace(/^### (.+)$/gm, '=== $1');
	t = t.replace(/^## (.+)$/gm, '== $1');
	t = t.replace(/^# (.+)$/gm, '= $1');

	// Bold/italic: Typst uses *bold* and _italic_
	t = t.replace(/\*\*\*(.+?)\*\*\*/g, '*_$1_*');
	t = t.replace(/\*\*(.+?)\*\*/g, '*$1*');
	// Avoid converting already-converted Typst italic markers
	t = t.replace(/(?<![*_])\*(?![*_])(.+?)(?<![*_])\*(?![*_])/g, '_$1_');

	// Links
	t = t.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '#link("$2")[$1]');

	// Restore math
	t = t.replace(/%%DM(\d+)%%/g, (_, i) => displayMath[parseInt(i)]);
	t = t.replace(/%%IM(\d+)%%/g, (_, i) => inlineMath[parseInt(i)]);
	t = t.replace(/%%DIAG(\d+)%%/g, (_, i) => diagramPlaceholdersTypst[parseInt(i)]);
	t = t.replace(/%%CITE(\d+)%%/g, (_, i) => citations[parseInt(i)]);
	t = t.replace(/%%CB(\d+)%%/g, (_, i) => codeBlocks[parseInt(i)]);

	return { body: t, diagramFiles };
}

export function toTypst(
	content: string,
	docTitle: string,
	refs: RefData[],
	diagrams?: DiagramSvgMap
): { typst: string; diagramFiles: Record<string, string> } {
	const { body, diagramFiles } = mdToTypst(content, diagrams, new Set(refs.map((r) => r.citeKey)));
	const bib = serializeBib(refs);
	const bibSection = bib.trim() ? `\n#bibliography("refs.bib")\n` : '';

	const escapedTitle = docTitle.replace(/"/g, '\\"');

	const typst = `#set document(title: "${escapedTitle}")
#set page(paper: "a4", margin: (x: 2.5cm, y: 3cm))
#set text(font: "New Computer Modern", size: 11pt)
#set par(justify: true)

#align(center)[
  #text(size: 16pt, weight: "bold")[${escapeTypstLine(docTitle)}]
  #v(0.5em)
]

#v(1em)

${body.trim()}
${bibSection}`;

	return { typst, diagramFiles };
}
