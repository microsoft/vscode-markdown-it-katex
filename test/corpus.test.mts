/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import mdIt from 'markdown-it';
import mdk from '@vscode/markdown-it-katex';
import { defaultTreeAdapter, type DefaultTreeAdapterTypes, html, Parser, parseFragment, serialize, TokenizerMode } from 'parse5';
import { checkCompatibility, commonMarkExamples, mainPlugin, markFormulas } from './compatibility.mts';

const plain = mdIt({ html: true, linkify: true });
const md = mdIt({ html: true, linkify: true }).use(mdk, {
	enableMathInlineInHtml: true, enableMathBlockInHtml: true, enableLatexDelimiters: true
});
md.renderer.rules.math_inline = (tokens, i) => `MATH(${tokens[i].content})`;
const upstream = process.env.KATEX_TEST_FIXTURES;
let cases = 0;
after(t => t.diagnostic(`${cases} Markdown, HTML and programming-dollar controls`));

// Keep the entire Markdown rendering intact, including attributes and whitespace.
// The entity detects stale HTML context even when math resumes successfully.
function literal(source: string) {
	assert.equal(md.render(`${source}\n\n$z &lt; y$`), plain.render(`${source}\n\nMATH(z &lt; y)`), source);
	cases++;
}

for (const [syntax, formulas] of [
	['dollar', ['$x$', '$$x$$', '<span>$x$</span>', '\\$x\\$', '$x & y$', '$x_{i}$']],
	['LaTeX', ['\\(x\\)', '\\[x\\]']]
] as const) {
	test(`nested images and all CommonMark reference styles preserve ${syntax} formula text`, () => {
		for (const formula of formulas) {
			for (const label of [formula, `graph ${formula}`, `*plot* ${formula} **here**`]) {
				for (const image of [
					`![${label}](image.png "caption")`, `[![${label}](image.png)](url)`,
					`![outer ![${label}](inner.png)](outer.png)`, `![${label}][ref]\n\n[ref]: plot.png`,
					`![${label}][]\n\n[${label}]: plot.png`, `![${label}]\n\n[${label}]: plot.png`
				]) {
					literal(image);
				}
			}
		}
	});
	if (upstream) {
		test(`insert ${syntax} formulas into upstream CommonMark image descriptions`, () => {
			let images = 0;
			for (const { markdown } of commonMarkExamples(upstream)) {
				const marked = markdown.replace('![', '![MARKER ');
				if (!/alt="[^"]*MARKER/.test(plain.render(marked))) {
					continue;
				}
				images++;
				for (const formula of formulas) {
					literal(marked.replace('MARKER', () => formula));
				}
			}
			assert.ok(images, 'Missing upstream image examples');
		});
	}
}

test('math in nested image labels decodes HTML entities once without leaking context', () => {
	for (const image of ['![<span>LABEL</span>](img)', '![outer ![<i>LABEL</i>](img)](other)']) {
		const source = image.replace('LABEL', '$x &amp;lt; y$');
		const expected = plain.render(image).replace('LABEL', '$x &amp;lt; y$');
		assert.equal(md.render(`${source}\n\n$z &lt; y$`), expected + '<p>MATH(z &lt; y)</p>\n', source);
	}
});

test('Markdown rules do not reinterpret TeX inside formulas in prose, links, tables or formatting', t => {
	const options = { html: true, linkify: true, typographer: true };
	const stock = mdIt(options);
	const parser = markFormulas(mdIt(options).use(mdk, { enableLatexDelimiters: true }));
	const baseline = mainPlugin && markFormulas(mdIt(options).use(mainPlugin));
	let probes = 0;
	for (const template of [
		'Before PROBE after', '# Before PROBE', 'Before PROBE\n===', '> Before PROBE', '- Before PROBE', '> 1. Before PROBE',
		'| Label | PROBE |\n|---|---|', 'Before **PROBE** and _next_', 'Before ~~PROBE~~ and `code`',
		'[before PROBE](url "title")', '[before PROBE][ref]\n\n[ref]: url', 'Before <span>PROBE</span>'
	]) {
		for (const tex of [
			'x_1+\\frac{a}{b}', '\\text{a *b* [c](d) `e` -- ...}', '\\text{https://example.org}', 'a\\,b \\le c',
			'\\sqrt[3]{1+x^2}', 'x + \\$5', '\\begin{matrix}a&b\\\\c&d\\end{matrix}', 'x^{2^{3}}', '\\text{a \\& b}'
		]) {
			for (const [open, close, mode] of [['$', '$', 'INLINE'], ['$$', '$$', 'DISPLAY'], ['\\(', '\\)', 'INLINE'], ['\\[', '\\]', 'DISPLAY']]) {
				const source = template.replace('PROBE', () => open + tex + close);
				const actual = parser.render(source);
				assert.equal(actual, stock.render(template).replace('PROBE', () => `${mode}(${tex})`), source);
				if (baseline && open.startsWith('$') && !template.includes('<span>')) {
					assert.equal(actual, baseline.render(source), `main: ${source}`);
				}
				probes++;
			}
		}
	}
	t.diagnostic(`${probes} Markdown and TeX combinations`);
});

test('tag names, attribute ordering and quoted values protect literal dollars', () => {
	for (const name of ['a', 'SPAN', 'x-widget', 'x.foo-bar', 'x-\u03b1', 'v:shape', 'x$foo', 'x\\foo', ...Array.from('!&?@[{^', ch => `a${ch}`)]) {
		for (const gap of [' ', '\t', '\n']) {
			for (const prefix of ['', 'hidden ', 'class=ok ', 'title="a > b" ']) {
				for (const attrs of ['data-probe="$x$"', 'data-$x$', 'data-$x$ class=ok', 'data-$$x$$ class=ok', 'data-\\(x\\) id=x']) {
					literal(`<div><${name}${gap}${prefix}${attrs}>text</${name}></div>`);
				}
			}
		}
	}
	for (const value of ['$', '$ x $', '$.get', '$x$', 'a > b $', 'a < b $']) {
		for (const tag of [`<img src="plot.png" alt="${value}">`, `<a title='${value}'>text</a>`, `<span title="${value}">text</span>`]) {
			for (const context of ['Cost $5 TAG', '<strong>Cost $5 TAG</strong>', '<div>Cost $5 TAG</div>']) {
				literal(context.replace('TAG', () => tag));
			}
		}
	}
});

test('tokenizer-only names affect raw HTML scope but not Markdown inline HTML', () => {
	for (const name of ['v:shape', 'x-\u03b1', 'x$foo', 'x\\foo', 'a_n', 'x@attr', 'x\u00a0y', 'x<y']) {
		for (const attrs of ['', ' hidden', ' title="$x$"', ' hidden\n\ntitle="$x$"']) {
			checkScope(`<div></div><${name}${attrs}>\n\nPROBE`);
			checkScope(`<div></div><${name}${attrs}>text</${name}>\n\nPROBE`);
		}
		checkScope(`Before <${name}>PROBE</${name}>`);
	}
});

