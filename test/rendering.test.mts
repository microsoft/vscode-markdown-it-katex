/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import katex from 'katex';
import MarkdownIt from 'markdown-it';
import plugin from '@vscode/markdown-it-katex';
import { parseFragment, serialize } from 'parse5';

const plain = new MarkdownIt({ html: true });
const md = new MarkdownIt({ html: true }).use(plugin);
const bare = new MarkdownIt().use(plugin, { enableBareBlocks: true });
const html = new MarkdownIt({ html: true }).use(plugin, { enableMathBlockInHtml: true, enableMathInlineInHtml: true });

test('ESM and CommonJS expose the same callable plugin', () => {
	const require = createRequire(import.meta.url);
	const cjs: typeof plugin = require('@vscode/markdown-it-katex');
	assert.equal(cjs, plugin);
	assert.equal(cjs.default, cjs);
	assert.match(require('markdown-it')().use(cjs).render('$a$'), /class="katex"/);
});

// Compare the plugin's wrappers and exact TeX against the installed KaTeX, not a snapshot of its layout.
function typeset(tex: string, displayMode = false) {
	return katex.renderToString(tex, { displayMode });
}

function block(tex: string) {
	return `<p class="katex-block">${typeset(tex, true)}</p>\n`;
}

function embedded(tex: string) {
	return `<span class="katex-block">${typeset(tex, true)}</span>`;
}

test('currency, escaped, empty and unmatched dollars remain Markdown', () => {
	for (const source of [
		'It costs $5.', 'a $ b', 'a $$ b', 'This costs $5.\n\nThat costs $10.', 'This costs $5 and $10.',
		'a $$$$ b', 'a \\$$x$$ b'
	]) {
		assert.equal(md.render(source + '\n'), plain.render(source + '\n'), source);
	}
	for (const parser of [md, html]) {
		const source = '<code>$x</code> `${a}`\n';
		assert.equal(parser.render(source), plain.render(source));
	}
});

test('inline math preserves headings, strips backticks and passes spaces to KaTeX', () => {
	for (const source of ['$1+1 = 2$', '$`1+1 = 2`$']) {
		assert.equal(md.render(source + '\n'), `<p>${typeset('1+1 = 2')}</p>\n`);
	}
	assert.equal(md.render('# The $N$-eigenvalue problem and two applications\n'),
		`<h1>The ${typeset('N')}-eigenvalue problem and two applications</h1>\n`);
	const tex = ' e^{i \\pi} + 1 = 0 ';
	assert.equal(md.render(`Euler's identity: $${tex}$\n`), `<p>Euler's identity: ${typeset(tex)}</p>\n`);
	assert.equal(md.render(`Euler's identity: $$${tex}$$\n`), `<p>Euler's identity: ${embedded(tex)}</p>\n`);
});

test('generated formatting around foreign breakouts preserves surrounding tags and TeX operators', () => {
	for (const root of ['svg', 'math']) {
		for (const wrap of ['*PROBE*', '**PROBE**', '~~PROBE~~', '[*PROBE*](url)', '`code` PROBE', 'label  \nPROBE']) {
			const template = `Before <${root}> ${wrap} </${root}>`;
			for (const expr of ['a*b', 'x_1', 'a<b>c', '\\text{\\&lt;}']) {
				const source = template.replace('PROBE', `$${expr}$`);
				const expected = plain.render(template).replace('PROBE', () => typeset(expr));
				assert.equal(md.render(source), expected, source);
			}
		}
	}
});

test('standalone and embedded displays use different wrappers', () => {
	assert.equal(md.render('$$1+1 = 2$$\n'), block('1+1 = 2\n'));
	assert.equal(md.render('$$ 1+1 = 2 $$\n'), block('1+1 = 2 \n'));
	assert.equal(md.render('a $$1+1 = 2$$ b\n'), `<p>a ${embedded('1+1 = 2')} b</p>\n`);
	assert.equal(md.render('$$A$$ $$B$$\n'), `<p>${embedded('A')} ${embedded('B')}</p>\n`);
	const tex = String.raw`\sqrt{\frac{1}{N-1} \sum_{i=1}^N (x_i - \overline{x})^2}`;
	assert.equal(md.render(`$$\n${tex}\n$$ {#eq-stddev}\n`), block(tex + '\n'));
});

