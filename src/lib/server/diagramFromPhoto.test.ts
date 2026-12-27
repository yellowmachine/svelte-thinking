import { afterEach, describe, expect, it, vi } from 'vitest';
import { diagramFromPhoto, DiagramPhotoError, readAnswer } from './diagramFromPhoto';

const SVG = '<svg viewBox="0 0 9 9"><text x="1" y="1">p<tspan>′</tspan></text></svg>';
const answer = (fields: object) =>
	JSON.stringify({ format: 'svg', labels: [], doubts: [], ...fields });

function mockReplies(...contents: string[]) {
	const fetchMock = vi.fn();
	for (const content of contents) {
		fetchMock.mockResolvedValueOnce(
			Response.json({
				choices: [{ message: { content } }],
				usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.01 }
			})
		);
	}
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

const run = (extra: Partial<Parameters<typeof diagramFromPhoto>[0]> = {}) =>
	diagramFromPhoto({
		photo: Buffer.from('jpeg'),
		mimeType: 'image/jpeg',
		language: 'es',
		apiKey: 'k',
		model: 'm',
		onUsage: () => {},
		...extra
	});

const sentMessages = (mock: ReturnType<typeof vi.fn>, call: number) =>
	JSON.parse(mock.mock.calls[call][1].body).messages;

afterEach(() => vi.unstubAllGlobals());

describe('readAnswer', () => {
	it('finds the labels in the code and reports the missing ones', () => {
		expect(readAnswer(answer({ code: SVG, labels: ['p′', 'X'], doubts: ['¿p o q?'] }))).toEqual({
			draft: { code: SVG, doubts: ['¿p o q?'], missingLabels: ['X'] }
		});
	});

	it('understands entities and line breaks in labels', () => {
		const mermaid = 'graph TD\n  A["Uno<br/>dos"] --> B["R&amp;D"]';
		expect(readAnswer(answer({ code: mermaid, labels: ['Uno dos', 'R&D'] }))).toMatchObject({
			draft: { missingLabels: [] }
		});
	});

	it('accepts JSON wrapped in a Markdown fence', () => {
		expect(readAnswer('```json\n' + answer({ code: SVG }) + '\n```')).toHaveProperty('draft');
	});

	it('refuses a cut-off reply and an SVG that is not allowed', () => {
		expect(readAnswer('{"code":"<svg')).toHaveProperty('failed');
		expect(
			readAnswer(answer({ code: '<svg viewBox="0 0 9 9"><use href="#a"/></svg>' }))
		).toHaveProperty('failed');
	});
});

describe('diagramFromPhoto', () => {
	it('sends the photo and returns the diagram', async () => {
		const mock = mockReplies(answer({ code: SVG }));
		expect((await run()).code).toBe(SVG);
		expect(sentMessages(mock, 0)[0].content[1].image_url.url).toBe(
			'data:image/jpeg;base64,anBlZw=='
		);
	});

	it('gives the model one chance to fix a bad answer, and adds up both costs', async () => {
		const mock = mockReplies(
			answer({ code: '<svg viewBox="0 0 9 9"><g></svg>' }),
			answer({ code: SVG })
		);
		const onUsage = vi.fn();
		expect((await run({ onUsage })).code).toBe(SVG);
		expect(sentMessages(mock, 1)[2].content).toContain('<g>');
		expect(onUsage).toHaveBeenCalledExactlyOnceWith({
			inputTokens: 20,
			outputTokens: 10,
			costUsd: 0.02
		});
	});

	it('gives up after two bad answers, and still reports the cost', async () => {
		const mock = mockReplies('no', 'no');
		const onUsage = vi.fn();
		await expect(run({ onUsage })).rejects.toThrow(DiagramPhotoError);
		expect(mock).toHaveBeenCalledTimes(2);
		expect(onUsage).toHaveBeenCalledTimes(1);
	});

	it('asks only once when the browser sends back a diagram it could not draw', async () => {
		const mock = mockReplies('no');
		await expect(
			run({ failed: { code: 'graph TD\n A--', problem: 'Parse error' } })
		).rejects.toThrow();
		expect(mock).toHaveBeenCalledTimes(1);
		expect(sentMessages(mock, 0)[2].content).toContain('Parse error');
	});

	it('says so when the photo has no diagram, without retrying', async () => {
		const mock = mockReplies(answer({ code: '' }));
		await expect(run()).rejects.toThrow(/No diagram was found/);
		expect(mock).toHaveBeenCalledTimes(1);
	});
});