test('HTML text-only elements respect the tokenizer mode, including plaintext through EOF', () => {
	// Derive text-only elements from the HTML fragment tokenizer, independently
	// of the plugin's tag list. PLAINTEXT has no transition back to DATA.
	for (const tag of Object.values(html.TAG_NAMES)) {
		const element = defaultTreeAdapter.createElement(tag, html.NS.HTML, []);
		const mode = Parser.getFragmentParser(element, {}).tokenizer.state;
		if (mode === TokenizerMode.DATA && tag !== 'code' && tag !== 'pre') {
			continue;
		}
		for (const formula of ['$x$', '$$x$$', '\\(x\\)']) {
			for (const context of ['Before TAG after', '<div>TAG</div>']) {
				const source = context.replace('TAG', () => `<${tag}>${formula}</${tag}>`);
				if (mode === TokenizerMode.PLAINTEXT) {
					const document = `${source} $y$\n\n$z$`;
					assert.equal(md.render(document), plain.render(document), document);
					cases++;
				} else {
					literal(source);
				}
			}
		}
	}
});

function scriptData(body: string) {
	const source = `<script type="text/plain">${body}</script>$x$</script>\n\n$z$`;
	const script = parseFragment(plain.render(source)).childNodes[0];
	assert.ok(defaultTreeAdapter.isElementNode(script) && script.tagName === 'script');
	// The first apparent end tag may just switch back to escaped script data.
	const expected = serialize(script).includes('$x$') ? source : source.replace('$x$', 'MATH(x)');
	assert.equal(md.render(source), plain.render(expected.replace('$z$', 'MATH(z)')), source);
	cases++;
}

test('escaped script data only resumes math after the actual script end tag', () => {
	for (const prefix of ['', '<!--', '<!-->', '<!--->', '<!-- text -->', '<!-- text --!>']) {
		for (const nested of ['<script>', '<ScRiPt type=x>', '<script/>', '<scripture>', '<script>-->', '<script></script><script>']) {
			for (const gap of ['', '\n', '\n\n']) {
				scriptData(prefix + nested + gap);
			}
		}
	}
	literal('<div><script type="application/json">{"label":"<!--<script></script>$x$-->"}</script></div>');
	literal('<script><!--<script></script>\n\n$x$\n\n</script>');
});

test('attributes and protected bodies survive Markdown block boundaries within tags', () => {
	for (const prefix of ['', ' ', 'text', 'text ', '\n', '\n  ']) {
		for (const gap of [' ', '\n', '\n\n']) {
			for (const tag of ['code', 'pre', 'span', 'x-widget']) {
				const body = tag === 'code' || tag === 'pre' ? '$y$' : 'text';
				for (const attrs of [
					`${gap}title="$x$"`, ` hidden${gap}title="$x$"`, ` title=${gap}"$x$"`, `${gap}data-$x$ class=ok`,
					` title="one${gap}<div>$x$"`, ` class=sample${gap}title="$x$"`
				]) {
					literal(`<div>${prefix}<${tag}${attrs}>${body}</${tag}></div>`);
				}
			}
		}
	}
});

test('start tags that imply a sibling end restore Markdown entity handling', () => {
	for (const first of ['p', 'h2', 'li', 'dt', 'dd', 'option', 'button', 'a']) {
		for (const tag of Object.values(html.TAG_NAMES)) {
			if (tag === 'plaintext') {
				continue;
			}
			const sibling = tag === 'hr' ? '<hr>' : `<${tag}>two</${tag}>`;
			const implicit = `<${first}>one${sibling}`;
			const explicit = `<${first}>one</${first}>${sibling}`;
			if (serialize(parseFragment(implicit)) === serialize(parseFragment(explicit))) {
				literal(implicit);
				const inline = `Before ${implicit} $z &lt; y$`;
				assert.equal(md.render(inline), plain.render(`Before ${implicit} MATH(z &lt; y)`), inline);
				cases++;
			}
		}
	}
	literal('<p>one\n\n<div>two</div>');
	literal('<p>one');
	for (const first of ['li', 'dt', 'dd', 'button', 'a']) {
		for (const next of first === 'dt' || first === 'dd' ? ['dt', 'dd'] : [first]) {
			for (const inner of ['<span>', '<abbr><span>', '<b>', '<span><i>', '<div>', '<p>', '<ol>', '<table><tr><td>']) {
				const siblings = `<${first}>${inner}one<${next}>two</${next}>`;
				checkScope(`${siblings}\n\nPROBE`);
				checkScope(`Before ${siblings} PROBE`);
			}
		}
	}
});

test('equivalent HTML trees with omitted end tags restore Markdown entity handling', () => {
	for (const explicit of [
		'<ul><li>one</li><li>two</li></ul>', '<div><p>text</p></div>',
		'<dl><dt>term</dt><dd>definition</dd></dl>', '<ruby>text<rt>note</rt></ruby>',
		'<select><optgroup label="a"><option>one</option><option>two</option></optgroup></select>',
		'<table><thead><tr><th>head</th></tr></thead><tbody><tr><td>cell</td></tr></tbody></table>'
	]) {
		const expected = serialize(parseFragment(explicit));
		const endings = explicit.match(/<\/\w+>/g) ?? [];
		for (let mask = 1; mask < 1 << (endings.length - 1); mask++) {
			let i = 0;
			const source = explicit.replace(/<\/\w+>/g, end => mask & (1 << i++) ? '' : end);
			if (serialize(parseFragment(source)) === expected) {
				literal(`<section>${source}</section>`);
				literal(source);
			}
		}
	}
});

// Compare the probe's ancestors, not serialized trees: a missing end tag can
// move a newline inside a div without changing where the formula belongs.
function probeAncestors(node: DefaultTreeAdapterTypes.Node): DefaultTreeAdapterTypes.Element[] | undefined {
	if (defaultTreeAdapter.isTextNode(node) && node.value.includes('PROBE')) {
		return [];
	}
	if ('childNodes' in node) {
		const children = 'content' in node ? node.content.childNodes : node.childNodes;
		for (const child of children) {
			const ancestors = probeAncestors(child);
			if (ancestors) {
				if (defaultTreeAdapter.isElementNode(node) && !(node.tagName === 'p' && node.attrs.some(attr => attr.name === 'data-markdown-paragraph'))) {
					ancestors.push(node);
				}
				return ancestors;
			}
		}
	}
}

const protectedElements = ['pre', 'code', 'svg', 'math', 'script', 'style', 'title', 'textarea', 'iframe', 'xmp', 'noembed', 'noframes', 'noscript'];

function protectedAncestor(element: DefaultTreeAdapterTypes.Element) {
	return element.namespaceURI !== html.NS.HTML || protectedElements.includes(element.tagName);
}

