/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import mdIt from 'markdown-it';
import mdk, { type MarkdownKatexOptions } from '@vscode/markdown-it-katex';

const htmlOptions = { enableMathBlockInHtml: true, enableMathInlineInHtml: true, enableLatexDelimiters: true };
const contexts = [(text: string) => text, (text: string) => `<div>${text}</div>`];

function math(md: mdIt, source: string) {
	return md.parse(source, {}).flatMap(t => t.children ?? t)
		.filter(t => t.type === 'math_inline' || t.type === 'math_block' || t.type === 'math_inline_block' || t.type === 'math_inline_bare_block')
		.map(t => [t.type, t.content.trim()]);
}

test('display math respects the first unescaped closing pair on the opening line', () => {
	const md = mdIt().use(mdk);
	const tokens = md.parse('$$x$$ trailing text\n\n$$y$$', {});
	assert.deepEqual(tokens.map(t => t.type), ['paragraph_open', 'inline', 'paragraph_close', 'math_block']);
	assert.deepEqual(tokens[1].children?.map(t => t.content), ['x', ' trailing text']);
	assert.equal(tokens[3].content.trim(), 'y');
	assert.deepEqual(md.parse('$$x$$  \t\n\n$$y$$', {}).map(t => t.map), [[0, 1], [2, 3]]);
	assert.deepEqual(math(md, '$$\\verb|\\$$| + 1\n+ 2\n$$'), [['math_block', '\\verb|\\$$| + 1\n+ 2']]);
	assert.deepEqual(math(md, '$$x$$\n\n$$\ny\n+ z$$ {#eq-1}'), [['math_block', 'x'], ['math_block', 'y\n+ z']]);
	assert.deepEqual(math(md, '$$\n5\\$$$\n\nAfter **text**\n\n$$y$$'), [['math_block', '5\\$'], ['math_block', 'y']]);
	assert.deepEqual(math(md, 'Cost $$5\\$$$ today'), [['math_inline_block', '5\\$']]);
	assert.match(md.render('$$x$$ trailing text'), /^<p><span class="katex-block">.*<\/span> trailing text<\/p>/);
});

test('displays immediately after list prose stay in their item', () => {
	const md = mdIt().use(mdk);
	for (const display of ['$$x$$', '$$\n- x\n+ y\n$$', '$$\n   x\n   $$', '$$x$$\n$$y$$']) {
		const tokens = md.parse(`1. first\n${display}\n\n1. second`, {});
		assert.equal(tokens.filter(t => t.type === 'ordered_list_open').length, 1, display);
		assert.equal(tokens.filter(t => t.type === 'list_item_open').length, 2);
		assert.equal(tokens.find(t => t.type === 'math_block')?.level, 2);
	}
	assert.equal(md.parse('- outer\n  - inner\n  $$x$$\n  - next\n- end', {}).find(t => t.type === 'math_block')?.level, 4);
	assert.equal(md.parse('1. first\n\n$$x$$\n\n2. second', {}).find(t => t.type === 'math_block')?.level, 0);
	assert.deepEqual(math(md, 'Text\n$$\nx\n\n+ y\n$$'), [['math_block', 'x\n\n+ y']]);
	assert.deepEqual(math(md, '1. item\n   $$\n   x\n$$\n2. next\n\nafter'), [['math_block', 'x']]);
	assert.deepEqual(math(md, '> $$\n> x\n$$\n\nafter'), [['math_block', 'x']]);
	assert.match(md.render('- $$\n  x\n\n# heading'), /<h1>heading<\/h1>/);
	assert.match(md.render('- a\n$$x$$\n      $$literal$$\n- b'), /<pre><code>\$\$literal\$\$/);
});

for (const display of ['$$\na = b\n$$', '\\[a = b\\]', '\\[\na = b\n\\]']) {
	test(`list paragraphs end before ${JSON.stringify(display)} and emit each display once`, () => {
		const md = mdIt().use(mdk, { enableLatexDelimiters: true });
		for (const [prefix, indent, next, level] of [
			['1. ', '', '2. ', 2], ['- ', '', '- ', 2], ['> 1. ', '> ', '> 2. ', 3], ['- outer\n  * ', '  ', '  * ', 4]
		] as const) {
			const start = prefix.split('\n').length;
			const end = start + display.split('\n').length;
			for (const adjacent of [false, true]) {
				const source = `${prefix}Compute\n${indent}${display.replaceAll('\n', '\n' + indent)}\n`
					+ (adjacent ? `${indent}\\[c\\]\n` : '') + `${next}Next\n\n# After`;
				const tokens = md.parse(source, {});
				const last = end + Number(adjacent);
				assert.deepEqual(tokens.flatMap(t => t.children ?? t).filter(t => t.tag === 'math').map(t => [t.type, t.content.trim(), t.map, t.level]), [
					['math_block', 'a = b', [start, end], level],
					...(adjacent ? [['math_block', 'c', [end, last], level]] : [])
				], source);
				assert.deepEqual(tokens.filter(t => t.type === 'inline').slice(-3).map(t => [t.content, t.map]), [
					['Compute', [start - 1, start]], ['Next', [last, last + 1]], ['After', [last + 2, last + 3]]
				], source);
			}
		}
	});
}

test('an indented list display accepts an outdented body without consuming the next block', () => {
	const md = mdIt().use(mdk, { enableLatexDelimiters: true });
	for (const [open, close] of [['$$', '$$'], ['\\[', '\\]']]) {
		const source = `- item\n  ${open}\nx\n${close}\npara`;
		const tokens = md.parse(source, {});
		assert.deepEqual(tokens.filter(t => t.tag === 'math').map(t => [t.level, t.map, t.content.trim()]), [[2, [1, 4], 'x']]);
		assert.deepEqual(tokens.filter(t => t.type === 'inline').map(t => t.content), ['item', 'para']);
		assert.deepEqual(math(md, `- outer\n  - inner\n    ${open}\n  x\n  ${close}\n  - next\n- end`), [['math_block', 'x']]);
	}
	const interrupted = md.parse('- item\n  $$\n- sibling\n$$x$$\n\n# After', {});
	assert.equal(interrupted.filter(t => t.type === 'list_item_open').length, 2);
	assert.deepEqual(interrupted.filter(t => t.type === 'inline').map(t => t.content), ['item', 'sibling', 'After']);
	const unfinished = md.parse('- item\n  $$\noutside\n# After', {});
	assert.deepEqual(unfinished.filter(t => t.type === 'inline').map(t => t.content), ['item', 'outside', 'After']);
});

test('lazy blockquote continuations keep the display in the quote and following prose outside', () => {
	const md = mdIt().use(mdk, { enableLatexDelimiters: true });
	const expected = md.render('> $$x$$\n\nafter');
	for (const display of ['> $$\nx\n$$', '> $$\nx\n> $$', '> \\[\nx\n> \\]']) {
		assert.equal(md.render(`${display}\n\nafter`), expected, display);
	}
});

test('programming dollars stay literal without breaking valid math', () => {
	const md = mdIt().use(mdk);
	const table = '| Example |\n| --- |\n| $.getJSON, $.ajax |\n| $("#a") / $("#b") |\n| $( "#a" ) / $( "#b" ) |';
	assert.equal(md.render(table), mdIt().render(table));
	assert.deepEqual(math(md, 'echo $#; echo $#'), []);
	assert.deepEqual(math(md, '$#first, $#second; $(x+1)$, $.5$, $ x $'), [
		['math_inline', '(x+1)'], ['math_inline', '.5'], ['math_inline', 'x']
	]);
	for (const expr of ['("x")', "('x')", '("a","b")', '("a") + b', '.x', '.x^2', '(x)', '.5']) {
		const source = `$${expr}$ and $(y)$`;
		assert.deepEqual(math(md, source), [['math_inline', expr], ['math_inline', '(y)']], source);
	}
	for (const source of ['$x$.foo', '$x$#section', '$x$("note")']) {
		assert.deepEqual(math(md, source), [['math_inline', 'x']], source);
	}
});

