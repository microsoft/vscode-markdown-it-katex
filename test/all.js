/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const path = require('path');
const tape = require('tape');
const testLoad = require('markdown-it-testgen').load;
const mdk = require('@vscode/markdown-it-katex');
const mdIt = require('markdown-it');

tape('ESM and CommonJS expose the same callable plugin', async t => {
	const { default: plugin } = await import('@vscode/markdown-it-katex');
	t.equal(plugin, mdk);
	t.equal(mdk.default, mdk);
	t.match(mdIt().use(plugin).render('$a$'), /class="katex"/);
});

/**
 * @param {string} fixturePath
 * @param {mdIt} md
 */
function runTest(fixturePath, md) {
	testLoad(fixturePath, (/** @type {{ fixtures: any[]; }} */ data) => {
		data.fixtures.forEach((fixture) => {

			// generic test definition code using tape
			tape(fixture.header, (t) => {
				t.plan(1);

				// Replace nbps with actual space
				const expected = normalizeWithStub(fixture.second.text).normalize().replaceAll('\u00A0', ' ');
				const actual = normalizeWithStub(md.render(fixture.first.text)).normalize().replaceAll('\u00A0', ' ');

				t.equals(actual, expected);
			});
		});
	});
}

/**
 * Replace differences between OS (Linux vs Windows) with stubs as we are not testing those specific 
 * values for these tests.
 * 
 * @param {string} text
 */
function normalizeWithStub(text) {
	// ex: style="height:1.6667em;..." => style=""
	text = text.replaceAll(/style=\".*?\"/g, "style=\"\"");

	// ex: rowspacing="0.1600em" => rowspacing="1.0em"
	text = text.replaceAll(/=\"\d+\.?\d*em\"/g, "=\"1.0em\"");

	// ex: <svg...></svg> => <svg></svg>
	text = text.replaceAll(/<svg[\s\S]*?><\/svg>/gm, "<svg></svg>");
	return text;
}


runTest(path.join(__dirname, 'fixtures', 'default.txt'), mdIt({ html: true }).use(mdk,));

runTest(path.join(__dirname, 'fixtures', 'bare.txt'), mdIt().use(mdk, { enableBareBlocks: true }));

runTest(path.join(__dirname, 'fixtures', 'math-in-html.txt'), mdIt({ html: true }).use(mdk, { enableMathBlockInHtml: true, enableMathInlineInHtml: true }));

runTest(path.join(__dirname, 'fixtures', 'fence.txt'), mdIt({ html: true }).use(mdk, { enableFencedBlocks: true }));

function math(md, source) {
	return md.parse(source, {}).flatMap(t => t.children ?? t)
		.filter(t => t.type === 'math_inline' || t.type === 'math_block' || t.type === 'math_inline_block')
		.map(t => [t.type, t.content.trim()]);
}

tape('display math respects the first unescaped closing pair on the opening line', t => {
	const md = mdIt().use(mdk);
	const tokens = md.parse('$$x$$ trailing text\n\n$$y$$', {});
	t.deepEqual(tokens.map(t => t.type), ['paragraph_open', 'inline', 'paragraph_close', 'math_block']);
	t.deepEqual(tokens[1].children.map(t => t.content), ['x', ' trailing text']);
	t.equal(tokens[3].content.trim(), 'y');
	t.deepEqual(md.parse('$$x$$  \t\n\n$$y$$', {}).map(t => t.map), [[0, 1], [2, 3]]);
	t.deepEqual(math(md, '$$\\verb|\\$$| + 1\n+ 2\n$$'), [['math_block', '\\verb|\\$$| + 1\n+ 2']]);
	t.deepEqual(math(md, '$$x$$\n\n$$\ny\n+ z$$ {#eq-1}'), [['math_block', 'x'], ['math_block', 'y\n+ z']]);
	t.deepEqual(math(md, '$$\n5\\$$$\n\nAfter **text**\n\n$$y$$'), [['math_block', '5\\$'], ['math_block', 'y']]);
	t.deepEqual(math(md, 'Cost $$5\\$$$ today'), [['math_inline_block', '5\\$']]);
	t.match(md.render('$$x$$ trailing text'), /^<p><span class="katex-block">.*<\/span> trailing text<\/p>/);
	t.end();
});

tape('displays immediately after list prose stay in their item', t => {
	const md = mdIt().use(mdk);
	for (const display of ['$$x$$', '$$\n- x\n+ y\n$$', '$$\n   x\n   $$', '$$x$$\n$$y$$']) {
		const tokens = md.parse(`1. first\n${display}\n\n1. second`, {});
		t.equal(tokens.filter(t => t.type === 'ordered_list_open').length, 1, display);
		t.equal(tokens.filter(t => t.type === 'list_item_open').length, 2);
		t.equal(tokens.find(t => t.type === 'math_block').level, 2);
	}
	t.equal(md.parse('- outer\n  - inner\n  $$x$$\n  - next\n- end', {}).find(t => t.type === 'math_block').level, 4);
	t.equal(md.parse('1. first\n\n$$x$$\n\n2. second', {}).find(t => t.type === 'math_block').level, 0);
	t.deepEqual(math(md, 'Text\n$$\nx\n\n+ y\n$$'), [['math_block', 'x\n\n+ y']]);
	t.deepEqual(math(md, '1. item\n   $$\n   x\n$$\n2. next\n\nafter'), [['math_block', 'x']]);
	t.deepEqual(math(md, '> $$\n> x\n$$\n\nafter'), [['math_block', 'x']]);
	t.match(md.render('- $$\n  x\n\n# heading'), /<h1>heading<\/h1>/);
	t.match(md.render('- a\n$$x$$\n      $$literal$$\n- b'), /<pre><code>\$\$literal\$\$/);
	t.end();
});

