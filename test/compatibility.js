/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const assert = require('node:assert/strict');
const fs = require('node:fs');
const mdIt = require('markdown-it');
const { load } = require('markdown-it-testgen');
const mdk = require('@vscode/markdown-it-katex');

const [spec, fixtures] = process.argv.slice(2);
if (!spec || !fixtures) {
	throw new Error('Usage: node test/compatibility.js <CommonMark spec.json> <markdown-it fixture directory>');
}

/** @param {() => mdIt} create */
function compare(create) {
	const plain = create();
	const plugin = create().use(mdk);
	const raw = create().use(mdk, { enableMathInlineInHtml: true, enableMathBlockInHtml: true });
	return (/** @type {string} */ source, /** @type {string} */ name) => {
		const expected = plain.render(source);
		assert.equal(plugin.render(source), expected, `${name} (default)`);
		assert.equal(raw.render(source), expected, `${name} (HTML math)`);
	};
}

const commonmark = compare(() => mdIt('commonmark'));
const examples = JSON.parse(fs.readFileSync(spec, 'utf8'));
assert.ok(examples.length, 'No CommonMark examples found');
for (const { markdown, example } of examples) {
	commonmark(markdown, `CommonMark example ${example}`);
}

const markdownIt = compare(() => mdIt({ html: true, typographer: true, linkify: true }));
let count = 0;
load(fixtures, (/** @type {{ file: string, fixtures: { first: { text: string, range: number[] } }[] }} */ data) => {
	for (const { first } of data.fixtures) {
		markdownIt(first.text, `${data.file}:${first.range[0] + 1}`);
		count++;
	}
});
assert.ok(count, 'No markdown-it fixtures found');
console.log(`Matched markdown-it on ${examples.length} CommonMark and ${count} markdown-it examples in both modes.`);