test('foreign content stays literal across block and inline boundaries', () => {
	for (const options of [{}, { enableMathBlockInHtml: true, enableMathInlineInHtml: true }]) {
		const md = mdIt({ html: true }).use(mdk, options);
		for (const source of [
			'<svg><text>$x$</text><rect/></svg> $z$',
			'<svg>\n\n$$x$$\n\n</svg>\n\n$z$',
			'<div><math>\n\n$$\nliteral\n\n</math></div>\n\n$z$',
			'<svg><title/><text>$x$</text></svg> $z$',
			'<svg/><math/> $z$',
		]) {
			assert.deepEqual(math(md, source), [['math_inline', 'z']], source);
		}
	}
});

test('comparison lookahead inherits foreign context across split comments and CDATA', () => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		for (const root of ['svg', 'math']) {
			for (const child of ['svg', 'math']) {
				for (const [start, end] of [['<!--', '-->'], ['<![CDATA[', ']]>']]) {
					for (const [tail, paired] of [['$a<b>c$</b>', false], ['<b>$a<b>c$</b>', true], ['[<b>$a<b>c$</b>](url)', true]] as const) {
						const prefix = `<div><${root}>${start}\n\n${end}<${child}></${child}></${root}>`;
						const source = `${prefix} ${tail} then $z$`;
						assert.deepEqual(math(md, source), [...(paired ? [['math_inline', 'a<b>c']] : []), ['math_inline', 'z']], source);
					}
				}
			}
		}
	}
});

// Count visits to one tag instead of timing the parser on CI.
function tagVisits(t: TestContext, md: mdIt, source: string, tag: string, expected: string[]) {
	const classify = t.mock.method(RegExp.prototype, 'test');
	let formulas;
	try {
		formulas = math(md, source);
	} finally {
		classify.mock.restore();
	}
	assert.deepEqual(formulas.map(([, content]) => content), expected);
	return classify.mock.calls.filter(call => call.arguments[0] === tag).length;
}

test('comparison lookahead does not reclassify unchanged ancestors as wrappers accumulate', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const [block, expected] of [
		['<div><svg><!--\n\n--><svg></svg></svg> $a<b>c$</b> then $z$\n\n', ['z']],
		['<div><b><form> $a<b>c$</form></b></aside> then $z$\n\n', ['a<b>c', 'z']]
	] as const) {
		function visits(count: number) {
			return tagVisits(t, md, '<div><x-wrapper>\n\n' + block.repeat(count), 'x-wrapper', Array(count).fill(expected).flat());
		}
		assert.equal(visits(32), visits(4));
	}
});

test('only the last comparison after repeated reference links can own the final anchor', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const gap of [' ', '\n\n']) {
		function visits(count: number) {
			const source = `Before <a href="outer">${'[link][ref] $x<a>y$ '.repeat(count)}${gap}end</a>\n\n[ref]: inner`;
			return tagVisits(t, md, source, 'a', Array(count - 1).fill('x<a>y'));
		}
		const small = visits(8);
		const large = visits(32);
		assert.ok(large <= 6 * small, `4x links: ${small} to ${large} tag visits`);
	}
});

test('reconstructing unclosed formatting across paragraphs scales with input length', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const prefix of ['', '- ', '# ', '> ']) {
		function visits(count: number) {
			const source = Array.from({ length: count }, (_, i) =>
				`${prefix}Use <i id="${i}">a and <code>$b$</code> then $y$\n\n`).join('');
			return tagVisits(t, md, source, 'i', Array(count).fill('y'));
		}
		const small = visits(12);
		const large = visits(48);
		assert.ok(large <= 6 * small, `${prefix}4x paragraphs: ${small} to ${large} tag visits`);
	}
});

test('reconstruction keeps at most three equivalent formatting entries, including their attributes', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const [attributes, expected] of [
		[['id=x class=y', 'class=y id=x', 'ID="x" class=y', 'id=&#120; class=y'], ['x', 'y']],
		[['id=a', 'id=b', 'id=c', 'id=d'], ['y']]
	]) {
		const starts = attributes.map(attrs => `<code ${attrs}>`);
		const source = `First ${starts.join('')}text\n\nThen ${'</code>'.repeat(3)} $x$</code> $y$`;
		assert.deepEqual(math(md, source).map(([, tex]) => tex), expected, source);
	}
	assert.deepEqual(math(md, 'x <code>a\n\n'.repeat(5) + '</code>'.repeat(3) + ' $z$'), []);
});

test('closing inherited formatting inside a generated container resets its saved depth', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const prefix of ['- ', '# ', '> ', '']) {
		assert.deepEqual(math(md, `<b>\n\n${prefix}a</b> <span>x\n\n$z &lt; y$`), [['math_inline', 'z &lt; y']]);
	}
});

test('comparison lookahead forgets replaced and removed ancestors between blocks', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	const replaced = '<div><b>\n\n$a<b>c$</b> then $z$\n\n<div><i>\n\n$a<b>c$</b> then $w$';
	assert.deepEqual(math(md, replaced), [['math_inline', 'a<b>c'], ['math_inline', 'z'], ['math_inline', 'w']]);
	const removed = '<div><b><div> $x<i>y$</i>\n\n</b>\n\n</div> $a<b>c$</b> and $z$';
	assert.deepEqual(math(md, removed), [['math_inline', 'z']]);
});

test('rejecting nested bare environments does not repeatedly scan enclosed lines', () => {
	// Count line-end reads, not wall time: each blank line makes another block opener eligible.
	function reads(depth: number, body: string, suffix: string) {
		const md = mdIt().use(mdk, { enableBareBlocks: true });
		let count = 0;
		md.block.ruler.before('table', 'count_line_reads', (state, start, end, silent) => {
			if (!start && !silent) {
				state.eMarks = new Proxy(state.eMarks, {
					get(target, key, receiver) {
						if (typeof key === 'string' && /^\d+$/.test(key)) {
							count++;
						}
						return Reflect.get(target, key, receiver);
					}
				});
			}
			return false;
		});
		const source = '\\begin{equation}\n\n'.repeat(depth) + body + `\\end{equation}${suffix}\n`.repeat(depth);
		assert.deepEqual(math(md, `${source}\n# After\n\n$z$`), [['math_inline', 'z']]);
		assert.ok(count > 0);
		return count;
	}
	for (const [body, suffix] of [['x\n', ' more'], ['# Heading\n\n', '']]) {
		const small = reads(50, body, suffix);
		const large = reads(200, body, suffix);
		assert.ok(large <= 6 * small, `4x depth: ${small} to ${large} line reads`);
	}
});

test('LaTeX delimiters are opt-in and reuse the existing renderers', () => {
	const plain = mdIt().use(mdk);
	const md = mdIt().use(mdk, { enableLatexDelimiters: true });
	const inline = String.raw`The result is \(x^2\), then \[y\].`;
	assert.equal(plain.render(inline), mdIt().render(inline));
	assert.equal(md.render(inline), plain.render('The result is $x^2$, then $$y$$.'));
	assert.equal(md.render('\\[\nx\n+ y\n\\]'), plain.render('$$\nx\n+ y\n$$'));
	assert.equal(md.render('1. text\n\\[x\\]\n2. more'), plain.render('1. text\n$$x$$\n2. more'));
	const aligned = '\\begin{aligned}\na &= 1 \\\\[4pt]\n- b &= 2\n\\end{aligned}';
	assert.equal(md.render(`\\[\n${aligned}\n\\]`), plain.render(`$$\n${aligned}\n$$`));
	for (const text of [String.raw`\\(x\\)`, String.raw`\( \)`, '\\[x', '\\(x', '`\\(x\\)`', '```\n\\[x\\]\n```']) {
		assert.equal(md.render(text), mdIt().render(text), text);
	}
	assert.deepEqual(math(md, String.raw`\(x\\)y\) then \(z\)`), [['math_inline', 'x\\\\)y'], ['math_inline', 'z']]);
});

