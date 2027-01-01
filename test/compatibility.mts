/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import MarkdownIt from 'markdown-it';
import plugin from '@vscode/markdown-it-katex';

const baseline = process.env.KATEX_TEST_BASELINE;
export const mainPlugin: typeof plugin | undefined = baseline ? createRequire(import.meta.url)(path.resolve(baseline)).default : undefined;

interface FixtureFile {
	file: string;
	fixtures: { first: { text: string; range: number[] } }[];
}

function compare(create: () => MarkdownIt) {
	const plain = create();
	const defaults = create().use(plugin);
	const raw = create().use(plugin, { enableMathInlineInHtml: true, enableMathBlockInHtml: true });
	return (source: string, name: string) => {
		const expected = plain.render(source);
		assert.equal(defaults.render(source), expected, `${name} (default)`);
		assert.equal(raw.render(source), expected, `${name} (HTML math)`);
	};
}

export function commonMarkExamples(root: string): { markdown: string; example: number }[] {
	return JSON.parse(readFileSync(path.join(root, 'spec.json'), 'utf8'));
}

export function checkCompatibility(root: string) {
	const commonmark = compare(() => new MarkdownIt('commonmark'));
	const examples = commonMarkExamples(root);
	assert.ok(examples.length, 'No CommonMark examples found');
	for (const { markdown, example } of examples) {
		commonmark(markdown, `CommonMark example ${example}`);
	}

	const markdownIt = compare(() => new MarkdownIt({ html: true, typographer: true, linkify: true }));
	const load: (directory: string, separator: string) => FixtureFile[] = createRequire(import.meta.url)('markdown-it-testgen').load;
	let count = 0;
	for (const { file, fixtures } of load(path.join(root, 'markdown-it'), '.')) {
		for (const { first } of fixtures) {
			markdownIt(first.text, `${file}:${first.range[0] + 1}`);
			count++;
		}
	}
	assert.ok(count, 'No markdown-it fixtures found');
	return `Matched markdown-it on ${examples.length} CommonMark and ${count} markdown-it examples in both modes.`;
}