tape('lazy blockquote continuations keep the display in the quote and following prose outside', t => {
	const md = mdIt().use(mdk, { enableLatexDelimiters: true });
	const expected = md.render('> $$x$$\n\nafter');
	for (const display of ['> $$\nx\n$$', '> $$\nx\n> $$', '> \\[\nx\n> \\]']) {
		t.equal(md.render(`${display}\n\nafter`), expected, display);
	}
	t.end();
});

tape('programming dollars stay literal without breaking valid math', t => {
	const md = mdIt().use(mdk);
	const table = '| Example |\n| --- |\n| $.getJSON, $.ajax |\n| $("#a") / $("#b") |\n| $( "#a" ) / $( "#b" ) |';
	t.equal(md.render(table), mdIt().render(table));
	t.deepEqual(math(md, 'echo $#; echo $#'), []);
	t.deepEqual(math(md, '$#first, $#second; $(x+1)$, $.5$, $ x $'), [
		['math_inline', '(x+1)'], ['math_inline', '.5'], ['math_inline', 'x']
	]);
	for (const expr of ['("x")', "('x')", '("a","b")', '("a") + b', '.x', '.x^2', '(x)', '.5']) {
		const source = `$${expr}$ and $(y)$`;
		t.deepEqual(math(md, source), [['math_inline', expr], ['math_inline', '(y)']], source);
	}
	for (const source of ['$x$.foo', '$x$#section', '$x$("note")']) {
		t.deepEqual(math(md, source), [['math_inline', 'x']], source);
	}
	t.end();
});

tape('foreign content stays literal across block and inline boundaries', t => {
	for (const options of [{}, { enableMathBlockInHtml: true, enableMathInlineInHtml: true }]) {
		const md = mdIt({ html: true }).use(mdk, options);
		for (const source of [
			'<svg><text>$x$</text><rect/></svg> $z$',
			'<svg>\n\n$$x$$\n\n</svg>\n\n$z$',
			'<div><math>\n\n$$\nliteral\n\n</math></div>\n\n$z$',
			'<svg><title/><text>$x$</text></svg> $z$',
			'<svg/><math/> $z$',
		]) {
			t.deepEqual(math(md, source), [['math_inline', 'z']], source);
		}
	}
	t.end();
});

tape('LaTeX delimiters are opt-in and reuse the existing renderers', t => {
	const plain = mdIt().use(mdk);
	const md = mdIt().use(mdk, { enableLatexDelimiters: true });
	const inline = String.raw`The result is \(x^2\), then \[y\].`;
	t.equal(plain.render(inline), mdIt().render(inline));
	t.equal(md.render(inline), plain.render('The result is $x^2$, then $$y$$.'));
	t.equal(md.render('\\[\nx\n+ y\n\\]'), plain.render('$$\nx\n+ y\n$$'));
	t.equal(md.render('1. text\n\\[x\\]\n2. more'), plain.render('1. text\n$$x$$\n2. more'));
	const aligned = '\\begin{aligned}\na &= 1 \\\\[4pt]\n- b &= 2\n\\end{aligned}';
	t.equal(md.render(`\\[\n${aligned}\n\\]`), plain.render(`$$\n${aligned}\n$$`));
	for (const text of [String.raw`\\(x\\)`, String.raw`\( \)`, '\\[x', '\\(x', '`\\(x\\)`', '```\n\\[x\\]\n```']) {
		t.equal(md.render(text), mdIt().render(text), text);
	}
	t.deepEqual(math(md, String.raw`\(x\\)y\) then \(z\)`), [['math_inline', 'x\\\\)y'], ['math_inline', 'z']]);
	t.end();
});

const htmlOptions = { enableMathBlockInHtml: true, enableMathInlineInHtml: true, enableLatexDelimiters: true };

tape('inline formatting permits math without consuming markup or code', t => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		const input = 'Mean <font color="#f48fb1"> $x_k = m(u_k)$ nonlinear </font>';
		t.deepEqual(math(md, input), [['math_inline', 'x_k = m(u_k)']]);
		t.deepEqual(math(md, '- ' + input), [['math_inline', 'x_k = m(u_k)']]);
		t.deepEqual(math(md, '<span>$x</span> and $y$'), [['math_inline', 'y']]);
		t.deepEqual(math(md, '<code><em>$x$</em> $$y$$ \\(z\\)</code> `${a}`'), []);
		t.deepEqual(math(md, '`<code>` <span>$a<b$</span>'), [['math_inline', 'a<b']]);
		for (const formula of ['P(X<a | Y>b)', 'x<y \\implies z>0', '<x>', 'a<b>c', '0<X>1', 'a<b> c', 'a<b>-c', 'a<b> - c']) {
			t.deepEqual(math(md, `$${formula}$`), [['math_inline', formula]]);
		}
		t.deepEqual(math(md, '<b>$a<b>c$</b> then $w$'), [['math_inline', 'a<b>c'], ['math_inline', 'w']]);
		for (const text of ['$x<b>bold</b>y$', '$x<br>y$', '$x<i title="t">y$', '$a<b>c$</b>']) {
			t.deepEqual(math(md, text), [], text);
		}
	}
	t.end();
});