test('escaped delimiters obey backslash parity and recover at the next formula', () => {
	const md = mdIt().use(mdk, { enableLatexDelimiters: true });
	for (const [open, close, type] of [
		['$', '$', 'math_inline'], ['$$', '$$', 'math_inline_block'],
		['\\(', '\\)', 'math_inline'], ['\\[', '\\]', 'math_inline_block']
	]) {
		for (let n = 0; n <= 6; n++) {
			const slashes = '\\'.repeat(n);
			const source = `Before ${slashes}${open}x${close}\n\nAfter ${open}z${close}`;
			assert.deepEqual(math(md, source), [...(n % 2 ? [] : [[type, 'x']]), [type, 'z']], source);
			const body = `x${slashes}` + (n % 2 ? `${close}y` : '');
			const escaped = `Before ${open}${body}${close} then ${open}z${close}`;
			assert.deepEqual(math(md, escaped), [[type, body], [type, 'z']], escaped);
		}
	}
});

test('unfinished delimiters cannot cross Markdown blocks, code or link metadata', () => {
	const md = mdIt().use(mdk, { enableLatexDelimiters: true });
	const stock = mdIt();
	for (const [open, close] of [['$', '$'], ['$$', '$$'], ['\\(', '\\)'], ['\\[', '\\]']]) {
		for (const template of ['Before OPENx\n\n# yCLOSE', 'Before OPENx\n\n- yCLOSE', '[x](url "OPEN") yCLOSE',
			'`OPENx` yCLOSE', '    OPENx\n    yCLOSE', '~~~tex\nOPENx\n\nyCLOSE\n~~~']) {
			const source = template.replace('OPEN', () => open).replace('CLOSE', () => close);
			assert.equal(md.render(`${source}\n\n$z$`), stock.render(source) + md.render('$z$'), source);
		}
	}
});

test('empty, restarted and trailing-text bracket displays preserve Markdown boundaries across line endings', () => {
	const md = mdIt().use(mdk, { enableLatexDelimiters: true });
	const stock = mdIt();
	assert.equal(md.render('\\[x \\[y\\]'), md.render('\\[x $$y$$'));
	for (const eol of ['\n', '\r\n', '\r']) {
		for (const display of ['\\[ \\]', '\\[\n \t\n\\]', '\\[\nunclosed']) {
			const source = `${display}\n\n# After`.replaceAll('\n', eol);
			assert.equal(md.render(source), stock.render(source), source);
		}
		assert.equal(md.render(`\\[x${eol}\\[y\\]`), md.render('\\[x\n$$y$$'));
		const trailing = `\\[${eol}x${eol}\\] after`;
		assert.deepEqual(math(md, trailing), [['math_inline_block', 'x']]);
		assert.ok(md.render(trailing).endsWith(' after</p>\n'));
	}
});

test('ASCII identifiers and currency stay literal; non-Latin prose and punctuation can abut math', () => {
	const md = mdIt().use(mdk);
	const stock = mdIt();
	for (const source of ['a$x$b', '2$x$', '$x$2', '_$x$_', 'USD$5.00 and $10.00']) {
		assert.equal(md.render(source), stock.render(source), source);
	}
	for (const source of ['\u4e2d$x$\u6587', '\u0627$x$\u0628', '\u2192$x$\u2190', '\u00a0$x$\u00a0', '$x$\uff01', '$x$\u200b']) {
		assert.deepEqual(math(md, source), [['math_inline', 'x']], source);
	}
});

test('incomplete editor input keeps source maps in range and cannot leak state to the next document', () => {
	const md = mdIt({ html: true, linkify: true }).use(mdk, { ...htmlOptions, enableBareBlocks: true, enableFencedBlocks: true });
	const probe = '[$z$](url) and <span>$x &lt; y$</span>';
	const expected = md.renderInline(probe);
	for (const document of [
		'> - [label $a_b$](url "title")\n>   \\[\n>   x+1\n>   \\]\n\n# End',
		'<div><code title="a > $x$">\n\n$$\nliteral\n</code></div>\n\n$x$',
		'<math><annotation-xml encoding="text/html"><b>$x$</b></annotation-xml></math>',
		'Before\n\\begin{equation}\\begin{split}x&=y\\end{split}\\end{equation} after',
		'~~~~math\nx_1+1\n~~~~\n\n| a | b |\n|---|---|\n| $x$ | `$$` |',
		'<!-- note -->\n\n<svg><title>name</title></svg> *[text][id]*\n\n[id]: url'
	]) {
		for (let i = 0; i <= document.length; i++) {
			const source = document.slice(0, i);
			const lines = source.split('\n').length;
			for (const { map } of md.parse(source, {})) {
				if (map) {
					assert.ok(0 <= map[0] && map[0] < map[1] && map[1] <= lines, `${source}: ${map}`);
				}
			}
			assert.equal(md.renderInline(probe), expected, source);
		}
	}
});

test('inline formatting permits math without consuming markup or code', () => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		const input = 'Mean <font color="#f48fb1"> $x_k = m(u_k)$ nonlinear </font>';
		assert.deepEqual(math(md, input), [['math_inline', 'x_k = m(u_k)']]);
		assert.deepEqual(math(md, '- ' + input), [['math_inline', 'x_k = m(u_k)']]);
		assert.deepEqual(math(md, '<span>$x</span> and $y$'), [['math_inline', 'y']]);
		assert.deepEqual(math(md, '<code><em>$x$</em> $$y$$ \\(z\\)</code> `${a}`'), []);
		assert.deepEqual(math(md, '`<code>` <span>$a<b$</span>'), [['math_inline', 'a<b']]);
		for (const formula of ['P(X<a | Y>b)', 'x<y \\implies z>0', '<x>', 'a<b>c', '0<X>1', 'a<b> c', 'a<b>-c', 'a<b> - c']) {
			assert.deepEqual(math(md, `$${formula}$`), [['math_inline', formula]]);
		}
		assert.deepEqual(math(md, '<b>$a<b>c$</b> then $w$'), [['math_inline', 'a<b>c'], ['math_inline', 'w']]);
		for (const text of ['$x<b>bold</b>y$', '$x<br>y$', '$x<i title="t">y$', '$a<b>c$</b>']) {
			assert.deepEqual(math(md, text), [], text);
		}
	}
});

test('compact comparisons respect the enclosing formatting tag, not the last less-than sign', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const wrap of contexts) {
		for (const [formula, type] of [
			['$a<b>c$', 'math_inline'], ['$$a<b>c$$', 'math_inline_block'],
			['\\(a<b>c\\)', 'math_inline'], ['\\[a<b>c\\]', 'math_inline_block']
		]) {
			const source = wrap(`<b><i>note</i> ${formula}</b>`);
			assert.deepEqual(math(md, source), [[type, 'a<b>c']], source);
		}
		assert.deepEqual(math(md, wrap('<b>$x<y$ and $a<b>c$</b>')), [['math_inline', 'x<y'], ['math_inline', 'a<b>c']]);
		assert.deepEqual(math(md, wrap('<b>done</b> $a<b>c$</b> then $w$')), [['math_inline', 'w']]);
	}
	assert.deepEqual(math(md, '`<b>` $a<b>c$</b>'), []);
});

test('compact comparisons only yield to matching HTML tags', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const wrap of contexts) {
		for (const formula of ['a<b> c', 'a<b>-c']) {
			assert.deepEqual(math(md, wrap(`Before $$${formula}$$ after`)), [['math_inline_block', formula]]);
			assert.deepEqual(math(md, wrap(`$${formula}$<i>note</i></b>`)), []);
		}
		for (const tail of ['<i>note</i></b>', '<!-- note --></B>', '<b>nested</b></b>']) {
			const source = wrap(`$a<b>c$${tail} then $x$`);
			assert.deepEqual(math(md, source), [['math_inline', 'x']], source);
		}
		for (const tail of ['<b>note</b>', '<!-- </b> -->', '<i title="</b>">note</i>']) {
			const source = wrap(`$a<b>c$${tail}`);
			assert.deepEqual(math(md, source), [['math_inline', 'a<b>c']], source);
		}
		assert.deepEqual(math(md, wrap('<b>$a<b>c$<i>note</i></b>')), [['math_inline', 'a<b>c']]);
		assert.deepEqual(math(md, wrap('$$a<b>c$$<i>note</i></b>')), []);
		assert.deepEqual(math(md, wrap('$a<b>c$ and $d<i>e$<em>note</em></i> then $f<b>g$')), [['math_inline', 'a<b>c'], ['math_inline', 'f<b>g']]);
	}
	for (const tail of ['`</b>`', '\\</b>']) {
		assert.deepEqual(math(md, `$a<b>c$ ${tail}`), [['math_inline', 'a<b>c']]);
	}
});

