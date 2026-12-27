import { describe, it, expect } from 'vitest';
import { isSvgDiagram, sanitizeSvg } from './svgDiagram';

const wrap = (body: string) => `<svg viewBox="0 0 100 50">${body}</svg>`;

describe('isSvgDiagram', () => {
	it('tells SVG from Mermaid', () => {
		expect(isSvgDiagram('<svg viewBox="0 0 1 1"></svg>')).toBe(true);
		expect(isSvgDiagram('<?xml version="1.0"?>\n<!-- hi -->\n<svg></svg>')).toBe(true);
		expect(isSvgDiagram('graph TD\n A[<svg>] --> B')).toBe(false);
		expect(isSvgDiagram('')).toBe(false);
	});
});

describe('sanitizeSvg', () => {
	it('keeps the drawing: shapes, arrows, styles and labels', () => {
		const out = sanitizeSvg(
			wrap(
				`<defs><marker id="a" orient="auto"><path d="M0 0L9 5"/></marker></defs>` +
					`<style>.l { stroke: red }</style>` +
					`<path class="l" d="M1 1L9 9" marker-end="url(#a)"/><text x="1">p′ &gt; 0 ∅</text>`
			)
		);
		expect(out).toContain('marker-end="url(#a)"');
		expect(out).toContain('.l { stroke: red }');
		expect(out).toContain('p′ &gt; 0 ∅');
	});

	it('sets the namespace and a size in px from the viewBox', () => {
		const out = sanitizeSvg('<svg width="100%" height="100%" viewBox="0 0 100 50"/>');
		expect(out).toContain('width="100"');
		expect(out).toContain('height="50"');
		expect(out).toContain('xmlns="http://www.w3.org/2000/svg"');
	});

	it('takes the viewBox from the size when it is missing, and asks for one otherwise', () => {
		expect(sanitizeSvg('<svg width="30" height="20px"/>')).toContain('viewBox="0 0 30 20"');
		expect(() => sanitizeSvg('<svg><path/></svg>')).toThrow(/viewBox/);
	});

	it('limits how big the drawing looks, keeping its proportions and coordinates', () => {
		const out = sanitizeSvg('<svg viewBox="0 0 900 1600"/>');
		expect(out).toContain('viewBox="0 0 900 1600"');
		expect(out).toContain('width="270"');
		expect(out).toContain('height="480"');
	});

	it('removes scripts, handlers and external references', () => {
		const out = sanitizeSvg(
			wrap(
				`<script>alert(1)</script><script><![CDATA[alert(2)]]></script>` +
					`<rect onclick="alert(3)" fill="url(https://evil.test/a)" style="fill:url('//evil.test')"/>` +
					`<textPath href="https://evil.test">x</textPath><sodipodi:namedview><g/></sodipodi:namedview>`
			)
		);
		expect(out).not.toMatch(/alert|evil|script|onclick|sodipodi|<g/);
		expect(out).toContain('<rect/>');
	});

	it('does not let escapes hide an external url', () => {
		expect(sanitizeSvg(wrap(`<rect fill="u\\72l(http://evil.test)"/>`))).not.toContain('evil');
		expect(sanitizeSvg(wrap(`<rect fill="u&#114;l(http://evil.test)"/>`))).not.toContain('evil');
		expect(() => sanitizeSvg(wrap(`<style>@import "http://evil.test";</style>`))).toThrow(
			/external/
		);
	});

	it.each(['image', 'foreignObject', 'use'])('rejects <%s> instead of dropping it', (name) => {
		expect(() => sanitizeSvg(wrap(`<${name}></${name}>`))).toThrow(`<${name}> is not supported`);
	});

	it.each([
		['an unclosed element', '<svg viewBox="0 0 1 1"><g></svg>'],
		['a cut source', '<svg viewBox="0 0 1 1"><path d="M0'],
		['a missing end', '<svg viewBox="0 0 1 1"><g/>'],
		['content after the end', '<svg viewBox="0 0 1 1"/><p/>'],
		['a doctype with entities', '<!DOCTYPE svg [<!ENTITY a "b">]><svg viewBox="0 0 1 1"/>'],
		['a repeated attribute', wrap('<path d="M0 0" d="M1 1"/>')]
	])('rejects %s', (_name, source) => {
		expect(() => sanitizeSvg(source)).toThrow();
	});

	it('escapes stray ampersands so the result is always valid XML', () => {
		expect(sanitizeSvg(wrap('<text>a & b &nbsp; &amp;</text>'))).toContain(
			'a &amp; b &amp;nbsp; &amp;'
		);
	});
});
