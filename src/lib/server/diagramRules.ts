// What every AI feature that writes diagrams asks for, and how its answer is checked.

import { isSvgDiagram, sanitizeSvg } from '$lib/utils/svgDiagram';

export const SVG_RULES = `- One <svg> root with a viewBox. No scripts, external resources, <use>, <symbol>, <image> or <foreignObject>.
- Every label is a <text> element, never drawn as paths. Every arrow has its own visible arrowhead.
- Clean strokes: true circles, straight lines, smooth curves.`;

/** What stops this code from being proposed, or null. Mermaid is checked in the browser, when drawn. */
export function diagramProblem(code: string): string | null {
	if (!code) return 'the code is empty or was cut off.';
	if (!isSvgDiagram(code)) return null;
	try {
		sanitizeSvg(code);
		return null;
	} catch (e) {
		return e instanceof Error ? e.message : String(e);
	}
}