tape('compact comparisons respect the enclosing formatting tag, not the last less-than sign', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const wrap of [text => text, text => `<div>${text}</div>`]) {
		for (const [formula, type] of [
			['$a<b>c$', 'math_inline'], ['$$a<b>c$$', 'math_inline_block'],
			['\\(a<b>c\\)', 'math_inline'], ['\\[a<b>c\\]', 'math_inline_block']
		]) {
			const source = wrap(`<b><i>note</i> ${formula}</b>`);
			t.deepEqual(math(md, source), [[type, 'a<b>c']], source);
		}
		t.deepEqual(math(md, wrap('<b>$x<y$ and $a<b>c$</b>')), [['math_inline', 'x<y'], ['math_inline', 'a<b>c']]);
		t.deepEqual(math(md, wrap('<b>done</b> $a<b>c$</b> then $w$')), [['math_inline', 'w']]);
	}
	t.deepEqual(math(md, '`<b>` $a<b>c$</b>'), []);
	t.end();
});

tape('compact comparisons only yield to matching HTML tags', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const wrap of [text => text, text => `<div>${text}</div>`]) {
		for (const formula of ['a<b> c', 'a<b>-c']) {
			t.deepEqual(math(md, wrap(`Before $$${formula}$$ after`)), [['math_inline_block', formula]]);
			t.deepEqual(math(md, wrap(`$${formula}$<i>note</i></b>`)), []);
		}
		for (const tail of ['<i>note</i></b>', '<!-- note --></B>', '<b>nested</b></b>']) {
			const source = wrap(`$a<b>c$${tail} then $x$`);
			t.deepEqual(math(md, source), [['math_inline', 'x']], source);
		}
		for (const tail of ['<b>note</b>', '<!-- </b> -->', '<i title="</b>">note</i>']) {
			const source = wrap(`$a<b>c$${tail}`);
			t.deepEqual(math(md, source), [['math_inline', 'a<b>c']], source);
		}
		t.deepEqual(math(md, wrap('<b>$a<b>c$<i>note</i></b>')), [['math_inline', 'a<b>c']]);
		t.deepEqual(math(md, wrap('$$a<b>c$$<i>note</i></b>')), []);
		t.deepEqual(math(md, wrap('$a<b>c$ and $d<i>e$<em>note</em></i> then $f<b>g$')), [['math_inline', 'a<b>c'], ['math_inline', 'f<b>g']]);
	}
	for (const tail of ['`</b>`', '\\</b>']) {
		t.deepEqual(math(md, `$a<b>c$ ${tail}`), [['math_inline', 'a<b>c']]);
	}
	t.end();
});

tape('HTML tag pairing skips link metadata but sees markup in labels', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const link of ['[link](</b>)', '[link](url "</b>")', '![alt](</b>)', '[`x]`](url "</b>")', '[![alt](</b>)](url)']) {
		t.deepEqual(math(md, `$a<b>c$ ${link}`), [['math_inline', 'a<b>c']], link);
	}
	t.deepEqual(math(md, '[$a<b>c$](</b>)'), [['math_inline', 'a<b>c']]);
	t.deepEqual(math(md, '$a<b>c$ [<i>note</i></b>](url)'), []);
	t.deepEqual(math(md, '$a<b>c$ [link](</b>'), []);
	t.deepEqual(math(md, '<div>$a<b>c$ [link](</b>)</div>'), []);
	const shortcut = '$a<b>c$ ![</b>]';
	t.deepEqual(math(md, shortcut), []);
	t.equal(md.render(`${shortcut}\n\n[</b>]: image.png`), md.render('$a<b>c$ ![</b>](image.png)'));
	t.deepEqual(math(md, '$a<b>c$ [</b>]\n\n[</b>]: url'), []);
	t.deepEqual(md.parse('$a<b>c$</b>'), mdIt({ html: true }).parse('$a<b>c$</b>'));
	t.match(md.render('$$a<b>c</b>[d$$ note](u) and $$e$$'), /<a href="u">d\$\$ note<\/a> and <span class="katex-block">/);
	for (const hidden of ['[link](url "$$")', '`$$`', '``$$``']) {
		const src = `$a<xy>b$ ${hidden} $$c<b>d$$</b></xy>`;
		t.equal(md.render(src), mdIt({ html: true }).render(src), hidden);
	}
	t.end();
});

tape('angle formulas preserve Markdown and HTML around them', t => {
	const plain = mdIt({ html: true });
	const mathOnly = mdIt().use(mdk, htmlOptions);
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const [open, close] of [['$', '$'], ['$$', '$$'], ['\\(', '\\)'], ['\\[', '\\]']]) {
		for (const expr of ['a<b>c', 'a<bc>d', '<xy>', 'a<x1>b', '<AbC>+<x>', 'x<y_1>z', '[0,a<b>c)', 'a<b >c', '<x >^2', '<AbC \t >+<x1 >']) {
			const formula = open + expr + close;
			const expected = mathOnly.renderInline(formula);
			for (const template of [
				'Before MATH after', '[<b>MATH</b>](url)', '[<b>MATH</b>][ref]\n\n[ref]: url',
				'> - MATH and `</bc>`', 'MATH ![</xy>]\n\n[</xy>]: image.png',
				'<div><b>MATH</b></div>', '<div><bc>MATH</bc></div>'
			]) {
				const source = template.replace('MATH', () => formula);
				t.equal(md.render(source), plain.render(template).replace('MATH', () => expected), source);
			}
		}
	}
	t.end();
});