// Only the probe can become math. Any other dollars are in attributes or
// protected text. Distinguish generated paragraphs from an explicit <p>.
function checkScope(template: string, inline = false, referenceParser = plain, parser = md) {
	const reference = inline ? referenceParser.parseInline(template, {}) : referenceParser.parse(template, {});
	for (const token of reference) {
		if (token.type === 'paragraph_open') {
			token.attrSet('data-markdown-paragraph', '');
		}
		for (const child of token.children ?? []) {
			if (child.nesting === 1 && child.tag) {
				child.attrSet('data-markdown-inline', '');
			}
		}
	}
	const ancestors = probeAncestors(parseFragment(referenceParser.renderer.render(reference, referenceParser.options, {})));
	assert.ok(ancestors, template);
	const literal = ancestors.some(protectedAncestor);
	const inside = ancestors.some(node => !node.attrs.some(attr => attr.name === 'data-markdown-inline'))
		|| reference.some(t => t.type === 'html_block' && t.content.includes('PROBE'));
	const source = template.replace('PROBE', '$z &lt; y$');
	const tokens = (inline ? parser.parseInline(source, {}) : parser.parse(source, {})).flatMap(token => token.children ?? token);
	assert.deepEqual(tokens.filter(token => token.tag === 'math').map(token => token.content),
		literal ? [] : [inside ? 'z < y' : 'z &lt; y'], source);
	cases++;
}

test('generated inline tags exit foreign content only when rendered outside an integration point', () => {
	for (const breaks of [false, true]) {
		const stock = mdIt({ html: true, breaks });
		const parser = mdIt({ html: true, breaks }).use(mdk);
		for (const [root, child, point] of [['svg', 'g', 'desc'], ['math', 'mrow', 'mi']]) {
			for (const inner of ['', `<${child}>`, `<${point}>`]) {
				for (const markup of ['  \n', '\\\n', '\n', '`code` ', '![alt](img) ', '[link](url) ', '<br> ',
					'*em* ', '**strong** ', '_em_ ', '~~strike~~ ', '*unmatched ', '\\*literal\\* ', '*em PROBE*', '**PROBE**']) {
					const body = markup.includes('PROBE') ? markup : markup + 'PROBE';
					checkScope(`Before <${root}>${inner}label ${body}</${root}>`, false, stock, parser);
				}
			}
		}
	}
});

test('generated blocks exit foreign content before the next display, except at integration points', () => {
	const parser = mdIt({ html: true }).use(mdk, { enableLatexDelimiters: true, enableBareBlocks: true, enableFencedBlocks: true });
	for (const [root, child, point] of [['svg', 'g', 'desc'], ['math', 'mrow', 'mi']]) {
		for (const inner of ['', `<${child}>`, `<${point}>`]) {
			for (const block of ['~~~\ncode\n~~~', '    code', '```js\ncode\n```', '~~~math\ny\n~~~', '---', '# heading', 'paragraph', '- item', '> quote']) {
				const prefix = `<${root}>\n${inner}\n\n${block}\n\n`;
				const ancestors = probeAncestors(parseFragment(plain.render(prefix + 'PROBE')));
				assert.ok(ancestors, prefix);
				const literal = ancestors.some(protectedAncestor);
				for (const formula of ['$x$', '$$x$$', '\\[x\\]', '\\begin{equation}x\\end{equation}', '```math\nx\n```']) {
					const source = prefix + formula;
					const tokens = parser.parse(source, {});
					const output = parser.renderer.render(tokens, parser.options, {});
					const math = tokens.flatMap(t => t.children ?? t).filter(t => t.tag === 'math');
					assert.equal(math.length, literal || formula.startsWith('```') ? 0 : 1, source);
					const expected = literal ? 0 : block.startsWith('~~~math') ? 2 : 1;
					assert.equal(output.match(/class="katex"/g)?.length ?? 0, expected, source);
					if (literal) {
						const text = formula.startsWith('```') ? plain.render(formula) : plain.renderInline(formula);
						assert.ok(output.includes(text), source);
					} else {
						const last = output.lastIndexOf('<span class="katex">');
						const actual = probeAncestors(parseFragment(output.slice(0, last) + 'PROBE' + output.slice(last)));
						assert.ok(actual && !actual.some(protectedAncestor), source);
					}
					cases++;
				}
			}
		}
	}
});

test('paragraph boundaries still apply when code or pre suppresses math', () => {
	for (const parser of [md, mdIt({ html: true }).use(mdk)]) {
		const check = (source: string) => checkScope(source, false, plain, parser);
		for (const tag of ['code', 'pre']) {
			for (const prefix of ['<p>', '<p><b>', '<pre><p>', '<p><button>', '<p><object>']) {
				const start = `${prefix}<${tag}>x`;
				for (const block of ['', '# heading', '- item', '> quote', '---', '~~~\ncode\n~~~']) {
					check(`${start}\n\n${block}\n\n</${tag}> PROBE`);
				}
				for (const block of ['div', 'p', 'h3', 'section', 'blockquote', 'pre']) {
					check(`Before ${start}<${block}></${tag}>text</${block}> PROBE`);
				}
			}
			check(`Before <button><${tag}>x<button></${tag}>text</button> PROBE`);
			check(`<h2><${tag}>x\n\n# heading\n\n</${tag}> PROBE`);
		}
		check('<h2>one\n\n# two\n\nPROBE');
		for (const tag of ['textarea', 'script', 'style']) {
			check(`<p><${tag}>x\n\n<div>\n\n</${tag}> PROBE`);
		}
	}
});

test('generated links close raw anchors without becoming raw HTML themselves', () => {
	for (const link of ['[link](inner)', '[link][ref]', '<https://example.com>', '[**link**](inner)']) {
		for (const inner of ['', '<span>', '<b>']) {
			const start = `Before <a href="outer">${inner}`;
			checkScope(`${start}${link} PROBE\n\n[ref]: inner`);
			if (link.includes('link')) {
				checkScope(`${start}${link.replace('link', 'PROBE')}\n\n[ref]: inner`);
			}
		}
	}
	checkScope('Before <span>[PROBE](inner)</span>');
	for (const wrap of ['[LABEL](inner)', '*LABEL*', '**LABEL**', '~~LABEL~~']) {
		checkScope(`Before ${wrap.replace('LABEL', '<span>link')} PROBE`);
		checkScope(`Before ${wrap.replace('LABEL', '<span>link')} PROBE <code>literal</code>`);
		checkScope(`Before <svg> ${wrap.replace('LABEL', '<span>link')} PROBE </svg>`);
		checkScope(`Before <span>${wrap.replace('LABEL', 'link')} PROBE`);
	}
});

function checkReference(input: string, expected: string) {
	for (const prefix of ['a', String.raw`\alpha \{b\} \\`]) {
		const source = `<div>$${prefix} ${input} z$</div>`;
		assert.deepEqual(md.parse(source, {}).filter(t => t.tag === 'math').map(t => t.content), [`${prefix} ${expected} z`], source);
		cases++;
	}
}

