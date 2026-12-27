// Browser rendering of a 'diagram' document, whichever its format (Mermaid or SVG).

import { renderMermaidToSvg } from './mermaidRender';
import { isSvgDiagram, sanitizeSvg } from './svgDiagram';

/**
 * Renders diagram source to HTML ready to insert. Throws on invalid source — callers
 * decide how to show the error.
 *
 * SVG goes in an <img>, not inline: there the browser runs no scripts and loads nothing
 * from outside, and its styles and ids cannot reach the page or another diagram.
 */
export async function renderDiagramToHtml(source: string): Promise<string> {
	if (!isSvgDiagram(source)) return renderMermaidToSvg(source);
	const uri = `data:image/svg+xml,${encodeURIComponent(sanitizeSvg(source)).replace(/'/g, '%27')}`;
	return `<img class="svg-diagram" alt="Diagram" src="${uri}">`;
}