tape('multi-character angles yield to real markup', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const wrap of [s => `Before ${s}`, s => `<div>${s}</div>`]) {
		for (const tag of ['<br>', '<code>', '<img>', '<span>', '<em>', '<basefont>', '<selectedcontent>', '<custom-tag>', '<xy title="x">']) {
			t.deepEqual(math(md, wrap(`$a${tag}b$`)), [], tag);
		}
		t.deepEqual(math(md, wrap('$a<AbC>b$<i>note</i></aBc>')), []);
		t.deepEqual(math(md, wrap('$a<bc>d$</bcdef>')), [['math_inline', 'a<bc>d']]);
		t.deepEqual(math(md, wrap('$a<xy>b$ and $c<xy>d$</xy>')), [['math_inline', 'a<xy>b']]);
		t.deepEqual(math(md, wrap('$a<xy>b<br>c$ then $d<xy>e$</xy>')), [['math_inline', 'd<xy>e']]);
	}
	t.end();
});

tape('subscripted angles are TeX, not HTML', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const wrap of [text => text, text => `<div>${text}</div>`]) {
		t.deepEqual(math(md, wrap('$<a_n>$, $<E_k>$ and $<x_1>$')), [
			['math_inline', '<a_n>'], ['math_inline', '<E_k>'], ['math_inline', '<x_1>']
		]);
		t.deepEqual(math(md, wrap('Before $$x<y_1>z$$ after')), [['math_inline_block', 'x<y_1>z']]);
		t.deepEqual(math(md, wrap('$x<custom-tag data_count="1">y$')), []);
	}
	t.end();
});

tape('single-letter angles in formulas yield to genuine HTML pairs', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const wrap of [text => text, text => `<div>${text}</div>`]) {
		for (const formula of ['a <b> c', 'a<b>+c', '<x>^2', 'a^{<t>}', '<x>_i', '<x>+<y>']) {
			const source = wrap(`$${formula}$`);
			t.deepEqual(math(md, source), [['math_inline', formula]], source);
		}
		t.deepEqual(math(md, wrap('Before $$<x>^2$$ and \\(a^{<t>}\\)')), [['math_inline_block', '<x>^2'], ['math_inline', 'a^{<t>}']]);
		t.deepEqual(math(md, wrap('$a <b> c$<i>note</i></b> and $<x>^2$</x>')), []);
		t.deepEqual(math(md, wrap('<b>$a <b> c$</b> then $a<b>+c$</b>')), [['math_inline', 'a <b> c']]);
	}
	t.end();
});

tape('rejected and disabled formulas keep their opening tags for later math', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const wrap of [text => text, text => `<div>${text}</div>`]) {
		for (const boundary of ['<br>', '<!-- note -->', '<code>x</code>']) {
			const source = wrap(`$a<b>c${boundary}d$ and $e<b>f$</b>`);
			t.deepEqual(math(md, source), [['math_inline', 'e<b>f']], source);
		}
		t.deepEqual(math(md, wrap('$x<b>y$ then $a<b>c<br>d$ and $e<b>f$</b>')), [['math_inline', 'x<b>y'], ['math_inline', 'e<b>f']]);
		t.deepEqual(math(md, wrap('$a<b>c<i>d$</i> and $e<b>f$</b>')), [['math_inline', 'e<b>f']]);
		t.deepEqual(math(md, wrap('Before $$a<b>c<br>d$$ and $$e<b>f$$</b>')), [['math_inline_block', 'e<b>f']]);
	}
	t.deepEqual(math(md, '<div>$a<b>c<br>d$\n\n$e<b>f$</b>\n\n</div>'), [['math_inline', 'e<b>f']]);
	const inline = mdIt({ html: true }).use(mdk, { enableMathInlineInHtml: true });
	t.deepEqual(math(inline, '<div>$$a<b>c$$ and $e<b>f$</b></div>\n'.repeat(2)), [['math_inline', 'e<b>f'], ['math_inline', 'e<b>f']]);
	const display = mdIt({ html: true }).use(mdk, { enableMathBlockInHtml: true });
	t.deepEqual(math(display, '<div>$a<b>c$ and $$e<b>f$$</b></div>'), [['math_inline_block', 'e<b>f']]);
	t.end();
});

tape('compact comparisons respect enclosing tags across blank lines', t => {
	for (const options of [{}, { enableMathInlineInHtml: true }, { enableMathBlockInHtml: true }, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		const source = '<div><b>\n\n$a<b>c$<i>note</i></b>\n\n</div>';
		t.deepEqual(math(md, source), [['math_inline', 'a<b>c']]);
		t.deepEqual(math(md, `${source}\n\n<!-- note -->`), [['math_inline', 'a<b>c']]);
		t.deepEqual(math(md, 'Before <b>\n\n$a<b>c$<i>note</i></b> after'), [['math_inline', 'a<b>c']]);
		t.deepEqual(math(md, 'Before <b>\n\n$a<b> -c$<i>note</i></b> after'), [['math_inline', 'a<b> -c']]);
		t.deepEqual(math(md, 'Before <B class="bold">\n\n$$a<b>c$$</B> after'), [['math_inline_block', 'a<b>c']]);
		t.deepEqual(math(md, 'Before <b>done</b>\n\n$a<b>c$<i>note</i></b> after'), []);
	}
	const md = mdIt({ html: true }).use(mdk, { enableLatexDelimiters: true });
	t.deepEqual(math(md, 'Before <i>\n\n\\(x<y>z\\) and \\(a<i>c\\)</i> after'), [['math_inline', 'x<y>z'], ['math_inline', 'a<i>c']]);
	const raw = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const text of ['Some<b> bold text', 'Some<b>-text']) {
		t.deepEqual(math(raw, `<div>${text}\n\n$a<b>c$</b>\n\n</div>`), [['math_inline', 'a<b>c']]);
		t.deepEqual(math(raw, `<div>$x$ ${text} $y$\n\n$a<b> -c$</b>\n\n</div>`), [
			['math_inline', 'x'], ['math_inline', 'y'], ['math_inline', 'a<b> -c']
		]);
	}
	t.end();
});