test('HTML text references decode once, preserving TeX and ordinary Markdown', () => {
	for (const input of ['&lt', '&lt;', '&#60', '&#x3C', '&#X3c;', '&ltX', '&lt=', '&notin', '&alpha', '&amp;lt;', '&#0;', '&#x80;', '&unknown;']) {
		const text = parseFragment(input).childNodes[0];
		assert.ok(defaultTreeAdapter.isTextNode(text));
		checkReference(input, text.value);
		for (const formula of [`$a ${input} b$`, `$$a ${input} b$$`, `\\(a ${input} b\\)`, `\\[a ${input} b\\]`]) {
			const source = `<div>\n\n${formula}\n\n</div>\n\n${formula}`;
			const tokens = md.parse(source, {}).flatMap(t => t.children ?? t);
			assert.deepEqual(tokens.filter(t => t.tag === 'math').map(t => t.content.trim()), [`a ${text.value} b`, `a ${input} b`], source);
			cases++;
		}
	}
});

test('generated paragraphs close inline elements, not reconstructed formatting or new blocks', () => {
	for (const tag of ['span', 'abbr', 'kbd', 'mark', 'sub', 'sup', 'x-probe', 'b', 'i', 'em', 'strong', 'a', 'code', 'div', 'section', 'pre']) {
		checkScope(`Before <${tag}>one\n\nPROBE`);
		checkScope(`Before <${tag}>\n\nPROBE\n\n</${tag}> after`);
		checkScope(`<${tag}>\n\nPROBE\n\n</${tag}>`);
		checkScope(`Before <${tag}><div>block\n\nPROBE\n\n</div>`);
		checkScope(`Before <${tag}><div>block</div> PROBE`);
		checkScope(`Before <${tag}><div>block</div> PROBE\n\n<pre></pre>`);
	}
});

test('mismatched end tags respect intervening special elements', () => {
	for (const outer of ['div', 'section', 'article', 'aside', 'blockquote', 'details', 'header', 'footer', 'main', 'figure', 'fieldset', 'nav', 'ul', 'ol']) {
		for (const generic of ['span', 'abbr', 'kbd', 'x-probe']) {
			for (const inner of [outer, 'mark']) {
				const start = `<${outer}><${generic}><${inner}>text</${generic}>`;
				checkScope(`${start}</${inner}>\n\nPROBE\n\n</${outer}>`);
				checkScope(`${start}</${inner}></${outer}>\n\nPROBE`);
			}
		}
	}
	for (const child of ['object', 'applet', 'marquee', 'button', 'em', 'tr']) {
		checkScope(`<b><table><${child}></table> PROBE <b>`);
	}
	for (const tag of ['em', 'code']) {
		checkScope(`<div><div><${tag}>one</div>\n\nparagraph\n\n</div>\n\nPROBE`);
		checkScope(`<div><div><${tag}>one</div>\n\nparagraph\n\n</div></${tag}>\n\nPROBE`);
	}
});

test('ancestor end tags cannot release protected descendants across HTML scope boundaries', () => {
	const close = (tags: string) => tags.split('><').reverse().map(tag => `</${tag}>`).join('');
	for (const outer of ['div', 'section', 'blockquote', 'button', 'ul', 'li', 'dt', 'dd', 'h2', 'article', 'span', 'form', 'pre', 'object', 'marquee', 'applet', 'code', 'em']) {
		for (const barrier of ['object', 'applet', 'marquee', 'table><tr><td', 'table><caption', 'template', 'div', 'span', 'ol', 'ul', 'button']) {
			for (const inner of ['pre', 'pre><span', 'code']) {
				const start = `<div><${outer}><${barrier}><${inner}>$x$</${outer}>`;
				checkScope(`${start} PROBE`);
				checkScope(`${start}${close(inner)}${close(barrier)}</${outer}></div>\n\nPROBE`);
			}
		}
	}
});

const headings = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];

test('numbered heading closes respect scope barriers and reconstructed formatting', () => {
	for (const open of headings) {
		checkScope(`<${open}><pre>literal</${open}>\n\nPROBE`);
		for (const close of headings) {
			checkScope(`<${open}><code>literal</${close}>\n\nPROBE`);
			for (const barrier of ['object', 'applet', 'marquee', 'table><tr><td', 'table><caption', 'template']) {
				checkScope(`<${open}><${barrier}><pre>literal</${close}>\n\nPROBE`);
			}
		}
	}
});

test('any numbered end tag closes the nearest heading in scope, not its exact-name ancestor', () => {
	const failures: string[] = [];
	for (const open of headings) {
		for (const close of headings) {
			for (const outer of ['', `<${close}><section>`]) {
				const source = `${outer}<${open}><pre>literal</${close}>\n\n$z &lt; y$`;
				const formulas = md.parse(source, {}).flatMap(t => t.children ?? t).filter(t => t.tag === 'math');
				if (formulas.length !== 1 || formulas[0].content !== (outer ? 'z < y' : 'z &lt; y')) {
					failures.push(source);
				}
			}
		}
	}
	assert.equal(failures.length, 0, failures[0]);
});

// Current HTML in-body rules differ from parse5's older "in select" insertion mode.
for (const [transition, tags, inside] of [
	['ordinary children', ['<textarea>literal</textarea>', '<button>ok</button>', '<option>another', '<hr>'], true],
	['explicit end', ['</select>'], false],
	['implicit end', ['<input>', '<INPUT type=hidden>', '<select>'], false]
] as const) {
	test(`entity decoding in Markdown after select: ${transition}`, () => {
		const failures: string[] = [];
		for (const tag of tags) {
			for (const template of ['<div>CONTENT</div>', 'Before CONTENT']) {
				const source = template.replace('CONTENT', `<select><pre>literal${tag}$z$`);
				if (md.render(source) !== plain.render(inside ? source : source.replace('$z$', 'MATH(z)'))) {
					failures.push(source);
				}
			}
		}
		for (const parser of [mdIt({ html: true }).use(mdk), md]) {
			for (const child of ['', '<option>', '<optgroup><option>', '<span>']) {
				for (const tag of tags) {
					for (const prefix of ['<select>\n', 'Before <select>']) {
						const source = `${prefix}${child}${tag}\n\n$x &lt; y$`;
						const formulas = parser.parse(source, {}).flatMap(t => t.children ?? t).filter(t => t.tag === 'math');
						if (formulas.length !== 1 || formulas[0].content !== (inside ? 'x < y' : 'x &lt; y')) {
							failures.push(source);
						}
					}
				}
			}
		}
		assert.equal(failures.length, 0, failures[0]);
	});
}

test('select is a scope boundary, but respects inner scope boundaries', () => {
	for (const source of ['<div><select><pre>x</div>$z$', '<h2><select><pre>x</h3>$z$',
		'<div><select><object><pre>x<input>$z$', '<div><select><template><pre>x<input>$z$']) {
		assert.equal(md.render(source), plain.render(source), source);
	}
});