test('HTML tag pairing skips link metadata but sees markup in labels', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const link of ['[link](</b>)', '[link](url "</b>")', '![alt](</b>)', '[`x]`](url "</b>")', '[![alt](</b>)](url)']) {
		assert.deepEqual(math(md, `$a<b>c$ ${link}`), [['math_inline', 'a<b>c']], link);
	}
	assert.deepEqual(math(md, '[$a<b>c$](</b>)'), [['math_inline', 'a<b>c']]);
	assert.deepEqual(math(md, '$a<b>c$ [<i>note</i></b>](url)'), []);
	assert.deepEqual(math(md, '$a<b>c$ [link](</b>'), []);
	assert.deepEqual(math(md, '<div>$a<b>c$ [link](</b>)</div>'), []);
	const shortcut = '$a<b>c$ ![</b>]';
	assert.deepEqual(math(md, shortcut), []);
	assert.equal(md.render(`${shortcut}\n\n[</b>]: image.png`), md.render('$a<b>c$ ![</b>](image.png)'));
	assert.deepEqual(math(md, '$a<b>c$ [</b>]\n\n[</b>]: url'), []);
	assert.deepEqual(md.parse('$a<b>c$</b>', undefined), mdIt({ html: true }).parse('$a<b>c$</b>', undefined));
	assert.match(md.render('$$a<b>c</b>[d$$ note](u) and $$e$$'), /<a href="u">d\$\$ note<\/a> and <span class="katex-block">/);
	for (const hidden of ['[link](url "$$")', '`$$`', '``$$``']) {
		const src = `$a<xy>b$ ${hidden} $$c<b>d$$</b></xy>`;
		assert.equal(md.render(src), mdIt({ html: true }).render(src), hidden);
	}
});

test('multi-character angles yield to real markup', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const wrap of [(s: string) => `Before ${s}`, (s: string) => `<div>${s}</div>`]) {
		for (const tag of ['<br>', '<code>', '<img>', '<span>', '<em>', '<basefont>', '<selectedcontent>', '<custom-tag>', '<xy title="x">']) {
			assert.deepEqual(math(md, wrap(`$a${tag}b$`)), [], tag);
		}
		assert.deepEqual(math(md, wrap('$a<AbC>b$<i>note</i></aBc>')), []);
		assert.deepEqual(math(md, wrap('$a<bc>d$</bcdef>')), [['math_inline', 'a<bc>d']]);
		assert.deepEqual(math(md, wrap('$a<xy>b$ and $c<xy>d$</xy>')), [['math_inline', 'a<xy>b']]);
		assert.deepEqual(math(md, wrap('$a<xy>b<br>c$ then $d<xy>e$</xy>')), [['math_inline', 'd<xy>e']]);
	}
});

test('subscripted angles are TeX, not HTML', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const wrap of contexts) {
		assert.deepEqual(math(md, wrap('$<a_n>$, $<E_k>$ and $<x_1>$')), [
			['math_inline', '<a_n>'], ['math_inline', '<E_k>'], ['math_inline', '<x_1>']
		]);
		assert.deepEqual(math(md, wrap('Before $$x<y_1>z$$ after')), [['math_inline_block', 'x<y_1>z']]);
		assert.deepEqual(math(md, wrap('$x<custom-tag data_count="1">y$')), []);
	}
});

test('single-letter angles in formulas yield to genuine HTML pairs', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const wrap of contexts) {
		for (const formula of ['a <b> c', 'a<b>+c', '<x>^2', 'a^{<t>}', '<x>_i', '<x>+<y>']) {
			const source = wrap(`$${formula}$`);
			assert.deepEqual(math(md, source), [['math_inline', formula]], source);
		}
		assert.deepEqual(math(md, wrap('Before $$<x>^2$$ and \\(a^{<t>}\\)')), [['math_inline_block', '<x>^2'], ['math_inline', 'a^{<t>}']]);
		assert.deepEqual(math(md, wrap('$a <b> c$<i>note</i></b> and $<x>^2$</x>')), []);
		assert.deepEqual(math(md, wrap('<b>$a <b> c$</b> then $a<b>+c$</b>')), [['math_inline', 'a <b> c']]);
	}
});

test('rejected and disabled formulas keep their opening tags for later math', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const wrap of contexts) {
		for (const prefix of [
			'$$a<br>', '$$a<br> ', '$$a</span> and ', '$$ a<br>b $$ then ',
			'$$a<code>$$q$$</code>b$$ then ', '$$a<i title="$$q$$">b</i>c$$ then '
		]) {
			const source = wrap(`Before ${prefix}$$z$$`);
			assert.deepEqual(math(md, source), [['math_inline_block', 'z']], source);
		}
		for (const source of ['Before $$a<br>$$ z $$', 'Before $$ a<br>b $$ then $$ z $$']) {
			assert.deepEqual(math(md, wrap(source)), [['math_inline_block', 'z']], source);
		}
		for (const boundary of ['<br>', '<!-- note -->', '<code>x</code>']) {
			const source = wrap(`$a<b>c${boundary}d$ and $e<b>f$</b>`);
			assert.deepEqual(math(md, source), [['math_inline', 'e<b>f']], source);
		}
		assert.deepEqual(math(md, wrap('$x<b>y$ then $a<b>c<br>d$ and $e<b>f$</b>')), [['math_inline', 'x<b>y'], ['math_inline', 'e<b>f']]);
		assert.deepEqual(math(md, wrap('$a<b>c<i>d$</i> and $e<b>f$</b>')), [['math_inline', 'e<b>f']]);
		assert.deepEqual(math(md, wrap('Before $$a<b>c<br>d$$ and $$e<b>f$$</b>')), [['math_inline_block', 'e<b>f']]);
	}
	assert.deepEqual(math(md, '<p>$$a<br>b$$</p><p>$$ z $$, and $$w$$</p>'), [
		['math_inline_block', 'z'], ['math_inline_block', 'w']
	]);
	assert.deepEqual(math(md, '<div>$a<b>c<br>d$\n\n$e<b>f$</b>\n\n</div>'), [['math_inline', 'e<b>f']]);
	const inline = mdIt({ html: true }).use(mdk, { enableMathInlineInHtml: true });
	assert.deepEqual(math(inline, '<div>$$a<b>c$$ and $e<b>f$</b></div>\n'.repeat(2)), [['math_inline', 'e<b>f'], ['math_inline', 'e<b>f']]);
	const display = mdIt({ html: true }).use(mdk, { enableMathBlockInHtml: true });
	assert.deepEqual(math(display, '<div>$a<b>c$ and $$e<b>f$$</b></div>'), [['math_inline_block', 'e<b>f']]);
});

test('compact comparisons respect enclosing tags across blank lines', () => {
	for (const options of [{}, { enableMathInlineInHtml: true }, { enableMathBlockInHtml: true }, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		const source = '<div><b>\n\n$a<b>c$<i>note</i></b>\n\n</div>';
		assert.deepEqual(math(md, source), [['math_inline', 'a<b>c']]);
		assert.deepEqual(math(md, `${source}\n\n<!-- note -->`), [['math_inline', 'a<b>c']]);
		assert.deepEqual(math(md, 'Before <b>\n\n$a<b>c$<i>note</i></b> after'), [['math_inline', 'a<b>c']]);
		assert.deepEqual(math(md, 'Before <b>\n\n$a<b> -c$<i>note</i></b> after'), [['math_inline', 'a<b> -c']]);
		assert.deepEqual(math(md, 'Before <B class="bold">\n\n$$a<b>c$$</B> after'), [['math_inline_block', 'a<b>c']]);
		assert.deepEqual(math(md, 'Before <b>done</b>\n\n$a<b>c$<i>note</i></b> after'), []);
	}
	const md = mdIt({ html: true }).use(mdk, { enableLatexDelimiters: true });
	assert.deepEqual(math(md, 'Before <i>\n\n\\(x<y>z\\) and \\(a<i>c\\)</i> after'), [['math_inline', 'x<y>z'], ['math_inline', 'a<i>c']]);
	const raw = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const text of ['Some<b> bold text', 'Some<b>-text']) {
		assert.deepEqual(math(raw, `<div>${text}\n\n$a<b>c$</b>\n\n</div>`), [['math_inline', 'a<b>c']]);
		assert.deepEqual(math(raw, `<div>$x$ ${text} $y$\n\n$a<b> -c$</b>\n\n</div>`), [
			['math_inline', 'x'], ['math_inline', 'y'], ['math_inline', 'a<b> -c']
		]);
	}
});

