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
import { checkCompatibility, commonMarkExamples, mainPlugin } from './compatibility.mts';

const plain = mdIt({ html: true, linkify: true });
const md = mdIt({ html: true, linkify: true }).use(mdk, {
	enableMathInlineInHtml: true, enableMathBlockInHtml: true, enableLatexDelimiters: true
});
md.renderer.rules.math_inline = (tokens, i) => `MATH(${tokens[i].content})`;
let cases = 0;
after(t => t.diagnostic(`${cases} Markdown, HTML and programming-dollar controls`));

// Keep the entire Markdown rendering intact, including attributes and whitespace.
// The entity detects stale HTML context even when math resumes successfully.
function literal(source: string) {
	assert.equal(md.render(`${source}\n\n$z &lt; y$`), plain.render(`${source}\n\nMATH(z &lt; y)`), source);
	cases++;
}

test('nested images and all CommonMark reference styles preserve formula text', () => {
	for (const formula of ['$x$', '$$x$$', '<span>$x$</span>', '\\(x\\)', '\\[x\\]', '\\$x\\$', '$x & y$', '$x_{i}$']) {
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

test('tag names, attribute ordering and quoted values protect literal dollars', () => {
	for (const name of ['a', 'SPAN', 'x-widget', 'x.foo-bar', 'x-\u03b1', 'v:shape', ...Array.from('!&?@[{^', ch => `a${ch}`)]) {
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
function probeAncestors(node: DefaultTreeAdapterTypes.Node): string[] | undefined {
	if (defaultTreeAdapter.isTextNode(node) && node.value.includes('PROBE')) {
		return [];
	}
	if ('childNodes' in node) {
		for (const child of node.childNodes) {
			const ancestors = probeAncestors(child);
			if (ancestors) {
				return [node.nodeName, ...ancestors];
			}
		}
	}
}

const protectedElements = ['pre', 'code', 'svg', 'math', 'script', 'style', 'title', 'textarea', 'iframe', 'xmp', 'noembed', 'noframes', 'noscript'];

// Only the probe can become math. Any other dollars are in attributes or
// protected text. In these templates the only Markdown wrapper is a paragraph.
function checkScope(template: string, inline = false) {
	const ancestors = probeAncestors(parseFragment(inline ? plain.renderInline(template) : plain.render(template)));
	assert.ok(ancestors, template);
	const literal = ancestors.some(name => protectedElements.includes(name));
	const inside = ancestors.some(name => name !== '#document-fragment' && name !== 'p');
	const source = template.replace('PROBE', '$z &lt; y$');
	const tokens = (inline ? md.parseInline(source, {}) : md.parse(source, {})).flatMap(token => token.children ?? token);
	assert.deepEqual(tokens.filter(token => token.tag === 'math').map(token => token.content),
		literal ? [] : [inside ? 'z < y' : 'z &lt; y'], source);
	cases++;
}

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
			const literal = ancestors.some(name => protectedElements.includes(name));
			const expected = literal ? [] : [ancestors.includes(tag) || ancestors.includes('div') ? 'z < y' : 'z &lt; y'];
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
	}
});

test('shell and jQuery dollars cannot steal the opener of nearby math', () => {
	const calls = ['$.ajax', '$.get', '$(this)', '$("#id")', '$(document)', '$( element )'];
	const examples = ['echo $HOME $?', 'echo $1 $@', 'echo $1 $#', 'var $node = $( element );', 'var $node = $.ajax;',
		'$.get $.ajax', '$("x") $(word)', '$(x) $(word)'];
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

const upstream = process.env.KATEX_TEST_FIXTURES;
if (upstream) {
	test('HTML tree-construction seeds preserve the context of following Markdown math', () => {
		const inputs = new Set<string>();
		for (const name of ['adoption01', 'adoption02', 'blocks', 'inbody01', 'tables01', 'math', 'svg', 'namespace-sensitivity', 'void-in-phrasing']) {
			const data = fs.readFileSync(path.join(upstream, 'wpt', `${name}.dat`), 'utf8');
			for (const [, input] of data.matchAll(/^#data\n([\s\S]*?)\n#errors\n/gm)) {
				inputs.add(input.replace(/^<!doctype html>(?:<body>)?/i, ''));
			}
		}
		assert.ok(inputs.size, 'No WPT tree-construction inputs');
		for (const input of inputs) {
			checkScope(`<div>${input}</div>\n\nPROBE`);
		}
	});
	test('unmodified CommonMark and markdown-it examples', t => {
		t.diagnostic(checkCompatibility(upstream));
	});
	test('mutate upstream images, start tags, script data and jQuery examples', () => {
		let images = 0;
		for (const { markdown } of commonMarkExamples(upstream)) {
			const marked = markdown.replace('![', '![MARKER ');
			if (!/alt="[^"]*MARKER/.test(plain.render(marked))) {
				continue;
			}
			images++;
			for (const formula of ['$x$', '$$x$$', '<span>$x$</span>', '\\(x\\)', '\\$x\\$']) {
				literal(marked.replace('MARKER', () => formula));
			}
		}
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
		assert.ok(images && tags.size && endings.size && expressions.size, 'Missing upstream corpus examples');
		checkCalls(expressions, ['; ']);
	});
}