test('form pointers survive implicit removal and respect template and table boundaries', () => {
	const inputs = new Set<string>();
	for (const tag of ['', 'div', 'table', 'object', 'template', 'section']) {
		for (const pattern of ['<form>A<form></form>B', 'A<form>B<form>', 'A<form>B</form><form>', '<form>A</form>B',
			'<form>A</form>B</form>', '<form>A<form>B</form>', '<form>A<form></form>B</form>', 'A<form></form>B<form></form>']) {
			inputs.add(pattern.replace('A', tag && `<${tag}>`).replace('B', tag && `</${tag}>`));
		}
	}
	for (const input of inputs) {
		checkScope(`${input}\n\nPROBE`);
	}
});

test('table cell transitions release protected descendants only within the same table scope', () => {
	for (const first of ['td', 'th']) {
		for (const next of ['td', 'th']) {
			for (const child of ['<pre>', '<code>', '<pre><code>', '<p><code>', '<object><pre>', '<textarea>', '<script>']) {
				const cells = `<table><tr><${first}>${child}literal<${next}>PROBE</${next}></tr></table>`;
				checkScope(cells);
				checkScope(`<table><tr><td>${cells}</td></tr></table>`);
			}
		}
	}
	for (const start of ['<tr><th>', '<tbody><tr><td>', '</td><td>']) {
		checkScope(`<table><tr><td><code>literal${start}PROBE</table>`);
	}
	for (const start of ['<tr><td>', '<tbody><tr><th>']) {
		for (const child of ['code', 'pre']) {
			checkScope(`<table><caption><${child}>literal${start}PROBE</table>`);
		}
	}
	checkScope('<table><tr><td><pre><table><tr><td>PROBE</table></table>');
	checkScope('<table><tr><td><template><code>literal<td>PROBE</template></table>');
});

test('foreign attributes use HTML whitespace, not Unicode whitespace', () => {
	for (const gap of [' ', '\t', '\n', '\f', '\r', '\u00a0', '\u000b', '\u2003', '\ufeff']) {
		for (const root of ['svg', 'math']) {
			for (const attrs of [`${gap}color=red`, `color${gap}=red`, `title=x${gap}size=2`, `title="x"${gap}face=test`]) {
				checkScope(`<div><${root}><font ${attrs}>PROBE</font></${root}></div>`);
			}
		}
		for (const attrs of [`${gap}encoding=text/html`, `encoding=${gap}text/html`, `encoding=text/html${gap}class=x`]) {
			checkScope(`<div><math><annotation-xml ${attrs}><b>PROBE</b></annotation-xml></math></div>`);
		}
	}
});

test('foreign content breaks out at HTML tags but not at integration points', () => {
	for (const [root, nested] of [['svg', 'g'], ['math', 'mrow']]) {
		for (const name of [...Object.values(html.TAG_NAMES), 'font color=red', 'font size="2"', 'font face=test', 'font title="color"', '/br', '/p']) {
			for (const prefix of ['', `<${nested}>`]) {
				checkScope(`<div><${root}>${prefix}<${name}>PROBE</${root}></div>`);
			}
		}
		for (const point of ['foreignObject', 'desc', 'title', 'mi', 'mo', 'mn', 'ms', 'mtext', 'annotation-xml',
			'annotation-xml encoding="text/html"', 'annotation-xml encoding="text&#47;html"', 'annotation-xml encoding="application/xhtml+xml"', 'annotation-xml encoding="application/xml"']) {
			for (const tag of ['p', 'div', 'span']) {
				checkScope(`<div><${root}><${point}><${tag}>PROBE</${tag}></${point.split(' ')[0]}></${root}></div>`);
			}
		}
	}
	for (const [root, point] of [['svg', 'foreignObject'], ['svg', 'desc'], ['math', 'mi'], ['math', 'mtext']]) {
		const start = `<div><${root}><${point}>`;
		const end = `</${point}></${root}>`;
		for (const child of ['span', 'p', 'div']) {
			checkScope(`${start}<${child}>text</${child}>${end} PROBE</div>`);
			checkScope(`${start}<${child}>text${end} PROBE</div>`);
		}
		checkScope(`<div><${root}><${point}/><p>PROBE</p></${root}></div>`);
		checkScope(`${start}<svg><p>PROBE</p></svg>${end}</div>`);
		checkScope(`${start}<${root}>text${end} PROBE</div>`);
		checkScope(`${start}<span><${root}>text${end} PROBE</div>`);
	}
	for (const child of ['mglyph', 'malignmark']) {
		checkScope(`<div><math><mi><${child}><span>text</span></mi></math> PROBE</div>`);
	}
	for (const point of ['foreignObject', 'title', 'desc']) {
		const start = `<div><math><annotation-xml><svg><${point}>`;
		const end = `</${point}></svg></annotation-xml></math></div>`;
		checkScope(`${start}<p>PROBE</p>${end}`);
		checkScope(`${start}<p>text</p>${end}\n\nPROBE`);
	}
});

test('MathML integration points retain their encoding across split attribute lists', () => {
	for (const encoding of ['text/html', 'application/xhtml+xml', 'TEXT/HTML', 'text/plain']) {
		const start = `<div><math><annotation-xml encoding="${encoding}"`;
		for (const gap of [' ', '\n', '\n\n']) {
			checkScope(`${start}${gap}title="ok"><b>PROBE</b></annotation-xml></math></div>`);
		}
	}
});

function checkDeclaration(start: string) {
	for (const gap of ['', '\n', '\n\n']) {
		const prefix = `<div>${start} $x$${gap}end>`;
		checkScope(`${prefix} PROBE</div>`);
		checkScope(`${prefix}</div>\n\nPROBE`);
	}
}

test('declarations and processing instructions end at the first angle outside foreign CDATA', () => {
	for (const prefix of ['<?note', '<?note attr="', '<![CDATA[', '<![cdata[', '<!unknown']) {
		checkDeclaration(prefix);
	}
	for (const tag of ['svg', 'math']) {
		// Start a raw block after a blank line so Markdown-it emits a literal ]]>.
		for (const gap of ['', '\n', '\n\n<div>']) {
			checkScope(`<div><${tag}><![CDATA[> <p>$x$${gap}]]></${tag}> PROBE</div>`);
		}
		checkScope(`<div><${tag}><?note> <p>PROBE</p></${tag}></div>`);
		checkScope(`<div><${tag}><![cDaTa[> <p>PROBE</p></${tag}></div>`);
	}
	const defaults = mdIt({ html: true }).use(mdk);
	for (const name of ['[CDATA[', '[cdata[', '[CdaTA[', 'doctype x', 'DOCTYPE html SYSTEM "x', 'unknown']) {
		for (const end of ['>', '', '>">']) {
			for (const block of ['', '# title\n\n', '> quote\n\n']) {
				const template = `<div></div><!${name}${end}\n\n${block}PROBE`;
				checkScope(template);
				checkScope(template, false, plain, defaults);
			}
		}
		checkScope(`<p>raw<!${name}\n\nPROBE`);
		checkScope(`<p>raw<!${name}\n\nfirst\n\nPROBE`);
	}
	for (const markup of ['<?note>', '<![CDATA[>', '<!unknown>']) {
		const source = `<div>${markup} $x$</div>\n\n$y$`;
		assert.equal(md.render(source), plain.render(source.replace('$x$', 'MATH(x)').replace('$y$', 'MATH(y)')));
	}
});