test('HTML math decodes character references once without unescaping TeX', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	const inline = String.raw`\{a\} &lt; b \text{A \& B}`;
	const display = String.raw`\begin{aligned}a&amp;=b\\c&amp;=d\end{aligned}`;
	const source = `<div>$${inline}$ and $$${display}$$</div>`;
	const expected = String.raw`$\{a\} < b \text{A \& B}$ and $$\begin{aligned}a&=b\\c&=d\end{aligned}$$`;
	assert.equal(md.render(source), `<div>${md.renderInline(expected)}</div>`);
	assert.deepEqual(math(md, '<p>\\(a &#60; b\\) and \\[c &#x3E; d\\]</p>'), [['math_inline', 'a < b'], ['math_inline_block', 'c > d']]);
	assert.deepEqual(math(md, '<div>$a &amp;lt; b$</div>'), [['math_inline', 'a &lt; b']]);
	assert.deepEqual(math(md, 'Mean <span>$a &lt; b$</span> then $a &lt; b$'), [['math_inline', 'a < b'], ['math_inline', 'a &lt; b']]);
	assert.deepEqual(math(md, '<div>\n\n$$\na &lt; b\n$$\n\n</div>'), [['math_block', 'a < b']]);
});

test('Markdown math decodes entities across blank lines independently of raw HTML math options', () => {
	for (const options of [{}, { enableMathInlineInHtml: true }, { enableMathBlockInHtml: true }, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		for (const [formula, type] of [['$a &lt; b$', 'math_inline'], ['$$\na &#60; b\n$$', 'math_block']]) {
			const source = `<div>\n\n${formula}\n\n</div>`;
			assert.deepEqual(math(md, source), [[type, 'a < b']]);
			assert.deepEqual(math(md, `${source}\n\n<!-- note -->`), [[type, 'a < b']]);
		}
	}
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	assert.deepEqual(math(md, 'Before <span>\n\n\\(a &lt; b\\)\n\n</span> after'), [['math_inline', 'a &lt; b']]);
	assert.deepEqual(math(md, '<span>\n\n\\(a &lt b\\)\n\n</span>'), [['math_inline', 'a < b']]);
	assert.deepEqual(math(md, 'Before <b>\n\n\\(a &lt b\\)\n\n</b> after'), [['math_inline', 'a < b']]);
	assert.deepEqual(math(md, '<div>\n\n$a &lt; b$\n\n</div>\n\n$x &lt; y$'), [['math_inline', 'a < b'], ['math_inline', 'x &lt; y']]);
});

test('implicit end tags restore the enclosing HTML context, then ordinary Markdown', () => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		const source = '<section><ul><li>one<li>two</ul>\n\n$a &lt; b$\n\n</section>';
		assert.deepEqual(math(md, `${source}\n\n$\\text{\\&lt;}$\n\n$$a &lt; b$$`), [
			['math_inline', 'a < b'], ['math_inline', '\\text{\\&lt;}'], ['math_block', 'a &lt; b']
		]);
		assert.deepEqual(math(md, '<div><div><p>text</div></aside>\n\n$a &lt; b$\n\n</div>\n\n$x &lt; y$'), [
			['math_inline', 'a < b'], ['math_inline', 'x &lt; y']
		]);
		assert.deepEqual(math(md, '<p>one<p>two</p>\n\n$\\text{\\&lt;}$\n\n$$a &lt; b$$'), [
			['math_inline', '\\text{\\&lt;}'], ['math_block', 'a &lt; b']
		]);
		assert.deepEqual(math(md, 'Before <p><button><div>text</div></button>$a &lt; b$</p> $x &lt; y$'), [
			['math_inline', 'a < b'], ['math_inline', 'x &lt; y']
		]);
	}
});

test('plaintext consumes the remaining input, including apparent end tags', () => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, { ...options, enableFencedBlocks: true, enableBareBlocks: true });
		const source = '$before$\n\n<div><PlAiNtExT>$x$</plaintext> $y$</div>\n\n$z$\n\n$$w$$\n\n```math\nq\n```\n\n\\begin{equation}r\\end{equation}';
		assert.deepEqual(math(md, source), [['math_inline', 'before']]);
		assert.equal(md.render(source).match(/class="katex"/g)?.length, 1);
		assert.deepEqual(math(md, '`<plaintext>` and $z$'), [['math_inline', 'z']]);
		assert.deepEqual(math(md, '<div><svg><plaintext/></svg></div>\n\n$z$'), [['math_inline', 'z']]);
	}
});

test('comments split by Markdown blocks end before subsequent math and headings', () => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, { ...options, enableBareBlocks: true });
		for (const body of ['$x$', '$$', '\\begin{equation}']) {
			const source = `<div>\n<!-- comment\n\n${body}\n\n-->\n\n</div>\n\n# After\n\n$y$`;
			assert.deepEqual(math(md, source), [['math_inline', 'y']], body);
			assert.match(md.render(source), /-->[\s\S]*<\/div>\n<h1>After<\/h1>/);
		}
		const sameLine = '<div>\n<!--\n\n$x$ --> **after** $y$\n\n</div>';
		assert.match(md.render(sameLine), /\$x\$ --> <strong>after<\/strong> <span class="katex">/);
		const alternate = '<div>\n<!-- comment\n\n$$\n\n--!>\n\n</div>\n\n# After\n\n$y$';
		assert.match(md.render(alternate), /--!>[\s\S]*<h1>After<\/h1>\s*<p><span class="katex">/);
		assert.deepEqual(math(md, '<!--\n\n$x$\n\n-->\n\n$y$'), [['math_inline', 'y']]);
		assert.deepEqual(math(md, '`<!--` $x$ `-->` and $y$'), [['math_inline', 'x'], ['math_inline', 'y']]);
	}
});

test('protected content retains Markdown escapes, entities and HTML boundaries', () => {
	const plain = mdIt({ html: true });
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		for (const text of ['before <code>$a &amp; b$</code>', '<code>$a \\* b$</code>', '<code>\\(x\\)</code>', '<code>$a*b$ c*</code>']) {
			assert.equal(md.render(text), plain.render(text));
		}
		assert.deepEqual(math(md, '$x$ <code>$a*b$ c*</code> $y$'), [['math_inline', 'x'], ['math_inline', 'y']]);
		for (const prefix of ['Before *foo*', 'Before <svg> *foo* </svg>']) {
			const source = `${prefix} <code>$a*b$ c*</code>`;
			assert.equal(md.render(source), plain.render(source), source);
		}
		for (const separator of ['\n', '\n\n']) {
			const displays = `<div><code>\n\n$$x$$${separator}$$y$$\n\n</code></div>`;
			assert.ok(md.render(displays).includes('$$x$$' + separator + '$$y$$'));
		}
		const quoted = '> <div><code>\n>\n> $$x$$\n>\n> </code></div>';
		assert.match(md.render(quoted), /<code>\s*\$\$x\$\$/);
		const closing = '<div><code>\n\n$$\nx\n$$ </code></div>\n\n$y$';
		assert.match(md.render(closing), /\$\$ <\/code><\/div>/);
		assert.deepEqual(math(md, closing), [['math_inline', 'y']]);
	}
});