tape('HTML math decodes character references once without unescaping TeX', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	const inline = String.raw`\{a\} &lt; b \text{A \& B}`;
	const display = String.raw`\begin{aligned}a&amp;=b\\c&amp;=d\end{aligned}`;
	const source = `<div>$${inline}$ and $$${display}$$</div>`;
	const expected = String.raw`$\{a\} < b \text{A \& B}$ and $$\begin{aligned}a&=b\\c&=d\end{aligned}$$`;
	t.equal(md.render(source), `<div>${md.renderInline(expected)}</div>`);
	t.deepEqual(math(md, '<p>\\(a &#60; b\\) and \\[c &#x3E; d\\]</p>'), [['math_inline', 'a < b'], ['math_inline_block', 'c > d']]);
	t.deepEqual(math(md, '<div>$a &amp;lt; b$</div>'), [['math_inline', 'a &lt; b']]);
	t.deepEqual(math(md, 'Mean <span>$a &lt; b$</span> then $a &lt; b$'), [['math_inline', 'a < b'], ['math_inline', 'a &lt; b']]);
	t.deepEqual(math(md, '<div>\n\n$$\na &lt; b\n$$\n\n</div>'), [['math_block', 'a < b']]);
	t.end();
});

tape('Markdown math decodes entities across blank lines independently of raw HTML math options', t => {
	for (const options of [{}, { enableMathInlineInHtml: true }, { enableMathBlockInHtml: true }, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		for (const [formula, type] of [['$a &lt; b$', 'math_inline'], ['$$\na &#60; b\n$$', 'math_block']]) {
			const source = `<div>\n\n${formula}\n\n</div>`;
			t.deepEqual(math(md, source), [[type, 'a < b']]);
			t.deepEqual(math(md, `${source}\n\n<!-- note -->`), [[type, 'a < b']]);
		}
	}
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	t.deepEqual(math(md, 'Before <span>\n\n\\(a &lt; b\\)\n\n</span> after'), [['math_inline', 'a < b']]);
	t.deepEqual(math(md, '<div>\n\n$a &lt; b$\n\n</div>\n\n$x &lt; y$'), [['math_inline', 'a < b'], ['math_inline', 'x &lt; y']]);
	t.end();
});

tape('implicit end tags restore the enclosing HTML context, then ordinary Markdown', t => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		const source = '<section><ul><li>one<li>two</ul>\n\n$a &lt; b$\n\n</section>';
		t.deepEqual(math(md, `${source}\n\n$\\text{\\&lt;}$\n\n$$a &lt; b$$`), [
			['math_inline', 'a < b'], ['math_inline', '\\text{\\&lt;}'], ['math_block', 'a &lt; b']
		]);
		t.deepEqual(math(md, '<div><div><p>text</div></aside>\n\n$a &lt; b$\n\n</div>\n\n$x &lt; y$'), [
			['math_inline', 'a < b'], ['math_inline', 'x &lt; y']
		]);
	}
	t.end();
});

tape('plaintext consumes the remaining input, including apparent end tags', t => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, { ...options, enableFencedBlocks: true, enableBareBlocks: true });
		const source = '$before$\n\n<div><PlAiNtExT>$x$</plaintext> $y$</div>\n\n$z$\n\n$$w$$\n\n```math\nq\n```\n\n\\begin{equation}r\\end{equation}';
		t.deepEqual(math(md, source), [['math_inline', 'before']]);
		t.equal(md.render(source).match(/class="katex"/g)?.length, 1);
		t.deepEqual(math(md, '`<plaintext>` and $z$'), [['math_inline', 'z']]);
		t.deepEqual(math(md, '<div><svg><plaintext/></svg></div>\n\n$z$'), [['math_inline', 'z']]);
	}
	t.end();
});

tape('comments split by Markdown blocks end before subsequent math and headings', t => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, { ...options, enableBareBlocks: true });
		for (const body of ['$x$', '$$', '\\begin{equation}']) {
			const source = `<div>\n<!-- comment\n\n${body}\n\n-->\n\n</div>\n\n# After\n\n$y$`;
			t.deepEqual(math(md, source), [['math_inline', 'y']], body);
			t.match(md.render(source), /-->[\s\S]*<\/div>\n<h1>After<\/h1>/);
		}
		const sameLine = '<div>\n<!--\n\n$x$ --> **after** $y$\n\n</div>';
		t.match(md.render(sameLine), /\$x\$ --> <strong>after<\/strong> <span class="katex">/);
		const alternate = '<div>\n<!-- comment\n\n$$\n\n--!>\n\n</div>\n\n# After\n\n$y$';
		t.match(md.render(alternate), /--!>[\s\S]*<h1>After<\/h1>\s*<p><span class="katex">/);
		t.deepEqual(math(md, '<!--\n\n$x$\n\n-->\n\n$y$'), [['math_inline', 'y']]);
		t.deepEqual(math(md, '`<!--` $x$ `-->` and $y$'), [['math_inline', 'x'], ['math_inline', 'y']]);
	}
	t.end();
});