test('only exact CDATA at the current foreign element hides apparent end tags', () => {
	// Chromium recognizes CDATA directly at integration points, unlike parse5.
	for (const [root, point] of [['svg', 'desc'], ['svg', 'title'], ['svg', 'foreignObject'], ['math', 'mi'], ['math', 'annotation-xml encoding="text/html"']]) {
		const start = `<div><${root}><${point}>`;
		const end = `</${point.split(' ')[0]}></${root}>`;
		for (const gap of ['', '\n\n']) {
			for (const [prefix, closer, literal] of [
				['<![CDATA[', end, true], ['<p>x</p><![CDATA[', end, true],
				['<![cdata[', end, false], ['<p><![CDATA[', `</p>${end}`, false]
			] as const) {
				const source = `${start}${prefix}a>${closer}${gap}$x$]]>${end}</div>\n\n$z$`;
				const tokens = md.parse(source, {}).flatMap(t => t.children ?? t);
				assert.deepEqual(tokens.filter(t => t.tag === 'math').map(t => t.content), literal ? ['z'] : ['x', 'z'], source);
				cases++;
			}
		}
	}
});

test('slashes on start tags distinguish HTML elements, void elements and foreign content', () => {
	for (const tag of ['span', 'b', 'i', 'a', 'em', 'strong', 'mark', 'small', 'u', 's', 'font', 'abbr', 'sub', 'sup', 'x-probe',
		'br', 'img', 'input', 'hr', 'wbr', 'source', 'svg', 'math', 'pre', 'code', 'textarea', 'script']) {
		for (const ending of ['>', ' class=a>', '/>', ' />', ' class=a/>', ' class=a />', ' class="a"/>', ' hidden/>']) {
			checkScope(`Before <${tag}${ending}PROBE`);
		}
	}
});

function checkEndTags(ending: string) {
	for (const tag of protectedElements) {
		const text = `<${tag}>$x$</${tag.toUpperCase()}${ending} PROBE`;
		checkScope(`<div>${text}</div>`);
		checkScope(`<div><${tag}>$x$</${tag}${ending}</div>\n\nPROBE`);
		// Markdown-it escapes some apparent end tags outside raw blocks.
		checkScope(`Before ${text}`, true);
	}
	for (const tag of ['div', 'section', 'aside', 'blockquote', 'details', 'h2', 'ul']) {
		checkScope(`<${tag}>one</${tag}${ending}\n\nPROBE`);
	}
}

test('end tags resume math at the actual boundary, not a quoted angle or a name prefix', () => {
	for (const ending of ['>', ' \t>', '\n>', '/>', ' data-a=1>', ' x="> $attr$">', "\n data-x='>\n$attr$' />", 'more>', '-like>']) {
		checkEndTags(ending);
	}
	for (const tag of protectedElements) {
		checkScope(`<div><${tag}>$x$</${tag} title="one\n\n<div>> $attr$"> PROBE</div>`);
	}
});

test('ancestor end tags restore scope without losing active formatting or raw text', () => {
	for (const parent of ['div', 'section', 'aside', 'blockquote', 'article', 'main', 'details', 'figure', 'fieldset',
		'form', 'header', 'footer', 'h2', 'p', 'ul', 'ul><li', 'dl><dd', 'table><tbody><tr><td', 'button', 'object', 'applet', 'marquee']) {
		const end = parent.split('><').at(-1);
		for (const inner of ['pre', 'pre><span', 'span><pre', 'code', 'pre><code', 'textarea', 'script', 'svg', 'math']) {
			checkScope(`<div><${parent}><${inner}>$x$</${end}> PROBE</div>`);
			checkScope(`<${parent}><${inner}>$x$\n</${end}>\n\nPROBE`);
		}
	}
	for (const tag of ['pre', 'code', 'span', 'svg', 'math']) {
		checkScope(`<form><${tag}>one</form></${tag}>\n\nPROBE`);
	}
	for (const inner of ['<pre><code>', '<code>']) {
		checkScope(`<div>${inner}$x$</div>\n\n$y$</code> PROBE`);
	}
	for (const parent of ['td', 'tr', 'template']) {
		for (const inner of ['code', 'pre']) {
			checkScope(`<div><${parent}><${inner}>$x$</${parent}>\n\nPROBE`);
		}
	}
	checkScope('<section><div><pre>$x$</div>\n\nPROBE\n\n</section>');
	checkScope('<div><pre><div>$x$</div> PROBE</pre></div>');
	checkScope('<div><span><pre>$x$</span> PROBE</div>');
});

test('protected displays cannot consume later Markdown blocks or change their line maps', () => {
	const parser = mdIt({ html: true }).use(mdk, { enableMathInlineInHtml: true, enableMathBlockInHtml: true, enableLatexDelimiters: true, enableBareBlocks: true });
	for (const parent of ['div', 'section', 'details', 'aside']) {
		for (const opener of ['$$', '\\[', '\\begin{equation}']) {
			for (const close of ['</pre>', '<div></pre/></div>', '<div></pre x="a>b"></div>', '<div></pre\n data-a=abc></div>', '']) {
				for (const after of ['# After', '- After', '> After']) {
					const source = `<${parent}><pre>\n\n${opener}\nliteral\n${close}</${parent}>\n\n${after}\n\n$z$`;
					const tokens = parser.parse(source, {});
					const stock = plain.parse(source, {});
					assert.deepEqual(tokens.map(t => [t.type, t.map]), stock.map(t => [t.type, t.map]), source);
					assert.deepEqual(tokens.flatMap(t => t.children ?? t).filter(t => t.tag === 'math').map(t => t.content), ['z'], source);
					cases++;
				}
			}
		}
	}
});