test('single-dollar environments are displayed even when bare parsing is enabled', () => {
	const align = String.raw`\begin{align}
\dot{x} & = \sigma(y-x) \\
\dot{y} & = \rho x - y - xz \\
\dot{z} & = -\beta z + xy
\end{align}`;
	assert.equal(md.render(`$${align}$\n`), `<p>${typeset(align, true)}</p>\n`);
	const equation = String.raw`\begin{equation}
\begin{split}   a &=b+c\\
      &=e+f
\end{split}
\end{equation}`;
	for (const parser of [md, bare]) {
		assert.equal(parser.render(`pre $${equation}$ post\n`), `<p>pre ${typeset(equation, true)} post</p>\n`);
	}
});

test('bare blocks are opt-in and can immediately follow prose', () => {
	const equation = '\\begin{equation}\n2\n\\end{equation}';
	const source = `start\n\n${equation}\n\nend\n`;
	assert.equal(md.render(source), plain.render(source));
	assert.equal(bare.render(source), `<p>start</p>\n${block(equation)}<p>end</p>\n`);
	const align = String.raw`\begin{align} \mathbf{A} \end{align}`;
	assert.equal(bare.render(`Start\n\n${align}\n\nEnd\n`), `<p>Start</p>\n${block(align)}<p>End</p>\n`);
	const split = String.raw`\begin{equation}
\begin{split}
a = b \\
c = c
\end{split}
\end{equation}`;
	for (const tex of [equation, split]) {
		assert.equal(bare.render(`start\n${tex}\nend\n`), `<p>start${embedded(tex)}\nend</p>\n`);
	}
	const cases = String.raw`\begin{equation}
f(x) = \begin{cases}
1 & \text{if ...} \\
1 & \text{otherwise}
\end{cases}
\end{equation}`;
	assert.equal(bare.render(`Consider\n${cases}\n`), `<p>Consider${embedded(cases)}</p>\n`);
});

test('bare displays preserve their parent, adjacent equations and trailing Markdown in the DOM', () => {
	const dom = (html: string) => serialize(parseFragment(html));
	for (const tex of ['\\begin{equation}x\\end{equation}', '\\begin{equation}\n\\begin{split}a&=b\\end{split}\n\\end{equation}']) {
		assert.equal(dom(bare.render(`${tex}\n${tex}`)), dom(block(tex) + block(tex)));
		assert.equal(dom(bare.render(`${tex}\nbefore\n${tex}`)), dom(`${block(tex)}<p>before${embedded(tex)}</p>\n`));
		for (const [prefix, indent] of [['', ''], ['> ', '> '], ['- ', '  ']]) {
			const wrap = (s: string) => prefix + s.replaceAll('\n', '\n' + indent);
			for (const [src, expected] of [
				[`before\n${tex}\nafter`, 'beforeMATH\nafter'],
				[`before\n${tex} after $y$`, 'beforeMATH after $y$'],
				[`before\n${tex}\n${tex}\nafter`, 'beforeMATHMATH\nafter'],
				[`${tex} after $y$`, 'MATH after $y$'],
			]) {
				assert.equal(dom(bare.render(wrap(src))), dom(md.render(wrap(expected)).replaceAll('MATH', () => embedded(tex))), src);
			}
		}
	}
});

test('bare environments in image descriptions preserve TeX and only actual Markdown line breaks', () => {
	for (const tex of ['\\begin{equation}x\\end{equation}', '\\begin{align}a &= b\\\\c &= d\\end{align}']) {
		for (const prefix of ['', '\n', 'caption\n', 'caption \n', 'caption  \n', 'caption\\\n', 'caption\\\\\n']) {
			for (const image of ['![LABEL](plot.png)', '![LABEL][ref]\n\n[ref]: plot.png', '![outer ![LABEL](plot.png)](outer.png)']) {
				for (const label of [`${prefix}FORMULA`, `${prefix}FORMULA\nFORMULA after`]) {
					const template = image.replace('LABEL', label);
					const source = template.replaceAll('FORMULA', tex);
					assert.equal(bare.render(source), plain.render(template).replaceAll('FORMULA', plain.utils.escapeHtml(tex)), source);
				}
			}
		}
	}
});

