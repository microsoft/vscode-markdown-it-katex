/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const assert = require('node:assert/strict');
const path = require('node:path');
const mdIt = require('markdown-it');
const mdk = require('@vscode/markdown-it-katex');

// Compare the exact TeX, display mode and surrounding Markdown, not KaTeX's
// output or the different wrappers used for embedded displays on main.
/** @param {typeof mdk} plugin @param {boolean} html */
function parser(plugin, html) {
	const md = mdIt({ html }).use(plugin, {
		enableMathInlineInHtml: true, enableMathBlockInHtml: true, enableLatexDelimiters: true
	});
	md.renderer.rules.math_inline = (tokens, i) => `INLINE(${tokens[i].content})`;
	md.renderer.rules.math_block = md.renderer.rules.math_inline_block = (tokens, i) => `DISPLAY(${tokens[i].content})`;
	return md;
}

const plain = mdIt({ html: true });
const mathOnly = parser(mdk, false);
const md = parser(mdk, true);
const main = process.argv[2] && parser(require(path.resolve(process.argv[2])).default, true);

/** @param {string[]} tokens @returns {Generator<string>} */
function* spaced([first, ...rest]) {
	if (!rest.length) {
		yield first;
		return;
	}
	for (const suffix of spaced(rest)) {
		for (const gap of ['', ' ', '\t']) {
			yield first + gap + suffix;
		}
	}
}

function* expressions() {
	for (const operand of ['b', 'x', 'bc', 'AbC', 'x1', 'y_1']) {
		const angle = ['<', operand, '>'];
		yield* spaced(['a', ...angle, 'c']);
		yield* spaced(['a', ...angle, '-', 'c']);
		yield* spaced([...angle, '^', '2']);
		yield* spaced(['(', ...angle, ')']);
	}
}

const contexts = ['Before MATH after', '[<b>MATH</b>](url)', '<div>MATH</div>'];
let formulas = 0;
let comparisons = 0;
let controls = 0;
for (const [open, close, mode] of [
	['$', '$', 'INLINE'], ['$$', '$$', 'DISPLAY'], ['\\(', '\\)', 'INLINE'], ['\\[', '\\]', 'DISPLAY']
]) {
	for (const expr of expressions()) {
		const formula = open + expr + close;
		const expected = mathOnly.renderInline(formula);
		assert.equal(expected, `${mode}(${expr})`, formula);
		for (const template of contexts) {
			const source = template.replace('MATH', () => formula);
			const actual = md.render(source);
			assert.equal(actual, plain.render(template).replace('MATH', () => expected), source);
			formulas++;
			if (main && open.startsWith('$')) {
				assert.equal(actual, main.render(source), `main: ${source}`);
				comparisons++;
			}
		}
	}

	// Main allowed math to cross HTML tags. Use unmodified markdown-it here.
	for (const gap of ['', ' ', '\t', ' \t ']) {
		for (const [tag, closer = ''] of [
			[`<b${gap}>`, `<i>note</i></B${gap}>`], [`<AbC${gap}>`, '</aBc>'],
			[`<b${gap}/>`], [`<b title="x"${gap}>`], [`<x disabled${gap}>`],
			...['span', 'br', 'img', 'code', 'pre', 'script', 'style', 'textarea', 'custom-tag'].map(name => [`<${name}${gap}>`])
		]) {
			const text = `${open}a${tag}c${close}${closer}`;
			for (const source of [`Before ${text} after`, `<div>${text}</div>`]) {
				assert.equal(md.render(source), plain.render(source), source);
				controls++;
			}
		}
	}
}
console.log(`${formulas} angle formulas and ${controls} HTML controls passed.`);
if (main) {
	console.log(`${comparisons} comparisons with main passed.`);
}