test('Markdown container exits restore the HTML context of subsequent formulas', () => {
	const parsers = [false, true].flatMap(enableMathInlineInHtml => [false, true].map(enableMathBlockInHtml =>
		mdIt({ html: true }).use(mdk, { enableMathInlineInHtml, enableMathBlockInHtml, enableLatexDelimiters: true })));
	const containers = [
		'> <TAG>one\n\nPROBE', '- <TAG>one\n\nPROBE', '1. <TAG>one\n\nPROBE',
		'- <TAG>one\n- PROBE', '1. <TAG>one\n\n2. PROBE', '> <TAG>one\n\n> PROBE',
		'> - <TAG>one\n>\n> PROBE', '- > <TAG>one\n\n  PROBE',
		'# <TAG>one\n\nPROBE', 'Title <TAG>one\n===\n\nPROBE',
		'| <TAG>one | PROBE |\n|---|---|', '| a | b |\n|---|---|\n| <TAG>one | PROBE |',
		'| a |\n|---|\n| <TAG>one |\n\nPROBE',
		'# <TAG>one PROBE', '| a |\n|---|\n| <TAG>one PROBE |',
	];
	for (const tag of ['div', 'section', 'aside', 'details', 'span', 'em', 'b', 'pre', 'code', 'textarea', 'script', 'svg', 'math']) {
		const templates = [...containers];
		if (['div', 'section', 'aside', 'details', 'span'].includes(tag)) {
			templates.push('> <TAG>\n>\n> PROBE', '- <TAG>\n\n  PROBE',
				'<div>outer\n\n> <TAG>one\n\nPROBE\n\n</div>', '<div>outer\n\n> <TAG>one\n\n</div>\n\nPROBE');
		}
		for (const template of templates) {
			const source = template.replace('TAG', tag);
			const ancestors = probeAncestors(parseFragment(plain.render(source)));
			assert.ok(ancestors, source);
			const literal = ancestors.some(protectedAncestor);
			const expected = literal ? [] : [ancestors.some(node => node.tagName === tag || node.tagName === 'div') ? 'z < y' : 'z &lt; y'];
			for (const formula of ['$z &lt; y$', '$$z &lt; y$$', '\\(z &lt; y\\)', '\\[z &lt; y\\]']) {
				const input = source.replace('PROBE', () => formula);
				for (const parser of parsers) {
					const tokens = parser.parse(input, {}).flatMap(token => token.children ?? token);
					assert.deepEqual(tokens.filter(token => token.tag === 'math').map(token => token.content.trim()), expected, input);
					cases++;
				}
			}
		}
	}
});

test('SVG and MathML preserve their text and following siblings', () => {
	for (const tag of ['text', 'tspan', 'textPath']) {
		for (const formula of ['$x$', '$$x$$', '\\(x\\)']) {
			const svg = `<svg><${tag}>${formula}</${tag}><rect/></svg>`;
			literal(svg);
			literal(`<div>${svg}</div>`);
		}
	}
	literal('<math><semantics><mi>x</mi><annotation encoding="application/x-tex">$x$</annotation></semantics></math>');
	literal('<div><svg><svg/><svg><text>$x$</text></svg><text>$y$</text></svg></div>');
	literal('<div><svg/><math/></div>');
});

test('jQuery calls and shell parameters remain literal in prose, HTML and tables', () => {
	const calls = ['$.get', '$.getJSON', '$.ajax', '$.each', '$.Deferred'];
	for (const gap of ['', ' ']) {
		for (const arg of ['this', 'document', 'window', 'element', '"#panel"', "'button'", '".item"', '"ul li"', '"a.active"']) {
			calls.push(`$(${gap}${arg}${gap})`);
		}
	}
	checkCalls(calls, ['; ', ' / ', ', ']);
	for (const first of ['$1', '$?', '$@', '$#', '$HOME', '$name']) {
		for (const last of ['$#', '$?', '$@']) {
			literal(`echo ${first} ${last}`);
		}
	}
	for (const code of ['var $node = $( element );', '$(this).hide(); $("#id").show()', '$(document).ready($.noop)', 'echo "$1" "$#"']) {
		literal(code);
	}
});

test('punctuation next to a formula does not turn it or the next formula into programming syntax', () => {
	const main = mainPlugin && mdIt().use(mainPlugin);
	if (main) {
		main.renderer.rules.math_inline = md.renderer.rules.math_inline;
	}
	for (const [left, right] of [['', ''], [' ', ''], ['', ' '], [' ', ' '], ['\t', '\t']]) {
		const expressions = ['x^2', 'a+b', '\\frac{1}{2}', '\\alpha', '.5', "f'", 'x,', '\\;'];
		// Right padding alone makes these indistinguishable from two calls.
		if (left || !right) {
			expressions.push('(x)', '("x")', '.x');
		}
		for (const expr of expressions) {
			const tex = left + expr + right;
			for (const suffix of ['', '.', ',', '!', '?', '#section', '@user', '(word)', '("note")', '.foo', ';']) {
				const source = `What is $${tex}$${suffix} Next $ y $.`;
				const expected = `<p>What is MATH(${tex})${plain.renderInline(suffix)} Next MATH( y ).</p>\n`;
				assert.equal(md.render(source), expected, source);
				if (main) {
					assert.equal(main.render(source), expected, `main: ${source}`);
				}
				cases++;
			}
		}
		for (const expr of ['(2)(3)', '(a) / (b)', '(x)(y)(z)', '(a) / (b+c)', '(x) y', '(x), y', '(x), (y)', '(x) / y', '(x) y^2', '(x),y', '(u) xy']) {
			const tex = left + expr + right;
			for (const suffix of ['?', '#section', '@user', '!', '(word)', '.foo']) {
				const source = `What is $${tex}$${suffix} Next $ y $.`;
				assert.equal(md.render(source), `<p>What is MATH(${tex})${suffix} Next MATH( y ).</p>\n`, source);
				cases++;
			}
		}
	}
});

test('padding around products and tuples cannot move a delimiter into the following formula', () => {
	for (const expr of ['(x) y', '(x), y', '(x), (y)', '(x) / y', '(x) y^2', '(2) a+b']) {
		for (const pad of [' ', '\t']) {
			for (const template of ['Before PROBE.', '<div>PROBE</div>', '| formula |\n| --- |\n| PROBE |', '[PROBE](url)']) {
				const tex = expr + pad;
				const source = template.replace('PROBE', `$${tex}$ then $ z $`);
				assert.equal(md.render(source), plain.render(template.replace('PROBE', `MATH(${tex}) then MATH( z )`)), source);
				cases++;
			}
		}
	}
});

test('shell and jQuery dollars cannot steal the opener of nearby math', () => {
	const calls = ['$.ajax', '$.get', '$(this)', '$("#id")', '$(document)', '$( element )'];
	const examples = [...calls, 'echo $HOME $?', 'echo $1 $@', 'echo $1 $#', 'var $node = $( element );', 'var $node = $.ajax;',
		'$.get $.ajax', '$("x") $(word)', '$(x) $(word)', '$(this).hide(); $("#id").show()', '$(document).ready($.noop)',
		'$(x).foo', '$(x);', '$(x) and $(word)', '$(x) / $(y)', '$(this) + $(that)', '$(a) / $(b) / $(c)'];
	for (const first of calls) {
		for (const last of calls) {
			for (const gap of [', ', '; ', ' / ']) {
				examples.push(first + gap + last);
			}
		}
	}
	for (const example of examples) {
		for (const template of [`${example} Next PROBE.`, `PROBE then ${example}`, `Try PROBE. ${example} Next PROBE.`, `<div>${example} Next PROBE.</div>`]) {
			for (const tex of ['y', ' y ']) {
				assert.equal(md.render(template.replaceAll('PROBE', `$${tex}$`)), plain.render(template.replaceAll('PROBE', `MATH(${tex})`)), template);
				cases++;
			}
		}
	}
});

function checkCalls(expressions: Iterable<string>, separators: string[]) {
	for (const first of expressions) {
		for (const second of expressions) {
			for (const separator of separators) {
				const code = first + separator + second;
				literal(`| Example |\n| --- |\n| ${code} |`);
				literal(`<div>${code}</div>`);
			}
		}
	}
}

