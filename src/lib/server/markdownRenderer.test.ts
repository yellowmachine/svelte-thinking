import { describe, it, expect } from 'vitest';
import { mermaidKey, type DrawnDiagrams } from '$lib/utils/typstDiagrams';
import { renderMarkdownToHtml } from './markdownRenderer';

const ID = '123e4567-e89b-12d3-a456-426614174000';
const CODE = 'graph TD\n  A[$5] --> B[$6]';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><text>ñ</text></svg>';
const diagrams: DrawnDiagrams = new Map([
	[ID, { file: 'diagram-1.svg', svg: SVG }],
	[mermaidKey(CODE), { file: 'diagram-2.svg', svg: SVG }]
]);
const MD = `Antes $x$\n\n[[diagram:${ID}|Coste "<b>"]]\n\n\`\`\`mermaid\n${CODE}\n\`\`\`\n\nDespués`;

describe('diagrams in renderMarkdownToHtml', () => {
	it('draws embeds and mermaid blocks as images', async () => {
		const html = await renderMarkdownToHtml(MD, { diagrams });
		const images = [...html.matchAll(/src="data:image\/svg\+xml;base64,([^"]+)"/g)];
		expect(images.map((m) => Buffer.from(m[1], 'base64').toString())).toEqual([SVG, SVG]);
		expect(html).not.toContain('--&gt;');
		expect(html).not.toContain('<b>');
		expect(html).toContain('katex');
		expect(html).toContain('Después');
	});

	it('shows the title or the code of what could not be drawn', async () => {
		const html = await renderMarkdownToHtml(MD);
		expect(html).not.toContain('<img');
		expect(html).not.toContain('[[diagram');
		expect(html).toContain('<figcaption>Coste');
		expect(html).toContain('graph TD');
	});
});