tape('protected content retains Markdown escapes, entities and HTML boundaries', t => {
	const plain = mdIt({ html: true });
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		for (const text of ['before <code>$a &amp; b$</code>', '<code>$a \\* b$</code>', '<code>\\(x\\)</code>', '<code>$a*b$ c*</code>']) {
			t.equal(md.render(text), plain.render(text));
		}
		t.deepEqual(math(md, '$x$ <code>$a*b$ c*</code> $y$'), [['math_inline', 'x'], ['math_inline', 'y']]);
		for (const separator of ['\n', '\n\n']) {
			const displays = `<div><code>\n\n$$x$$${separator}$$y$$\n\n</code></div>`;
			t.ok(md.render(displays).includes('$$x$$' + separator + '$$y$$'));
		}
		const quoted = '> <div><code>\n>\n> $$x$$\n>\n> </code></div>';
		t.match(md.render(quoted), /<code>\s*\$\$x\$\$/);
		const closing = '<div><code>\n\n$$\nx\n$$ </code></div>\n\n$y$';
		t.match(md.render(closing), /\$\$ <\/code><\/div>/);
		t.deepEqual(math(md, closing), [['math_inline', 'y']]);
	}
	t.end();
});

tape('bare equations in code leave the closing tag and following math intact', t => {
	const plain = mdIt({ html: true });
	const md = mdIt({ html: true }).use(mdk, { enableBareBlocks: true });
	const literal = '<code>literal\n\\begin{equation}\nx\n\\end{equation}</code>';
	t.equal(md.render(literal + '\n\n$y$'), plain.render(literal) + md.render('$y$'));
	t.end();
});

tape('bare equations cannot consume Markdown past protected HTML', t => {
	const plain = mdIt({ html: true });
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, { ...options, enableBareBlocks: true });
		const source = '<code>\n\n\\begin{equation}\n</code>\n\n# After\n\n- item';
		t.equal(md.render(source + '\n\n$y$'), plain.render(source) + md.render('$y$'));
		const split = '<div><pre>\n\n\\begin{equation}</pre></div>\n\n# After\n\n\\end{equation}';
		t.equal(md.render(split), plain.render(split));
		const equation = '\\begin{equation}\n\\text{</code>}\n\\end{equation}';
		t.deepEqual(math(md, `<code>example</code>\n\n${equation}`), [['math_block', equation]]);
	}
	t.end();
});

tape('unmatched displays in protected HTML do not consume later Markdown blocks', t => {
	const plain = mdIt({ html: true });
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		const source = '<div><code>\n\n$$\nliteral\n\n</code></div>\n\n# heading';
		t.equal(md.render(source), plain.render(source));
		t.equal(md.render(`${source}\n\n$$y$$`), plain.render(source) + md.render('$$y$$'));
		t.deepEqual(math(md, '<code>example</code> and `<code>`\n\n$$\n\\text{</code>}\n$$'), [['math_block', '\\text{</code>}']]);
	}
	t.end();
});

tape('protected closing tags can put the final angle on the next line', t => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, { ...options, enableBareBlocks: true });
		for (const [tag, opener] of [['code', '$$'], ['pre', '\\begin{equation}'], ['textarea', '$$']]) {
			const source = `<div><${tag}>\n\n${opener}\nliteral\n\n</${tag}\n></div>\n\n# heading\n\n$y$`;
			const html = md.render(source);
			t.ok(html.includes(`</${tag}\n></div>`), tag);
			t.match(html, /<h1>heading<\/h1>\s*<p><span class="katex">/);
		}
	}
	t.end();
});

tape('silent paragraph probes leave protected displays in source order', t => {
	const md = mdIt({ html: true }).use(mdk, { ...htmlOptions, enableBareBlocks: true });
	const ordinary = '<div><code>\n\nordinary\n</code\n></div>\n\n# After';
	t.equal(md.render(ordinary), mdIt({ html: true }).render(ordinary));
	for (const opener of ['$$', '\\[', '\\begin{equation}']) {
		for (const separator of ['\n', '\n\n', '\n\nmore\n\n']) {
			const src = `<div><code>\n\nprose\n${opener}\nliteral${separator}</code\n></div>\n\n# After\n\n$y$`;
			const html = md.render(src);
			t.deepEqual(html.match(/prose|literal|<\/code\n>|<h1>After<\/h1>|class="katex"/g),
				['prose', 'literal', '</code\n>', '<h1>After</h1>', 'class="katex"'], src);
		}
	}
	t.end();
});

tape('Markdown container ends close local pre elements, not outer or raw text protection', t => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		for (const text of ['> <pre>literal\n\n$x$', '- <pre>literal\n- $x$', '> > <pre>literal\n>\n> $x$']) {
			t.deepEqual(math(md, text), [['math_inline', 'x']], text);
		}
		t.deepEqual(math(md, '> <pre>literal\n\n$$x$$'), [['math_block', 'x']]);
		t.deepEqual(math(md, '> <pre><code>literal\n\nbody</code> and $x$'), [['math_inline', 'x']]);
		t.deepEqual(math(md, '<div><pre>\n\n> literal\n\n$x$\n\n</pre></div>\n\n$y$'), [['math_inline', 'y']]);
		for (const tag of ['code', 'textarea']) {
			t.deepEqual(math(md, `> <${tag}>literal\n\n$x$\n\n</${tag}>\n\n$y$`), [['math_inline', 'y']]);
		}
	}
	t.end();
});

tape('protected HTML runs stateful inline plugins once per reference in document order', t => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		md.inline.ruler.before('link', 'number_reference', (state, silent) => {
			if (!state.src.startsWith('[^1]', state.pos)) {
				return false;
			}
			if (!silent) {
				state.push('text', '', 0).content = `ref-${++state.env.references}`;
			}
			state.pos += 4;
			return true;
		});
		const source = 'Run <code>make</code> for $x$.[^1]\n\n<div><code>\n\n$$[^1]$$\n\n$y$</code> [^1]';
		const output = md.render(source, { references: 0 });
		t.deepEqual(output.match(/ref-\d+/g), ['ref-1', 'ref-2', 'ref-3']);
		t.match(output, /\$\$ref-2\$\$\n\n<p>\$y\$<\/code> ref-3/);
	}
	t.end();
});

