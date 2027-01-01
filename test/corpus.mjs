/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import mdIt from 'markdown-it';
import mdk from '@vscode/markdown-it-katex';
import { defaultTreeAdapter, html, Parser, parseFragment, serialize, TokenizerMode } from 'parse5';

const plain = mdIt({ html: true, linkify: true });
const md = mdIt({ html: true, linkify: true }).use(mdk, {
	enableMathInlineInHtml: true, enableMathBlockInHtml: true, enableLatexDelimiters: true
});
/** @type {import('markdown-it/lib/renderer.js').RenderRule} */
const markMath = (tokens, i) => `MATH(${tokens[i].content})`;
md.renderer.rules.math_inline = markMath;
let cases = 0;

// Keep the entire Markdown rendering intact, including attributes and whitespace.
// The entity detects stale HTML context even when math resumes successfully.
/** @param {string} source */
function literal(source) {
	assert.equal(md.render(`${source}\n\n$z &lt; y$`), plain.render(`${source}\n\nMATH(z &lt; y)`), source);
	cases++;
}

// CommonMark image shapes, including nested images and shortcut references.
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

// Vary tag-name characters, whitespace and attribute ordering independently,
// following the html5lib tokenizer start-tag fixtures.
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

// Move the block boundary independently of the start of the nested tag.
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

// Only omit end tags when the reference parser constructs the same tree.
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

// Pair the selector, object and property forms from the jQuery API examples.
const calls = ['$.get', '$.getJSON', '$.ajax', '$.each', '$.Deferred'];
for (const gap of ['', ' ']) {
	for (const arg of ['this', 'document', 'window', 'element', '"#panel"', "'button'", '".item"', '"ul li"', '"a.active"']) {
		calls.push(`$(${gap}${arg}${gap})`);
	}
}
/** @param {Iterable<string>} expressions @param {string[]} separators */
function checkCalls(expressions, separators) {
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
checkCalls(calls, ['; ', ' / ', ', ']);
for (const first of ['$1', '$?', '$@', '$#', '$HOME']) {
	for (const last of ['$#', '$?', '$@']) {
		literal(`echo ${first} ${last}`);
	}
}
for (const code of ['var $node = $( element );', '$(this).hide(); $("#id").show()', '$(document).ready($.noop)', 'echo "$1" "$#"']) {
	literal(code);
}

// Optionally replay the mutations against the upstream corpora, without
// downloading third-party data during the normal test run.
const [spec, tokenizer, entries] = process.argv.slice(2);
if (spec || tokenizer || entries) {
	assert.ok(spec && tokenizer && entries, 'Usage: node test/corpus.mjs <spec.json> <tokenizer directory> <entries directory>');
	const examples = JSON.parse(fs.readFileSync(spec, 'utf8'));
	let images = 0;
	for (const { markdown } of examples) {
		const marked = markdown.replace('![', '![MARKER ');
		if (!/alt="[^"]*MARKER/.test(plain.render(marked))) {
			continue;
		}
		images++;
		for (const formula of ['$x$', '$$x$$', '<span>$x$</span>', '\\(x\\)', '\\$x\\$']) {
			literal(marked.replace('MARKER', () => formula));
		}
	}
	const tags = new Set();
	for (const n of [1, 2, 3, 4]) {
		const { tests } = JSON.parse(fs.readFileSync(path.join(tokenizer, `test${n}.test`), 'utf8'));
		for (const t of tests) {
			if (!t.errors && !t.doubleEscaped && !t.initialStates && t.output.length === 1 && t.output[0][0] === 'StartTag' && t.input.endsWith('>')) {
				tags.add(t.input);
			}
		}
	}
	for (const tag of tags) {
		const pos = tag.endsWith('/>') ? tag.length - 2 : tag.length - 1;
		for (const attr of ['data-probe="$x$"', 'data-$x$', 'data-$x$ class=ok']) {
			const source = `<div>${tag.slice(0, pos)} ${attr}${tag.slice(pos)}text</div>`;
			if (plain.render(source).trim() === source.trim()) {
				literal(source);
			}
		}
	}
	const expressions = new Set();
	for (const topic of ['on', 'ready', 'jQuery', 'jQuery.ajax', 'jQuery.getJSON', 'each']) {
		const doc = fs.readFileSync(path.join(entries, `${topic}.xml`), 'utf8');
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
	assert.ok(images && tags.size && expressions.size, 'Missing upstream corpus examples');
	checkCalls(expressions, ['; ']);
}
console.log(`${cases} Markdown, HTML and programming-dollar controls passed.`);