test('bare equations in code leave the closing tag and following math intact', () => {
	const plain = mdIt({ html: true });
	const md = mdIt({ html: true }).use(mdk, { enableBareBlocks: true });
	const literal = '<code>literal\n\\begin{equation}\nx\n\\end{equation}</code>';
	assert.equal(md.render(literal + '\n\n$y$'), plain.render(literal) + md.render('$y$'));
});

test('bare equations cannot consume Markdown past protected HTML', () => {
	const plain = mdIt({ html: true });
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, { ...options, enableBareBlocks: true });
		const source = '<code>\n\n\\begin{equation}\n</code>\n\n# After\n\n- item';
		assert.equal(md.render(source + '\n\n$y$'), plain.render(source) + md.render('$y$'));
		const split = '<div><pre>\n\n\\begin{equation}</pre></div>\n\n# After\n\n\\end{equation}';
		assert.equal(md.render(split), plain.render(split));
		const equation = '\\begin{equation}\n\\text{</code>}\n\\end{equation}';
		assert.deepEqual(math(md, `<code>example</code>\n\n${equation}`), [['math_block', equation]]);
	}
});

test('unmatched displays in protected HTML do not consume later Markdown blocks', () => {
	const plain = mdIt({ html: true });
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		const source = '<div><code>\n\n$$\nliteral\n\n</code></div>\n\n# heading';
		assert.equal(md.render(source), plain.render(source));
		assert.equal(md.render(`${source}\n\n$$y$$`), plain.render(source) + md.render('$$y$$'));
		assert.deepEqual(math(md, '<code>example</code> and `<code>`\n\n$$\n\\text{</code>}\n$$'), [['math_block', '\\text{</code>}']]);
	}
});

test('only live HTML in a link label can protect a later display', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const link of ['[<span>literal](url)', '[<code>literal</code>](url)', '[`<code>`](url)', '[\\<code>literal](url)',
		'![<code>literal](image)', '[![<code>literal](image)](url)', '[label](<code>)', '[label](url "<code>")',
		'[label][id]\n\n[id]: url "<code>"']) {
		const source = `${link}\n\n$$\nx\n$$\n\n# After\n\n$z$`;
		assert.deepEqual(math(md, source), [['math_block', 'x'], ['math_inline', 'z']], source);
	}
});

for (const opener of ['\\[', '\\begin{equation}', '$$']) {
	test(`HTML in inline and reference link labels protects an unmatched ${opener} without swallowing blocks`, () => {
		const stock = mdIt({ html: true });
		const failures: string[] = [];
		for (const enableBareBlocks of [false, true]) {
			const md = mdIt({ html: true }).use(mdk, { ...htmlOptions, enableBareBlocks });
			for (const label of ['<code>literal', '*<code>literal*', '<textarea>literal']) {
				const tag = label.includes('<code>') ? 'code' : 'textarea';
				for (const [suffix, definition] of [['(url)', ''], ['[ref]', '[ref]: url\n\n'], ['[]', `[${label}]: url\n\n`], ['', `[${label}]: url\n\n`]]) {
					const source = `${definition}[${label}]${suffix}\n\n${opener}\nliteral\n</${tag}>\n\n# Heading\n\n- item\n\n> quote\n\n$z$`;
					const expected = stock.render(source.replace('$z$', 'PROBE')).replace('PROBE', () => md.renderInline('$z$'));
					const maps = (parser: mdIt) => parser.parse(source, {}).map(t => [t.type, t.map]);
					if (!isDeepStrictEqual(maps(md), maps(stock)) || md.render(source) !== expected) {
						failures.push(source);
					}
				}
			}
		}
		assert.equal(failures.length, 0, failures[0]);
	});
}

test('protected closing tags can put the final angle on the next line', () => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, { ...options, enableBareBlocks: true });
		for (const [tag, opener] of [['code', '$$'], ['pre', '\\begin{equation}'], ['textarea', '$$']]) {
			const source = `<div><${tag}>\n\n${opener}\nliteral\n\n</${tag}\n></div>\n\n# heading\n\n$y$`;
			const html = md.render(source);
			assert.ok(html.includes(`</${tag}\n></div>`), tag);
			assert.match(html, /<h1>heading<\/h1>\s*<p><span class="katex">/);
		}
	}
});

test('successive protected displays and split closing tags release following Markdown exactly once', () => {
	const md = mdIt({ html: true }).use(mdk, { ...htmlOptions, enableBareBlocks: true });
	for (const body of ['$$x$$\n\n$$y$$\n\n$$\ntext\n</code>', '$$text</code>',
		'\\begin{equation}x\n</code\n>\\end{equation}', '\\begin{equation}x\n</code\n>\n\\end{equation}\n',
		'\\begin{equation}x\n</code>\n\\end{equation}\n', '\\[text</code>']) {
		const source = `<div><code>\n\n${body}</div>\n\n# After\n\n$z$`;
		assert.deepEqual(math(md, source), [['math_inline', 'z']], source);
		assert.equal(md.render(source).match(/<h1>After<\/h1>/g)?.length, 1, source);
	}
});

test('silent paragraph probes leave protected displays in source order', () => {
	const md = mdIt({ html: true }).use(mdk, { ...htmlOptions, enableBareBlocks: true });
	const ordinary = '<div><code>\n\nordinary\n</code\n></div>\n\n# After';
	assert.equal(md.render(ordinary), mdIt({ html: true }).render(ordinary));
	for (const opener of ['$$', '\\[', '\\begin{equation}']) {
		for (const separator of ['\n', '\n\n', '\n\nmore\n\n']) {
			const src = `<div><code>\n\nprose\n${opener}\nliteral${separator}</code\n></div>\n\n# After\n\n$y$`;
			const html = md.render(src);
			assert.deepEqual(html.match(/prose|literal|<\/code\n>|<h1>After<\/h1>|class="katex"/g),
				['prose', 'literal', '</code\n>', '<h1>After</h1>', 'class="katex"'], src);
		}
	}
});

test('a closed HTML element in prose does not block a display containing TeX tag text', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	const tokens = md.parse('Before *<span>intro</span>*\n$$\n\\text{</code>}\n$$\n# After', {});
	assert.deepEqual(tokens.filter(t => t.map).map(t => [t.type, t.map]), [
		['paragraph_open', [0, 1]], ['inline', [0, 1]], ['math_block', [1, 4]], ['heading_open', [4, 5]], ['inline', [4, 5]]
	]);
	assert.equal(tokens.find(t => t.type === 'math_block')?.content, '\\text{</code>}\n');
});

test('Markdown containers restore outer tags without losing nested or reconstructed formatting', () => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		const probe = String.raw`$\text{\&amp;lt;}$`;
		const outside = ['math_inline', String.raw`\text{\&amp;lt;}`];
		const inside = ['math_inline', String.raw`\text{\&lt;}`];
		const nested = `<div>outer\n\n> <div>inner\n>\n> ${probe}\n\n${probe}\n\n</div>\n\n${probe}`;
		assert.deepEqual(math(md, nested), [inside, inside, outside]);
		assert.deepEqual(math(md, `- <div>one\n\n  ${probe}\n- ${probe}\n\n${probe}`), [inside, outside, outside]);
		assert.deepEqual(math(md, `> <div><em><b>one\n\n${probe}</b> ${probe}</em> ${probe}`), [inside, inside, outside]);
		assert.deepEqual(math(md, `> <div><code>one\n\n$x$</code> ${probe}`), [outside]);
		assert.deepEqual(math(md, `> <div><textarea>one\n\n</textarea> ${probe}</div> ${probe}`), [inside, outside]);
	}
});

