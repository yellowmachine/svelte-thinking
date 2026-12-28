import { describe, it, expect } from 'vitest';
import { diagramFiles, mermaidKey, type DrawnDiagrams } from './typstDiagrams';
import { markdownToTypst } from './markdownToTypst';
import { toTypst } from './export';

const ID = '123e4567-e89b-12d3-a456-426614174000';
const GONE = '00000000-0000-0000-0000-000000000000';
const diagrams: DrawnDiagrams = new Map([
	[ID, { file: 'diagram-1.svg', svg: '<svg/>' }],
	[mermaidKey('graph TD\n  A --> B'), { file: 'diagram-2.svg', svg: '<svg id="2"/>' }]
]);
const MD = `Antes

[[diagram:${ID}|Coste [a #1]]

\`\`\`mermaid
graph TD
  A --> B
\`\`\`

[[diagram:${GONE}|Perdido]]

\`\`\`mermaid
graph roto
\`\`\`
`;

// The two converters: project and book PDFs, and a single document.
describe.each([
	[
		'markdownToTypst',
		(md: string, d?: DrawnDiagrams) => markdownToTypst(md, undefined, { diagrams: d })
	],
	['toTypst', (md: string, d?: DrawnDiagrams) => toTypst(md, 'T', [], d)]
])('diagrams in %s', (_name, convert) => {
	it('draws embeds and mermaid blocks, and leaves as text what could not be drawn', () => {
		const out = convert(MD, diagrams);
		expect(out).toContain('#figure(image("diagram-1.svg"), caption: [Coste \\[a \\#1])');
		expect(out).toContain('#align(center, image("diagram-2.svg"))');
		expect(out).not.toContain('A --> B');
		expect(out).toContain('#quote(block: true)[Diagrama: Perdido]');
		expect(out).toContain('graph roto');
	});

	it('finds mermaid blocks with Windows line endings', () => {
		expect(convert(MD.replace(/\n/g, '\r\n'), diagrams)).toContain('image("diagram-2.svg")');
	});

	it('leaves everything as text without drawings', () => {
		const out = convert(MD);
		expect(out).not.toContain('image(');
		expect(out).toContain('A --> B');
	});
});

it('lists the files to send with the source', () => {
	expect(diagramFiles(diagrams)).toEqual({
		'diagram-1.svg': '<svg/>',
		'diagram-2.svg': '<svg id="2"/>'
	});
});