tape('only quotes starting an HTML attribute value protect its contents', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const attribute of [`title=it's`, `data-"name=value`, `title=a="b`]) {
		t.deepEqual(math(md, `<div ${attribute}>literal</div>\n\n$x$`), [['math_inline', 'x']]);
	}
	t.deepEqual(math(md, `<div title = 'a > $x$'> $y$</div>`), [['math_inline', 'y']]);
	t.deepEqual(math(md, `<div title=\n\n"a > $x$"> $y$</div>\n\n$z$`), [['math_inline', 'y'], ['math_inline', 'z']]);
	t.deepEqual(math(md, `<div>\n  <span 1 title=\n\n"a > $x$"> $y$</span></div>`), [['math_inline', 'y']]);
	t.end();
});

tape('inequalities in raw HTML preserve the formula and following math', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	const text = '$x<y + z$ and $w$';
	t.equal(md.render(`<p>${text}</p>`), `<p>${md.renderInline(text)}</p>`);
	t.deepEqual(math(md, '<div>$$x\n<code + z$$\n$w$</div>'), [['math_inline_block', 'x\n<code + z'], ['math_inline', 'w']]);
	t.deepEqual(math(md, '<div>$x<y + z$ if $n=1$ and $y>z$</div>'), [['math_inline', 'x<y + z'], ['math_inline', 'n=1'], ['math_inline', 'y>z']]);
	for (const [open, close, type] of [
		['$', '$', 'math_inline'], ['$$', '$$', 'math_inline_block'],
		['\\(', '\\)', 'math_inline'], ['\\[', '\\]', 'math_inline_block']
	]) {
		for (const formula of ['x<y + z', 'a<b>c', 'x<y \\land y>z', 'P(X<a | Y>b)', 'a<b/c', 'a<b and n=1', 'x\n<y + z', 'a<b \\land n=1 \\land y>z']) {
			const source = `<div>${open}${formula}${close}<em>$w$</em></div>`;
			t.deepEqual(math(md, source), [[type, formula], ['math_inline', 'w']], source);
		}
	}
	t.end();
});

tape('HTML boundaries still separate math and protect literal text around inequalities', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const boundary of ['<br/>', '<b>bold</b>', '<input disabled>', '<span hidden title="> $attr$">', '<!-- $comment$ -->']) {
		t.deepEqual(math(md, `<div>$x${boundary}y$ then $w$</div>`), [['math_inline', 'w']], boundary);
	}
	t.deepEqual(math(md, '<div>$x<i>y$</i> then $w$</div>'), [['math_inline', 'w']]);
	const code = '<div><code>$x<y + z$</code> $w$</div>';
	t.equal(md.render(code), `<div><code>$x<y + z$</code> ${md.renderInline('$w$')}</div>`);
	const split = '<div>$x<y + z$\n\n# Heading\n\n$w$\n\n</div>';
	t.deepEqual(math(md, split), [['math_inline', 'x<y + z'], ['math_inline', 'w']]);
	t.match(md.render(split), /<h1>Heading<\/h1>/);
	t.end();
});

tape('comparisons at the end of an HTML block leave the next paragraph intact', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	const paragraph = '**Bold** and $z$';
	for (const comparison of ['x<y', 'x <y', 'x<y in this case', 'a<b and n=1', 'a <b and n=1']) {
		const block = `<details>\nShow if ${comparison}`;
		t.equal(md.render(`${block}\n\n${paragraph}`), `${block}\n${md.render(paragraph)}`);
		t.deepEqual(math(md, `${block}\n\nn=1 and $z$`), [['math_inline', 'z']]);
	}
	const split = `<div hidden\n\ntitle="a > $x$"> ${paragraph}</div>`;
	t.deepEqual(math(md, split), [['math_inline', 'z']]);
	t.match(md.render(split), /<strong>Bold<\/strong>/);
	t.end();
});

tape('raw attributes before assignments stay outside math', t => {
	const md = mdIt({ html: true }).use(mdk, { enableMathInlineInHtml: true });
	for (const attrs of [
		'1 title="$attr$"', '@click title="a > $attr$"', '[disabled] title="a < b $attr$"',
		'foo$ title="$attr$"', `1 title=it's data-x="$attr$"`
	]) {
		const start = `<div><span ${attrs}>`;
		t.equal(md.render(`${start}$y$</span></div>`), `${start}${md.renderInline('$y$')}</span></div>`);
	}
	t.end();
});

tape('raw dotted element names and boolean attributes keep math out of opening tags', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	for (const [name, attrs] of [['x.foo-bar', 'title="$attr$"'], ['span', 'data-$x$'], ['a', 'hidden data-$$x$$'], ['x.foo-bar', '@bind-$x$'], ['span', 'data-\\(x\\)']]) {
		const start = `<div><${name} ${attrs}>`;
		const end = `</${name}></div>`;
		t.equal(md.render(`${start}$y$${end}`), `${start}${md.renderInline('$y$')}${end}`);
	}
	t.equal(md.render('<div><span data-$x$>literal</span> $y$</div>'), `<div><span data-$x$>literal</span> ${md.renderInline('$y$')}</div>`);
	t.deepEqual(math(md, '<div><span data-$x>literal$</span> $y$</div>'), [['math_inline', 'y']]);
	t.deepEqual(math(md, '<div>$x<y - z>w$ and $x<y + z$ then $y>z$</div>'), [['math_inline', 'x<y - z>w'], ['math_inline', 'x<y + z'], ['math_inline', 'y>z']]);
	t.deepEqual(math(md, '<div>$x<y + z$ and $u$ if $y>z$</div>'), [['math_inline', 'x<y + z'], ['math_inline', 'u'], ['math_inline', 'y>z']]);
	t.end();
});