test('Markdown container ends close local pre elements, not outer or raw text protection', () => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		for (const text of ['> <pre>literal\n\n$x$', '- <pre>literal\n- $x$', '> > <pre>literal\n>\n> $x$']) {
			assert.deepEqual(math(md, text), [['math_inline', 'x']], text);
		}
		assert.deepEqual(math(md, '> <pre>literal\n\n$$x$$'), [['math_block', 'x']]);
		assert.deepEqual(math(md, '> <pre><code>literal\n\nbody</code> and $x$'), [['math_inline', 'x']]);
		assert.deepEqual(math(md, '<div><pre>\n\n> literal\n\n$x$\n\n</pre></div>\n\n$y$'), [['math_inline', 'y']]);
		for (const tag of ['code', 'textarea']) {
			assert.deepEqual(math(md, `> <${tag}>literal\n\n$x$\n\n</${tag}>\n\n$y$`), [['math_inline', 'y']]);
		}
	}
});

test('stateful inline plugins see literal references once in order and never see accepted TeX', () => {
	const calls: string[] = [];
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, { ...options, enableBareBlocks: true });
		md.inline.ruler.before('link', 'number_reference', (state, silent) => {
			if (!state.src.startsWith('[^', state.pos) || state.src[state.pos + 3] !== ']') {
				return false;
			}
			if (!silent) {
				calls.push(state.src[state.pos + 2]);
				state.push('text', '', 0).content = `ref-${++state.env.references}`;
			}
			state.pos += 4;
			return true;
		});
		const source = 'Run <code>make</code> for $x$.[^1]\n\n<div><code>\n\n$$[^1]$$\n\n$y$</code> [^1]';
		const output = md.render(source, { references: 0 });
		assert.deepEqual(output.match(/ref-\d+/g), ['ref-1', 'ref-2', 'ref-3']);
		assert.match(output, /\$\$ref-2\$\$\n\n<p>\$y\$<\/code> ref-3/);

		function check(input: string, expected: string, count: number) {
			calls.length = 0;
			const env = { references: 0 };
			const tokens = md.parse(input, env).flatMap(t => t.children ?? t);
			assert.equal(calls.join(''), expected, input);
			assert.equal(env.references, expected.length, input);
			assert.equal(tokens.filter(t => t.tag === 'math').length, count, input);
			assert.deepEqual(tokens.filter(t => t.type === 'text').map(t => t.content).join('').match(/ref-\d+/g),
				Array.from(expected, (_, i) => `ref-${i + 1}`), input);
		}
		const formulas = ['$[^b] &lt; y$', '$$[^b] &lt; y$$', '\n\\begin{equation}[^b] &lt; y\\end{equation}'];
		if ('enableLatexDelimiters' in options) {
			formulas.push('\\([^b] &lt; y\\)', '\\[[^b] &lt; y\\]');
		}
		for (const tag of ['', 'span', 'svg', 'math', 'code']) {
			for (const format of ['', '*bold* ', '**bold** ', '~~strike~~ ', '*unmatched ', '_em_ ']) {
				const literal = tag === 'code' || ((tag === 'svg' || tag === 'math') && (!format || format === '*unmatched '));
				for (const formula of formulas) {
					const body = format + formula;
					const text = tag ? `<${tag}>${body}</${tag}>` : body;
					check(`Before [^a] ${text} [^c]`, literal ? 'abc' : 'ac', literal ? 0 : 1);
				}
			}
		}
		check('Before *bold* $[^b]$ and <span>&amp;</span> [^c]', 'c', 1);
		check('Before <span>*bold* $[^a] &lt; y$ $[^b]$</span> [^c]', 'c', 2);
		check('Before <svg> *unmatched $[^a]$ [^b] **exit** $[^c]$ </svg> [^d]', 'abd', 1);
		check('Before <math> *$[^a]$* [^b] </math> <code>$[^c]$</code> [^d]', 'bcd', 1);
		check('Before <svg> [*x $[^a]$*](url) [^b] </svg>', 'b', 1);
		for (const gap of [' ', '\n\n']) {
			check(`Before <a href="outer">[^a] [link](inner) $x<a>y$${gap}end</a> [^b] $[^c]$`, 'ab', 1);
		}
	}
});

test('only quotes starting an HTML attribute value protect its contents', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const attribute of [`title=it's`, `data-"name=value`, `title=a="b`]) {
		assert.deepEqual(math(md, `<div ${attribute}>literal</div>\n\n$x$`), [['math_inline', 'x']]);
	}
	assert.deepEqual(math(md, `<div title = 'a > $x$'> $y$</div>`), [['math_inline', 'y']]);
	assert.deepEqual(math(md, `<div title=\n\n"a > $x$"> $y$</div>\n\n$z$`), [['math_inline', 'y'], ['math_inline', 'z']]);
	assert.deepEqual(math(md, `<div>\n  <span 1 title=\n\n"a > $x$"> $y$</span></div>`), [['math_inline', 'y']]);
});

test('inequalities in raw HTML preserve the formula and following math', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	const text = '$x<y + z$ and $w$';
	assert.equal(md.render(`<p>${text}</p>`), `<p>${md.renderInline(text)}</p>`);
	assert.deepEqual(math(md, '<div>$$x\n<code + z$$\n$w$</div>'), [['math_inline_block', 'x\n<code + z'], ['math_inline', 'w']]);
	assert.deepEqual(math(md, '<div>$x<y + z$ if $n=1$ and $y>z$</div>'), [['math_inline', 'x<y + z'], ['math_inline', 'n=1'], ['math_inline', 'y>z']]);
	for (const [open, close, type] of [
		['$', '$', 'math_inline'], ['$$', '$$', 'math_inline_block'],
		['\\(', '\\)', 'math_inline'], ['\\[', '\\]', 'math_inline_block']
	]) {
		for (const formula of ['x<y + z', 'a<b>c', 'x<y^2>z', 'x<a+b>z', 'a<b\\leq{}c>d', 'x<y \\land y>z', 'P(X<a | Y>b)', 'a<b/c', 'a<b and n=1', 'x\n<y + z', 'a<b \\land n=1 \\land y>z']) {
			const source = `<div>${open}${formula}${close}<em>$w$</em></div>`;
			assert.deepEqual(math(md, source), [[type, formula], ['math_inline', 'w']], source);
		}
	}
});

test('HTML boundaries still separate math and protect literal text around inequalities', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const boundary of ['<br/>', '<b>bold</b>', '<input disabled>', '<span hidden title="> $attr$">', '<!-- $comment$ -->']) {
		assert.deepEqual(math(md, `<div>$x${boundary}y$ then $w$</div>`), [['math_inline', 'w']], boundary);
	}
	assert.deepEqual(math(md, '<div>$x<i>y$</i> then $w$</div>'), [['math_inline', 'w']]);
	const code = '<div><code>$x<y + z$</code> $w$</div>';
	assert.equal(md.render(code), `<div><code>$x<y + z$</code> ${md.renderInline('$w$')}</div>`);
	const split = '<div>$x<y + z$\n\n# Heading\n\n$w$\n\n</div>';
	assert.deepEqual(math(md, split), [['math_inline', 'x<y + z'], ['math_inline', 'w']]);
	assert.match(md.render(split), /<h1>Heading<\/h1>/);
});

test('comparisons at the end of an HTML block leave the next paragraph intact', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	const paragraph = '**Bold** and $z$';
	for (const comparison of ['x<y', 'x <y', 'x<y in this case', 'a<b and n=1', 'a <b and n=1']) {
		const block = `<details>\nShow if ${comparison}`;
		assert.equal(md.render(`${block}\n\n${paragraph}`), `${block}\n${md.render(paragraph)}`);
		assert.deepEqual(math(md, `${block}\n\nn=1 and $z$`), [['math_inline', 'z']]);
	}
	const split = `<div hidden\n\ntitle="a > $x$"> ${paragraph}</div>`;
	assert.deepEqual(math(md, split), [['math_inline', 'z']]);
	assert.match(md.render(split), /<strong>Bold<\/strong>/);
});

test('raw attributes before assignments stay outside math', () => {
	const md = mdIt({ html: true }).use(mdk, { enableMathInlineInHtml: true });
	for (const attrs of [
		'1 title="$attr$"', '@click title="a > $attr$"', '[disabled] title="a < b $attr$"',
		'foo$ title="$attr$"', `1 title=it's data-x="$attr$"`
	]) {
		const start = `<div><span ${attrs}>`;
		assert.equal(md.render(`${start}$y$</span></div>`), `${start}${md.renderInline('$y$')}</span></div>`);
	}
});