test('unmatched or mismatched bare environments preserve line breaks and following Markdown', () => {
	for (const body of ['\\begin{equation}x', '\\begin{equation}x\\end{align}', '\\begin{equation}\\begin{split}x\\end{equation}',
		'\\begin{equation}x\\\\end{equation}', '\\begin{equation}x % \\end{equation}']) {
		for (const prefix of ['', 'before\n', '> before\n> ', '- before\n  ']) {
			const source = `${prefix}${body}\n\n# After\n\n$z$`;
			assert.equal(bare.render(source), md.render(source), source);
		}
	}
});

test('nested and adjacent environments do not terminate a bare block early', () => {
	const gather = String.raw`\begin{gather}
        H(x)=\log{\left(\sqrt{2} \right)}h_1(x)+\log{\left(\frac{\sqrt{15}}{3} \right)}h_2(x)+\log{\left(\frac{\sqrt{21}}{3} \right)}h_3(x)
        \\
         \displaystyle
   h_1(x)=\begin{cases}
    1 \ & \mathrm{if} \  x>=5.5 \\
    -1 \ &\mathrm{if} \  x<5.5
    \end{cases}
    ,\quad \displaystyle
   h_2(x)=\begin{cases}
    -1 \ & \mathrm{if} \  x>=4.5 \\
    1 \ &\mathrm{if} \  x<4.5
    \end{cases}
    ,\quad \displaystyle
   h_3(x)=\begin{cases}
    1 \ & \mathrm{if} \  x>=3.5 \\
    -1 \ &\mathrm{if} \  x<3.5
    \end{cases}
\end{gather}`;
	assert.equal(bare.render(`before\n\n${gather}\n\nafter\n`), `<p>before</p>\n${block(gather)}<p>after</p>\n`);
	const matrix = String.raw`\begin{equation}
\mathbf{Ha}=\begin{bmatrix}\alpha\\0\\\vdots\\0\end{bmatrix}=\alpha\begin{bmatrix}1\\0\\\vdots\\0\end{bmatrix}=\alpha\mathbf{e}_1
\end{equation}`;
	assert.equal(bare.render(`${matrix}\n\nx $\\mathbf{H}$ y\n`), `${block(matrix)}<p>x ${typeset('\\mathbf{H}')} y</p>\n`);
});

test('math fences preserve line breaks and leave ordinary code alone', () => {
	const fenced = new MarkdownIt({ html: true }).use(plugin, { enableFencedBlocks: true });
	for (const [marker, gap] of [['```', '\n\n'], ['~~~', '\n\n'], ['```', '\n']]) {
		const source = `start${gap}${marker}math\n2\n${marker}${gap}end\n`;
		assert.equal(fenced.render(source), `<p>start</p>\n${block('2\n')}<p>end</p>\n`);
	}
	for (const tex of ['f(x) = ax^2 +\nbx + c\n', 'f(x) = ax^2 + bx + c \\\\\ny = mx + b\n']) {
		assert.equal(fenced.render('```math\n' + tex + '```\n'), block(tex));
	}
	const code = 'start\n```\nf(x) = 2*x\n```\nend\n';
	assert.equal(fenced.render(code), plain.render(code));
});

test('inline and display math preserve list markup and intervening Markdown', () => {
	const list = (...items: string[]) => `<ol>\n${items.map(item => `    <li>${item}</li>\n`).join('')}</ol>`;
	for (const [source, expected] of [
		[list('$$x$$'), list(embedded('x'))],
		[list('$x$'), list(typeset('x'))],
		[list('$x$', '$$y$$'), list(typeset('x'), embedded('y'))],
		[list('$$x$$', '$$y$$'), list(embedded('x'), embedded('y'))],
		[list('$x$', '$y$'), list(typeset('x'), typeset('y'))],
	]) {
		assert.equal(html.render(`start\n\n${source}\n\nend\n`), `<p>start</p>\n${expected}\n<p>end</p>\n`);
	}
	assert.equal(html.render(`${list('$$x$$')}\n\nmiddle\n\n${list('$$y$$')}\n`),
		`${list(embedded('x'))}\n<p>middle</p>\n${list(embedded('y'))}\n`);
});
