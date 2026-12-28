// Diagrams in the Typst source of a PDF. The server draws them first (see
// $lib/server/pdfDiagrams); here the converters find each one by its key.
import { escapeTypstLine } from './typstEscape';

export type PdfDiagram = { file: string; svg: string };

/** By document id for [[diagram:id|Title]], and by mermaidKey for ```mermaid blocks. */
export type PdfDiagrams = Map<string, PdfDiagram>;

export const MERMAID_BLOCK_RE = /^```mermaid[ \t]*\r?\n([\s\S]*?)^```/gm;

export const mermaidKey = (code: string) => `mermaid:${code.replace(/\r\n?/g, '\n').trim()}`;

const caption = (title: string) => escapeTypstLine(title.trim()).replace(/[[\]]/g, '\\$&');

/** [[diagram:id|Title]] as a captioned figure, or its title where it could not be drawn. */
export function typstDiagramEmbed(id: string, title: string, diagrams?: PdfDiagrams): string {
	const diagram = diagrams?.get(id);
	return diagram
		? `#figure(image("${diagram.file}"), caption: [${caption(title)}])`
		: `#quote(block: true)[Diagrama: ${caption(title)}]`;
}

/** A ```mermaid block as a centred image, or null (to leave the code) if it could not be drawn. */
export function typstMermaidBlock(code: string, diagrams?: PdfDiagrams): string | null {
	const diagram = diagrams?.get(mermaidKey(code));
	return diagram ? `#align(center, image("${diagram.file}"))` : null;
}

/** The files the Typst source refers to, for compileToPdf. */
export const diagramFiles = (diagrams: PdfDiagrams): Record<string, string> =>
	Object.fromEntries([...diagrams.values()].map(({ file, svg }) => [file, svg]));
