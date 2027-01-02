/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import MarkdownIt from 'markdown-it';
import plugin from '@vscode/markdown-it-katex';
import { mainPlugin, markFormulas } from './compatibility.mts';

const options = { enableMathInlineInHtml: true, enableMathBlockInHtml: true, enableLatexDelimiters: true };
const plain = new MarkdownIt({ html: true });
const mathOnly = new MarkdownIt().use(plugin, options);
const rendered = new MarkdownIt({ html: true }).use(plugin, options);

const noHtml = markFormulas(new MarkdownIt().use(plugin, options));
const md = markFormulas(new MarkdownIt({ html: true }).use(plugin, options));
const main = mainPlugin && markFormulas(new MarkdownIt({ html: true }).use(mainPlugin, options));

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
	for (const operand of ['b', 'x', 'bc', 'AbC', 'x1', 'y_1', 'x-y', 'x-2', 'x1-y2-z']) {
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

test('hidden or already paired closers cannot claim comparisons in earlier paragraphs', () => {
	for (const after of ['`</b>`', '[literal](</b>)', '[literal](url "</b>")', '![</b>](img)', '\\</b>',
		'<!-- </b> -->', '<code></b></code>', 'another <b>bold</b>', '```\n</b>\n```', '<script>foo</b></script>', '<svg>  \n</b>']) {
		check(md, `Before MATH\n\n${after}`, '$a<b>c$', 'INLINE(a<b>c)');
	}
});

test('a real matching end tag in a later paragraph retains the nearest opening formatting tag', () => {
	for (const after of ['still bold</b> after', '</b> after', '[end</B>](url)', '<div></b></div>',
		'<div>end</b/></div>', '<div>end</b title=">"></div>',
		'<svg> *x* </b>', '<svg> `x` </b>', '<svg> ![x](img) </b>', '<svg> text  \n</b>']) {
		const source = `Before $a<b>c$<i>note</i>\n\n${after}`;
		assert.equal(md.render(source), plain.render(source));
	}
	const repeated = 'Before $a<b>c$\n\n'.repeat(200);
	const result = md.render(`${repeated}end</b>`);
	assert.equal(result.match(/INLINE\(a<b>c\)/g)?.length, 199);
	assert.ok(result.endsWith('<p>Before $a<b>c$</p>\n<p>end</b></p>\n'));
});

test('local and later formatting pairs agree on ownership and respect scope markers', () => {
	const local = '$a<b>c$\n\n$x<b>y$</b>\n\nend</b>';
	assert.equal(md.render(local), plain.render(local));
	const foreign = '<svg>$a<b>c$<i>$x<b>y$</i></b>';
	assert.equal(md.render(`${foreign}\n\nend </u>`), md.render(foreign) + plain.render('end </u>'));
	for (const template of ['MATH\n\n$x<b>y<i>z$\n\nend</i></b>', 'a|b\n---|---\nMATH|</b>',
		'MATH\n\n<template></b></template>', 'Before <b>real\n\nMATH\n\nend</b>']) {
		check(md, template, '$a<b>c$', 'INLINE(a<b>c)');
	}
});

test('only rendered links release an outer anchor before a comparison', () => {
	const start = 'Before <a href="outer">';
	const references = '\n\n[ref]: inner';
	const links = ['[link](inner)', '[**link**](inner)', '[link][ref]', '[ref][]', '[ref]', '<https://example.com>',
		'<me@example.com>', '[outer [link](inner)](dest)', '[![pic](img)](inner)', '[<a href="raw">link](inner)'];
	for (const gap of [' ', '\n\n']) {
		for (const link of links) {
			for (const prefix of [start, `${start}<b>`, `${start}<span>`, `${start}\n\n`]) {
				const source = `${prefix}${link} $x<a>y$${gap}end</a>${references}`;
				assert.equal(md.render(source), plain.render(source), source);
			}
			check(md, `${start}${link} MATH${references}`, '$x<a>y$', 'INLINE(x<a>y)');
		}
		for (const other of ['![alt [link](dest)](img)', '`[link](dest)`', '\\[link](dest)', '[link][missing]',
			'[link](unfinished', '[link](dest) <a href="new">', '![<https://example.com>](img)']) {
			check(md, `${start}${other} MATH${gap}end</a>`, '$x<a>y$', 'INLINE(x<a>y)');
		}
		const source = `${start}\n\n[ref]\n\n$x<a>y$${gap}end</a>${references}`;
		assert.equal(md.render(source), plain.render(source), source);
		for (const template of ['MATH [link](inner)', 'MATH <me@example.com>', '[MATH](inner)', 'MATH\n\n[ref]\n\ntext',
			'MATH [link](inner) $z<a>w$', 'MATH <a href="inner">link</a>']) {
			check(md, `Before ${template}${gap}end</a>${references}`, '$x<a>y$', 'INLINE(x<a>y)');
		}
		check(md, `Before MATH [link](inner)${gap}end</b>`, '$x<b>y$', '$x<b>y$');
	}
	const inLabel = 'Before [$x<a>y$ end</a>](inner)';
	assert.equal(md.render(inLabel), plain.render(inLabel));
	const disabled = markFormulas(new MarkdownIt({ html: true }).disable(['link', 'autolink']).use(plugin));
	for (const link of ['[link](inner)', '<https://example.com>']) {
		const template = `${start}${link} MATH end</a>`;
		assert.equal(disabled.render(template.replace('MATH', '$x<a>y$')), disabled.render(template).replace('MATH', 'INLINE(x<a>y)'));
	}
});

test('raw HTML and Markdown share the nearest visible formatting opener across blocks', () => {
	for (const [open, close] of [['$', '$'], ['$$', '$$'], ['\\(', '\\)'], ['\\[', '\\]']]) {
		const raw = `<div>${open}x<b>y${close}</div>`;
		const source = `${raw}\n\nend</b>`;
		assert.equal(md.render(source), plain.render(source));
		check(md, `MATH\n\n${source}`, '$a<b>c$', 'INLINE(a<b>c)');
		const hidden = `${raw}\n\n\`</b>\``;
		assert.equal(md.render(hidden), md.render(raw + '\n\n') + plain.render('`</b>`'));
	}
	const disabled = markFormulas(new MarkdownIt({ html: true }).use(plugin));
	check(disabled, 'MATH\n\n<div>$x<b>y$</div>\n\nend</b>', '$a<b>c$', 'INLINE(a<b>c)');
});

test('a rejected dollar closer cannot consume Markdown or the next spaced formula', () => {
	for (const [delimiter, mode] of [['$', 'INLINE'], ['$$', 'DISPLAY']]) {
		const rejected = `${delimiter} a<br>b ${delimiter}`;
		const formula = `${delimiter} z ${delimiter}`;
		for (const template of [
			`Before ${rejected} then MATH`, `<div>${rejected}, MATH</div>`,
			`[${rejected}](url) then MATH`, `[${rejected} then MATH](url)`,
			`Before ${rejected} [text](url) MATH`, `Before ${rejected} **then** MATH`,
			`Before ${rejected} then [MATH](url)`
		]) {
			check(md, template, formula, `${mode}( z )`);
		}
		for (const tail of ['`$`', '[text]($)', '`$$`']) {
			const source = `[${rejected}](url) then ${tail}`;
			assert.equal(md.render(source), plain.render(source), source);
		}
	}
	for (const boundary of ['<br>', '<!-- note -->', '<em>x</em>', '<code>$q$</code>', '<code>$$q$$</code>',
		'<i title="$q$">b</i>', '<i title="$$q$$">b</i>']) {
		for (const separator of [' then ', ', ', ' ']) {
			const rejected = `$ a${boundary}b $${separator}`;
			for (const template of [`Before ${rejected}MATH`, `<div>${rejected}MATH</div>`]) {
				check(md, template, '$ z $ and $ w $', 'INLINE( z ) and INLINE( w )');
			}
		}
	}
	for (const template of ['Before $ a<b>c $ then MATH</b>', 'Before $ a<b>c $ then MATH\n\nend</b>']) {
		check(md, template, '$ z $', 'INLINE( z )');
	}
	for (const prefix of ['$ a<br> ', '$5<br>now ', '$5 <em>today</em>, ', '$a<br>b$ then ']) {
		for (const template of [`Before ${prefix}MATH after`, `<div>${prefix}MATH after</div>`]) {
			check(md, template, '$ x + y $', 'INLINE( x + y )');
			check(md, template, '$ x + y $ and $ w $', 'INLINE( x + y ) and INLINE( w )');
			check(md, template, '$ \\sqrt[3]{x} $ and $ [0,1] $', 'INLINE( \\sqrt[3]{x} ) and INLINE( [0,1] )');
		}
	}
	for (const template of ['Before $ a<br>b $ then MATH', '<div>$ a<br>b $ then MATH</div>']) {
		check(md, template, '$$q$$ and $ x $ and $ y $', 'DISPLAY(q) and INLINE( x ) and INLINE( y )');
		for (const tag of ['em', 'b']) {
			check(md, template, `$ x $ and <${tag}>$ y $</${tag}>`, `INLINE( x ) and <${tag}>INLINE( y )</${tag}>`);
		}
	}
	check(md, 'Before $a<br>b$ then [MATH](url)', '$ z $ and $ w $', 'INLINE( z ) and INLINE( w )');
	for (const tail of ['and `$`', 'and [price]($)', 'and $5']) {
		check(md, `Before $ a<br>b $ then MATH ${tail}`, '$ x $', 'INLINE( x )');
	}
	check(md, 'Before $ a<br>b $ then MATH', '$ a<b>c $ and $ z $', 'INLINE( a<b>c ) and INLINE( z )');
	check(md, 'Before $ a<br>b $ then MATH', '$ x $ and [$ y $](url)', 'INLINE( x ) and <a href="url">INLINE( y )</a>');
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
		for (const expr of ['a<b>c', 'a<bc>d', '<xy>', 'a<x1>b', 'a<x-y>b', 'a<x-2y>b', 'a<x-y_1>b', '<AbC>+<x>', 'x<y_1>z', '[0,a<b>c)', 'a<b >c', '<x >^2', '<AbC \t >+<x1 >']) {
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
				[`<x-y${gap}>`, '</X-Y>'], [`<x-2${gap}>`, '<i>child</i></x-2>'],
				[`<x-y${gap}/>`], [`<x-y hidden${gap}>`], [`<x-widget${gap}>`],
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