test('raw dotted element names and boolean attributes keep math out of opening tags', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const [name, attrs] of [['x.foo-bar', 'title="$attr$"'], ['span', 'data-$x$'], ['a', 'hidden data-$$x$$'], ['x.foo-bar', '@bind-$x$'], ['span', 'data-\\(x\\)']]) {
		const start = `<div><${name} ${attrs}>`;
		const end = `</${name}></div>`;
		assert.equal(md.render(`${start}$y$${end}`), `${start}${md.renderInline('$y$')}${end}`);
	}
	assert.equal(md.render('<div><span data-$x$>literal</span> $y$</div>'), `<div><span data-$x$>literal</span> ${md.renderInline('$y$')}</div>`);
	assert.deepEqual(math(md, '<div><span data-$x>literal$</span> $y$</div>'), [['math_inline', 'y']]);
	assert.deepEqual(math(md, '<div>$x<y - z>w$ and $x<y + z$ then $y>z$</div>'), [['math_inline', 'x<y - z>w'], ['math_inline', 'x<y + z'], ['math_inline', 'y>z']]);
	assert.deepEqual(math(md, '<div>$x<y + z$ and $u$ if $y>z$</div>'), [['math_inline', 'x<y + z'], ['math_inline', 'u'], ['math_inline', 'y>z']]);
});

test('nested protected tags can split across blank lines', () => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		for (const attrs of ['', ' @once', ' [disabled]', '\n  hidden']) {
			for (const prefix of ['', '\n', 'text ']) {
				const source = `<div>${prefix}<code${attrs}\n\nclass="sample">$x$</code></div>`;
				assert.deepEqual(math(md, source), [], source);
			}
		}
		for (const tag of ['code', 'pre', 'script', 'style', 'textarea']) {
			const nested = `<div>\n  <${tag}\n\ntitle="> $attr$">$x$</${tag}></div>`;
			assert.deepEqual(math(md, `${nested}\n\n$z$`), [['math_inline', 'z']], tag);
		}
	}
});

test('unfinished raw tags protect attributes across blocks independently of the HTML math switches', () => {
	const plain = mdIt({ html: true });
	for (const options of [{}, { enableMathInlineInHtml: true }, { enableMathBlockInHtml: true }, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		for (const source of [
			'<div title="label\n\n$x$">text</div>', "<div title='label\n\n$x$\n\n$y$'>text</div>",
			'<div title="a > b\n\n$x$">text</div>',
			'<div title="label\n\n**bold** $x$">text</div>',
			'<div hidden\n\ntitle="label\n\n$x$">text</div>',
			'<div title=\n\n$x$>text</div>', '<div\n\ntitle="$x$">text</div>',
			'<div><span title="one\n\n$x$">text</span></div>', '<div title="label\n\n$x$',
		]) {
			assert.equal(md.render(source), plain.render(source), source);
		}
		for (const value of ['$x$', '$$x$$', 'a\n\n$b$\n\nc']) {
			const source = `<div title="label\n\n${value}\n\n">text</div>\n\n$z$`;
			assert.deepEqual(math(md, source), [['math_inline', 'z']], source);
		}
		assert.deepEqual(math(md, '<div>ordinary text\n\n$x$\n\n</div>'), [['math_inline', 'x']]);
		for (const tag of ['<div id=x', '<div hidden']) {
			const source = `${tag}\n\n**bold** and $y$ or $y=2$`;
			assert.equal(md.render(source), `${tag}\n${md.render('**bold** and $y$ or $y=2$')}`, tag);
		}
	}
});

test('split HTML attributes preserve Markdown escapes and entities', () => {
	const plain = mdIt({ html: true });
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		for (const attribute of ['title="a &amp; b &#60; c"', 'title="\\* \\&amp; $attr$"']) {
			const source = `<div>\n<code\n\n${attribute}>$x$</code></div>`;
			assert.equal(md.render(`${source}\n\n$y$`), plain.render(source) + md.render('$y$'), attribute);
		}
	}
});

test('raw boolean attributes keep math inside protected elements literal', () => {
	const md = mdIt({ html: true }).use(mdk, { enableMathInlineInHtml: true });
	const source = '<div><code 1>$x$</code> $y$</div>';
	assert.equal(md.render(source), `<div><code 1>$x$</code> ${md.renderInline('$y$')}</div>`);
	for (const tag of ['code', 'pre', 'script', 'style', 'textarea']) {
		const html = `<div><${tag} hidden @once 1 title="> $attr$">$x$</${tag}> $y$</div>`;
		assert.deepEqual(math(md, html), [['math_inline', 'y']], tag);
	}
	assert.deepEqual(math(md, '<div>$x<code + z$ and $w$</div>'), [['math_inline', 'x<code + z'], ['math_inline', 'w']]);
});

test('math in raw HTML keeps one source-mapped block per original block', () => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	const source = '<div>\n<p>before $x$ and $$y$$ after</p>\n</div>\n\n<p>$z$</p>';
	const tokens = md.parse(source, {});
	assert.deepEqual(tokens.filter(token => token.type === 'html_block').map(token => token.map), [[0, 3], [4, 5]]);
	assert.deepEqual(tokens.filter(token => token.type === 'html_inline').map(token => token.content), [
		' and ', ' after</p>\n</div>\n', '</p>'
	]);
	assert.deepEqual(md.parse('> <p>before $x$', {}).map(token => token.type), [
		'blockquote_open', 'html_block', 'math_inline', 'blockquote_close'
	]);
});

test('raw HTML math is limited to text and each option is independent', () => {
	const parser = (options: MarkdownKatexOptions) => mdIt({ html: true }).use(mdk, options);
	const md = parser(htmlOptions);
	const source = '<p>$x$ $$y$$ \\(z\\) \\[w\\]</p>';
	assert.deepEqual(math(parser({}), source), []);
	assert.deepEqual(math(parser({ enableMathBlockInHtml: true }), source), [['math_inline_block', 'y']]);
	assert.deepEqual(math(parser({ enableMathInlineInHtml: true }), source), [['math_inline', 'x']]);
	assert.deepEqual(math(md, source), [['math_inline', 'x'], ['math_inline_block', 'y'], ['math_inline', 'z'], ['math_inline_block', 'w']]);
	assert.match(md.render('<p>$$x$$</p>'), /^<p><span class="katex-block">.*<\/span><\/p>/);
	for (const literal of [
		'<p>It costs $5 today and $10</p>', '<p>\\$x$</p>', '<p>$.get, $.ajax</p>',
		'<p>$x</p><p>y$</p>', '<div><i title="> $x$">none</i></div>',
		'<!-- $x$ -->', '<!DOCTYPE html SYSTEM "$x$">', '<?data $x$?>', '<![CDATA[$x$]]>',
		'<div><code title="</code> $x$">literal</code></div>',
		'<div><code><code>$x$</code><!-- </code> -->$y$</code></div>',
		'<pre><span>$$x$$</span></pre>', '<script>if (a < b) { $x$ }</script>',
		'<style>$x$</style>', '<textarea>\\(x\\)</textarea>'
	]) {
		assert.equal(md.render(literal), mdIt({ html: true }).render(literal), literal);
	}
	assert.deepEqual(math(md, '<p>$a < b$ then $x$</p>'), [['math_inline', 'a < b'], ['math_inline', 'x']]);
	for (const comment of ['<!-->', '<!--->']) {
		assert.deepEqual(math(md, `${comment}\n\n<p>$x$</p>\n\n$y$`), [['math_inline', 'x'], ['math_inline', 'y']]);
	}
	assert.deepEqual(math(md, '<div><!--!> $x$ --!> $y$</div>'), [['math_inline', 'y']]);
	const split = '<div><code>\n\n<span>\n$x$\n</span>\n\n$y$\n\n$$z$$\n\n</code></div>\n\n<p>$w$</p>';
	assert.deepEqual(math(md, split), [['math_inline', 'w']]);
	assert.deepEqual(math(md, '<p>$x$</p>'), [['math_inline', 'x']]);
});