tape('nested protected tags can split across blank lines', t => {
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		for (const attrs of ['', ' @once', ' [disabled]', '\n  hidden']) {
			for (const prefix of ['', '\n', 'text ']) {
				const source = `<div>${prefix}<code${attrs}\n\nclass="sample">$x$</code></div>`;
				t.deepEqual(math(md, source), [], source);
			}
		}
		for (const tag of ['code', 'pre', 'script', 'style', 'textarea']) {
			const nested = `<div>\n  <${tag}\n\ntitle="> $attr$">$x$</${tag}></div>`;
			t.deepEqual(math(md, `${nested}\n\n$z$`), [['math_inline', 'z']], tag);
		}
	}
	t.end();
});

tape('split HTML attributes preserve Markdown escapes and entities', t => {
	const plain = mdIt({ html: true });
	for (const options of [{}, htmlOptions]) {
		const md = mdIt({ html: true }).use(mdk, options);
		for (const attribute of ['title="a &amp; b &#60; c"', 'title="\\* \\&amp; $attr$"']) {
			const source = `<div>\n<code\n\n${attribute}>$x$</code></div>`;
			t.equal(md.render(`${source}\n\n$y$`), plain.render(source) + md.render('$y$'), attribute);
		}
	}
	t.end();
});

tape('raw boolean attributes keep math inside protected elements literal', t => {
	const md = mdIt({ html: true }).use(mdk, { enableMathInlineInHtml: true });
	const source = '<div><code 1>$x$</code> $y$</div>';
	t.equal(md.render(source), `<div><code 1>$x$</code> ${md.renderInline('$y$')}</div>`);
	for (const tag of ['code', 'pre', 'script', 'style', 'textarea']) {
		const html = `<div><${tag} hidden @once 1 title="> $attr$">$x$</${tag}> $y$</div>`;
		t.deepEqual(math(md, html), [['math_inline', 'y']], tag);
	}
	t.deepEqual(math(md, '<div>$x<code + z$ and $w$</div>'), [['math_inline', 'x<code + z'], ['math_inline', 'w']]);
	t.end();
});

tape('math in raw HTML keeps one source-mapped block per original block', t => {
	const md = mdIt({ html: true }).use(mdk, htmlOptions);
	const source = '<div>\n<p>before $x$ and $$y$$ after</p>\n</div>\n\n<p>$z$</p>';
	const tokens = md.parse(source, {});
	t.deepEqual(tokens.filter(token => token.type === 'html_block').map(token => token.map), [[0, 3], [4, 5]]);
	t.deepEqual(tokens.filter(token => token.type === 'html_inline').map(token => token.content), [
		' and ', ' after</p>\n</div>\n', '</p>'
	]);
	t.deepEqual(md.parse('> <p>before $x$', {}).map(token => token.type), [
		'blockquote_open', 'html_block', 'math_inline', 'blockquote_close'
	]);
	t.end();
});

tape('raw HTML math is limited to text and each option is independent', t => {
	const parser = options => mdIt({ html: true }).use(mdk, options);
	const md = parser(htmlOptions);
	const source = '<p>$x$ $$y$$ \\(z\\) \\[w\\]</p>';
	t.deepEqual(math(parser({}), source), []);
	t.deepEqual(math(parser({ enableMathBlockInHtml: true }), source), [['math_inline_block', 'y']]);
	t.deepEqual(math(parser({ enableMathInlineInHtml: true }), source), [['math_inline', 'x']]);
	t.deepEqual(math(md, source), [['math_inline', 'x'], ['math_inline_block', 'y'], ['math_inline', 'z'], ['math_inline_block', 'w']]);
	t.match(md.render('<p>$$x$$</p>'), /^<p><span class="katex-block">.*<\/span><\/p>/);
	for (const literal of [
		'<p>It costs $5 today and $10</p>', '<p>\\$x$</p>', '<p>$.get, $.ajax</p>',
		'<p>$x</p><p>y$</p>', '<div><i title="> $x$">none</i></div>',
		'<!-- $x$ -->', '<!DOCTYPE html SYSTEM "$x$">', '<?data $x$?>', '<![CDATA[$x$]]>',
		'<div><code title="</code> $x$">literal</code></div>',
		'<div><code><code>$x$</code><!-- </code> -->$y$</code></div>',
		'<pre><span>$$x$$</span></pre>', '<script>if (a < b) { $x$ }</script>',
		'<style>$x$</style>', '<textarea>\\(x\\)</textarea>'
	]) {
		t.equal(md.render(literal), mdIt({ html: true }).render(literal), literal);
	}
	t.deepEqual(math(md, '<p>$a < b$ then $x$</p>'), [['math_inline', 'a < b'], ['math_inline', 'x']]);
	for (const comment of ['<!-->', '<!--->']) {
		t.deepEqual(math(md, `${comment}\n\n<p>$x$</p>\n\n$y$`), [['math_inline', 'x'], ['math_inline', 'y']]);
	}
	t.deepEqual(math(md, '<div><!--!> $x$ --!> $y$</div>'), [['math_inline', 'y']]);
	const split = '<div><code>\n\n<span>\n$x$\n</span>\n\n$y$\n\n$$z$$\n\n</code></div>\n\n<p>$w$</p>';
	t.deepEqual(math(md, split), [['math_inline', 'w']]);
	t.deepEqual(math(md, '<p>$x$</p>'), [['math_inline', 'x']]);
	t.end();
});
