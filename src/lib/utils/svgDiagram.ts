// SVG as the source of a 'diagram' document, next to Mermaid: for drawings where the
// position and the shape of the strokes carry meaning. The format is read from the
// source itself, so there is nothing else to store.
//
// Has no DOM dependency: the browser preview and the PDF export share it.

const PREAMBLE = /^\s*(?:<\?xml[^>]*\?>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[^>[]*>\s*)*/i;

export function isSvgDiagram(source: string): boolean {
	return /^<svg[\s/>]/i.test(source.replace(PREAMBLE, ''));
}

const ELEMENTS = new Set([
	'svg',
	'g',
	'defs',
	'title',
	'desc',
	'style',
	'path',
	'line',
	'polyline',
	'polygon',
	'rect',
	'circle',
	'ellipse',
	'text',
	'tspan',
	'textPath',
	'marker',
	'linearGradient',
	'radialGradient',
	'stop',
	'pattern',
	'clipPath',
	'mask'
]);

// Editor metadata and scripts: nothing of the drawing is lost without them.
const DROPPED = new Set(['script', 'metadata', 'animate', 'animateTransform', 'animateMotion']);

const TOKEN =
	/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/([^\s>]+)\s*>|<([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|[^<]+/y;
const ATTRIBUTE = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

const escapeText = (text: string) =>
	text
		.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/gi, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');

/** True when CSS (a style attribute, a <style> or a paint) could load something from outside. */
function hasExternalCss(css: string): boolean {
	// Escapes and entities could spell url( in a way the check below does not see.
	return /\\|&#|@import|image-set|url\(\s*(?!["']?#)/i.test(css);
}

function readAttributes(raw: string): Map<string, string> {
	const attributes = new Map<string, string>();
	for (const [, name, double, single] of raw.matchAll(ATTRIBUTE)) {
		const value = double ?? single ?? '';
		if (attributes.has(name)) throw new Error(`Invalid SVG: repeated attribute "${name}".`);
		attributes.set(name, value);
	}
	return attributes;
}

function isSafeAttribute(name: string, value: string): boolean {
	if (/^on/i.test(name)) return false;
	if (name === 'href' || name === 'xlink:href') return value.startsWith('#');
	if (name.includes(':')) return name === 'xml:space';
	if (name === 'xmlns') return false; // set again on the root
	return !hasExternalCss(value);
}

const serialize = (attributes: Map<string, string>) =>
	[...attributes]
		.map(([name, value]) => ` ${name}="${escapeText(value).replace(/"/g, '&quot;')}"`)
		.join('');

// The coordinates of a drawing say nothing about how big it should look: a photo-sized
// viewBox would fill a whole page of the PDF.
const MAX_WIDTH = 640;
const MAX_HEIGHT = 480;

/** The root needs a viewBox and a size in px: an <img> or Typst cannot size it otherwise. */
function normalizeRoot(attributes: Map<string, string>) {
	const px = (value?: string) => {
		const match = value?.trim().match(/^(\d*\.?\d+)(?:px)?$/);
		return match && Number(match[1]) > 0 ? Number(match[1]) : null;
	};
	const width = px(attributes.get('width'));
	const height = px(attributes.get('height'));
	const box = attributes
		.get('viewBox')
		?.trim()
		.split(/[\s,]+/)
		.map(Number);

	const validBox =
		box?.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0 ? box : null;

	if (!validBox && !(width && height)) {
		throw new Error('The <svg> element needs a viewBox, for example viewBox="0 0 800 600".');
	}
	if (!validBox) attributes.set('viewBox', `0 0 ${width} ${height}`);

	const [w, h] = width && height ? [width, height] : [validBox![2], validBox![3]];
	const scale = Math.min(1, MAX_WIDTH / w, MAX_HEIGHT / h);
	attributes.set('width', String(Math.round(w * scale * 100) / 100));
	attributes.set('height', String(Math.round(h * scale * 100) / 100));
	attributes.set('xmlns', 'http://www.w3.org/2000/svg');
}

/**
 * Checks SVG source and rebuilds it with only the elements and attributes a diagram needs:
 * no scripts, event handlers or external resources. Throws, with a message for the author,
 * when it is not well formed or uses something that would have to be left out of the drawing.
 */
export function sanitizeSvg(source: string): string {
	const src = source.replace(PREAMBLE, '').trimEnd();
	const open: string[] = [];
	let out = '';
	let skipFrom: number | null = null; // depth of the dropped element we are inside of
	let closed = false;

	TOKEN.lastIndex = 0;
	while (TOKEN.lastIndex < src.length) {
		const at = TOKEN.lastIndex;
		const match = TOKEN.exec(src);
		if (!match) {
			const line = src.slice(0, at).split('\n').length;
			throw new Error(`Invalid SVG near line ${line}: ${src.slice(at, at + 60).split('\n')[0]}`);
		}
		const [token, closing, name, rawAttributes, selfClosing] = match;
		if (token.startsWith('<!--')) continue;
		if (closed) throw new Error('Invalid SVG: there is content after </svg>.');

		if (closing) {
			const expected = open.pop();
			if (closing !== expected) {
				throw new Error(
					`Invalid SVG: found </${closing}>${expected ? ` but <${expected}> is still open` : ''}.`
				);
			}
			if (skipFrom === null) out += `</${closing}>`;
			else if (open.length === skipFrom) skipFrom = null;
			closed = open.length === 0;
			continue;
		}

		if (name) {
			if (open.length === 0 && name !== 'svg') throw new Error('The root element must be <svg>.');
			const dropped = DROPPED.has(name) || name.includes(':');
			if (skipFrom === null && !dropped) {
				if (!ELEMENTS.has(name)) throw new Error(`<${name}> is not supported in diagrams.`);
				const attributes = readAttributes(rawAttributes);
				for (const [key, value] of attributes) {
					if (!isSafeAttribute(key, value)) attributes.delete(key);
				}
				if (open.length === 0) normalizeRoot(attributes);
				out += `<${name}${serialize(attributes)}${selfClosing ? '/' : ''}>`;
			}
			if (selfClosing) {
				closed = open.length === 0;
			} else {
				if (skipFrom === null && dropped) skipFrom = open.length;
				open.push(name);
			}
			continue;
		}

		if (skipFrom !== null) continue;
		const text = token.startsWith('<![CDATA[') ? token.slice(9, -3).replace(/&/g, '&amp;') : token;
		if (open.at(-1) === 'style' && hasExternalCss(text)) {
			throw new Error('The <style> of a diagram cannot load external resources.');
		}
		out += escapeText(text);
	}

	if (!closed) {
		throw new Error(open.length ? `Invalid SVG: <${open.at(-1)}> is not closed.` : 'Empty SVG.');
	}
	return out;
}