interface TokenizerCase {
	input: string;
	output: [string, ...unknown[]][];
	errors?: unknown[];
	doubleEscaped?: boolean;
	initialStates?: string[];
	lastStartTag?: string;
}

if (upstream) {
	test('HTML tree-construction seeds preserve the context of following Markdown math', () => {
		const inputs = new Set<string>();
		for (const name of ['adoption01', 'adoption02', 'blocks', 'inbody01', 'tables01', 'math', 'svg', 'namespace-sensitivity', 'void-in-phrasing', 'template']) {
			const data = fs.readFileSync(path.join(upstream, 'wpt', `${name}.dat`), 'utf8');
			for (const [, input] of data.matchAll(/^#data\n([\s\S]*?)\n#errors\n/gm)) {
				if (name === 'template' && !input.includes('<form>')) {
					continue;
				}
				inputs.add(input.replace(/^<!doctype html>(?:<body>)?/i, ''));
			}
		}
		assert.ok(inputs.size, 'No WPT tree-construction inputs');
		for (const input of inputs) {
			checkScope(`${input}\n\nPROBE`);
			checkScope(`<div>${input}</div>\n\nPROBE`);
			const positions = new Set<number>();
			for (const tag of input.matchAll(/<\/?[a-z][^>]*>/gi)) {
				positions.add(tag.index!);
				positions.add(tag.index! + tag[0].length);
			}
			for (const pos of positions) {
				const marked = `${input.slice(0, pos)} PROBE ${input.slice(pos)}`;
				checkScope(marked);
				checkScope(`<div>${marked}</div>`);
			}
		}
	});
	test('HTML text-mode character references from html5lib', () => {
		for (const file of ['entities', 'namedEntities', 'numericEntities']) {
			const { tests }: { tests: TokenizerCase[] } = JSON.parse(fs.readFileSync(path.join(upstream, 'tokenizer', `${file}.test`), 'utf8'));
			for (const { input, output, doubleEscaped } of tests) {
				if (!doubleEscaped && input.startsWith('&') && output.length === 1 && output[0][0] === 'Character') {
					const value = output[0][1];
					assert.ok(typeof value === 'string');
					checkReference(input, value);
				}
			}
		}
	});
	test('unmodified CommonMark and markdown-it examples', t => {
		t.diagnostic(checkCompatibility(upstream));
	});
	test('inject all delimiter styles into visible CommonMark text without disturbing surrounding markup', t => {
		const stock = mdIt('commonmark');
		const parser = markFormulas(mdIt('commonmark').use(mdk, { enableLatexDelimiters: true }));
		const baseline = mainPlugin && markFormulas(mdIt('commonmark').use(mainPlugin));
		let probes = 0;
		for (const { markdown, example } of commonMarkExamples(upstream)) {
			if (/[<$]/.test(markdown)) {
				continue;
			}
			for (const word of markdown.matchAll(/\b[a-zA-Z]{2,}\b/g)) {
				// Punctuation on both sides keeps emphasis flanking and block parsing identical.
				const marked = markdown.slice(0, word.index) + ':PROBE:' + markdown.slice(word.index! + word[0].length);
				const tokens = stock.parse(marked, {});
				if (!tokens.some(t => t.children?.some(c => c.type === 'text' && c.content.includes(':PROBE:')))) {
					continue;
				}
				const reference = stock.renderer.render(tokens, stock.options, {});
				for (const [formula, expected] of [['$x_1$', 'INLINE(x_1)'], ['$$x_1$$', 'DISPLAY(x_1)'],
					['\\(x_1\\)', 'INLINE(x_1)'], ['\\[x_1\\]', 'DISPLAY(x_1)']]) {
					const source = marked.replace('PROBE', () => formula);
					const actual = parser.render(source);
					assert.equal(actual, reference.replace('PROBE', expected), `CommonMark ${example}: ${source}`);
					if (baseline && formula.startsWith('$')) {
						assert.equal(actual, baseline.render(source), `main, CommonMark ${example}: ${source}`);
					}
					probes++;
				}
			}
		}
		assert.ok(probes);
		t.diagnostic(`${probes} CommonMark formula insertions`);
	});
	test('mutate upstream start tags, script data and jQuery examples', () => {
		const tags = new Set<string>();
		const endings = new Set<string>();
		for (const file of ['test1', 'test2', 'test3', 'test4', 'domjs']) {
			const { tests }: { tests: TokenizerCase[] } = JSON.parse(fs.readFileSync(path.join(upstream, 'tokenizer', `${file}.test`), 'utf8'));
			for (const t of tests) {
				if (t.doubleEscaped) {
					continue;
				}
				if (t.initialStates?.includes('Script data state') && (!t.lastStartTag || t.lastStartTag === 'script')) {
					scriptData(t.input);
				} else if (!t.initialStates && /^<(?:\?|!(?!--|doctype))/i.test(t.input) && t.output[0]?.[0] === 'Comment') {
					checkDeclaration(t.input.split('>')[0]);
				} else if (!t.initialStates && t.output.some(token => token[0] === 'EndTag')) {
					const end = /<\/[a-z]+([^<]*>)$/i.exec(t.input);
					if (end) {
						endings.add(end[1]);
					}
				} else if (!t.errors && !t.initialStates && t.output.length === 1 && t.output[0][0] === 'StartTag' && t.input.endsWith('>')) {
					tags.add(t.input);
				}
			}
		}
		for (const ending of endings) {
			checkEndTags(ending);
		}
		for (const tag of tags) {
			const pos = tag.endsWith('/>') ? tag.length - 2 : tag.length - 1;
			for (const attr of ['data-probe="$x$"', 'data-$x$', 'data-$x$ class=ok']) {
				const source = `<div>${tag.slice(0, pos)} ${attr}${tag.slice(pos)}text</div>`;
				if (plain.render(source).trim() === source.trim()) {
					// Formatting such as <b> may be reconstructed outside the div.
					assert.equal(md.render(source), plain.render(source), source);
					checkScope(`${source}\n\nPROBE`);
				}
			}
		}
		const expressions = new Set<string>();
		for (const topic of ['on', 'ready', 'jQuery', 'jQuery.ajax', 'jQuery.getJSON', 'each']) {
			const doc = fs.readFileSync(path.join(upstream, 'entries', `${topic}.xml`), 'utf8');
			for (const match of doc.matchAll(/\$(?:\.[a-zA-Z_]\w*|\(\s*(?:[a-zA-Z_]\w*|"[^"<>\n]*"|'[^'<>\n]*')\s*\))/g)) {
				if (!/[\n&|$]/.test(match[0].slice(1))) {
					expressions.add(match[0]);
				}
			}
			for (const line of doc.split('\n')) {
				if (/^var \$\w+ = \$\(/.test(line.trim()) && !/[<>]/.test(line)) {
					literal(line.trim());
				}
			}
		}
		assert.ok(tags.size && endings.size && expressions.size, 'Missing upstream corpus examples');
		checkCalls(expressions, ['; ']);
	});
}
