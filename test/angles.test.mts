/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import MarkdownIt from 'markdown-it';
import plugin from '@vscode/markdown-it-katex';
import { mainPlugin } from './compatibility.mts';

const options = { enableMathInlineInHtml: true, enableMathBlockInHtml: true, enableLatexDelimiters: true };
const plain = new MarkdownIt({ html: true });
const mathOnly = new MarkdownIt().use(plugin, options);
const rendered = new MarkdownIt({ html: true }).use(plugin, options);

// Compare the exact TeX, display mode and surrounding Markdown, not KaTeX's
// output or the different wrappers used for embedded displays on main.
function parser(math: typeof plugin, html: boolean) {
	const md = new MarkdownIt({ html }).use(math, options);
	md.renderer.rules.math_inline = (tokens, i) => `INLINE(${tokens[i].content})`;
	md.renderer.rules.math_block = md.renderer.rules.math_inline_block = (tokens, i) => `DISPLAY(${tokens[i].content})`;
	return md;
}

const noHtml = parser(plugin, false);
const md = parser(plugin, true);
const main = mainPlugin && parser(mainPlugin, true);

function* spaced([first, ...rest]: string[]): Generator<string> {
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

function check(md: MarkdownIt, template: string, formula: string, expected: string) {
	const source = template.replace('MATH', () => formula);
	const actual = md.render(source);
	assert.equal(actual, plain.render(template).replace('MATH', () => expected), source);
	return { source, actual };
}

test('adjacent comparisons and subscripts do not open HTML tags or consume link destinations', () => {
	for (const source of [
		'$a<b>c$ `</b>`',
		'$a<b> c$ and $a<b>-c$ and $a <b> c$ and $a<b>+c$ and $<x>^2$ and $a^{<t>}$',
		'$<a_n>$, $<E_k>$, $<x_1>$ and $x<y_1>z$ then $a<b>c$ [link](</b>)',
		'$a<bc>d$ and $<xy>$'
	]) {
		assert.equal(rendered.render(source), mathOnly.render(source), source);
	}
	const mixed = '$a<b >c$ and $<x >^2$\n\n<div>$a<bc >d$ and $a<x1\t>b$</div>\n\n$a<b >c$<i>note</i></b>';
	assert.equal(rendered.render(mixed), mathOnly.render('$a<b >c$ and $<x >^2$')
		+ `<div>${mathOnly.renderInline('$a<bc >d$ and $a<x1\t>b$')}</div>\n`
		+ plain.render('$a<b >c$<i>note</i></b>'));
});

test('a slash on a formatting tag does not give its closer to a comparison', () => {
	for (const tag of ['b', 'i', 'a', 's', 'u']) {
		for (const ending of ['>', '/>', ' />', ' class=a/>', ' class=a />', ' class="a"/>', ' hidden/>']) {
			const expr = `a<${tag}>c`;
			for (const template of ['Before MATH', '<div>MATH</div>']) {
				check(md, template.replace('MATH', `<${tag}${ending}MATH</${tag}>`), `$${expr}$`, `INLINE(${expr})`);
			}
		}
	}
});

for (const [open, close, mode] of [
	['$', '$', 'INLINE'], ['$$', '$$', 'DISPLAY'], ['\\(', '\\)', 'INLINE'], ['\\[', '\\]', 'DISPLAY']
]) {
	test(`${open}...${close} preserves TeX at every angle spacing`, t => {
		let formulas = 0;
		let comparisons = 0;
		for (const expr of expressions()) {
			const formula = open + expr + close;
			const expected = noHtml.renderInline(formula);
			assert.equal(expected, `${mode}(${expr})`, formula);
			for (const template of ['Before MATH after', '[<b>MATH</b>](url)', '<div>MATH</div>']) {
				const { source, actual } = check(md, template, formula, expected);
				formulas++;
				if (main && open.startsWith('$')) {
					assert.equal(actual, main.render(source), `main: ${source}`);
					comparisons++;
				}
			}
		}
		t.diagnostic(`${formulas} formulas${comparisons ? `, ${comparisons} comparisons with main` : ''}`);
	});

	test(`${open}...${close} renders inside links, images, lists and formatting`, () => {
		for (const expr of ['a<b>c', 'a<bc>d', '<xy>', 'a<x1>b', '<AbC>+<x>', 'x<y_1>z', '[0,a<b>c)', 'a<b >c', '<x >^2', '<AbC \t >+<x1 >']) {
			const formula = open + expr + close;
			const expected = mathOnly.renderInline(formula);
			for (const template of [
				'Before MATH after', '[<b>MATH</b>](url)', '[<b>MATH</b>][ref]\n\n[ref]: url',
				'> - MATH and `</bc>`', 'MATH ![</xy>]\n\n[</xy>]: image.png',
				'<div><b>MATH</b></div>', '<div><bc>MATH</bc></div>'
			]) {
				check(rendered, template, formula, expected);
			}
		}
	});

	test(`${open}...${close} resumes at the next formula after crossing HTML`, () => {
		for (const boundary of ['<br>', '<!-- note -->', '<code>x</code>', '<em>x</em>', '<b>x</b>']) {
			for (const separator of [' then ', ', ', ' ']) {
				const rejected = `${open}a${boundary}b${close}${separator}`;
				for (const template of [`Before ${rejected}MATH`, `<div>${rejected}MATH</div>`]) {
					check(md, template, `${open}z${close} and ${open}w${close}`, `${mode}(z) and ${mode}(w)`);
				}
			}
		}
	});

	// Main allowed math to cross HTML tags. Use unmodified markdown-it here.
	test(`${open}...${close} cannot cross genuine HTML tags`, t => {
		let controls = 0;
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
		t.diagnostic(`${controls} HTML controls`);
	});
}
