/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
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

test('the five syntax switches compose independently with Markdown HTML enabled and disabled', () => {
	const tex = '\\begin{equation}e\\end{equation}';
	const fence = '~~~math\nf\n~~~';
	const formulas = '$a$ $$b$$ \\(c\\) \\[d\\]';
	const raw = `<div>${formulas}</div>`;
	const source = [`Before ${formulas}`, raw, tex, fence, `\`${formulas}\``, '$z$'].join('\n\n');
	for (const html of [false, true]) {
		const stock = new MarkdownIt({ html });
		for (let mask = 0; mask < 32; mask++) {
			const options = {
				enableLatexDelimiters: !!(mask & 1), enableBareBlocks: !!(mask & 2), enableFencedBlocks: !!(mask & 4),
				enableMathInlineInHtml: !!(mask & 8), enableMathBlockInHtml: !!(mask & 16)
			};
			const parser = new MarkdownIt({ html }).use(plugin, options);
			const inline = (inHtml: boolean) => {
				const single = !inHtml || options.enableMathInlineInHtml;
				const display = !inHtml || options.enableMathBlockInHtml;
				return [single ? typeset('a') : '$a$', display ? embedded('b') : '$$b$$',
					single && options.enableLatexDelimiters ? typeset('c') : inHtml ? '\\(c\\)' : '(c)',
					display && options.enableLatexDelimiters ? embedded('d') : inHtml ? '\\[d\\]' : '[d]'].join(' ');
			};
			const expected = `<p>Before ${inline(false)}</p>\n`
				+ (html ? `<div>${inline(true)}</div>\n` : `<p>&lt;div&gt;${inline(false)}&lt;/div&gt;</p>\n`)
				+ (options.enableBareBlocks ? block(tex) : stock.render(tex))
				+ (options.enableFencedBlocks ? block('f\n') : stock.render(fence))
				+ stock.render(`\`${formulas}\``) + `<p>${typeset('z')}</p>\n`;
			assert.equal(parser.render(source), expected, JSON.stringify({ html, ...options }));
		}
	}
});

test('custom KaTeX receives exact TeX and display mode once per rendered formula, not for code or alt text', t => {
	const renderToString = t.mock.fn(katex.renderToString);
	const parser = new MarkdownIt().use(plugin, { katex: { ...katex, renderToString }, enableFencedBlocks: true, enableBareBlocks: true });
	const tex = '\\begin{equation}d\\end{equation}';
	const source = `$a$ and $$b$$ \`$code$\` ![$alt$](img)\n\n$$c$$\n\nBefore\n${tex}\n\n~~~math\ne\n~~~`;
	parser.render(source);
	assert.deepEqual(renderToString.mock.calls.map(({ arguments: [input, options] }) => [input, options?.displayMode]), [
		['a', false], ['b', true], ['c\n', true], [tex, true], ['e\n', true]
	]);
});

test('malformed TeX is escaped, preserves the next formula and respects KaTeX error handling', t => {
	const tex = `\\unknown{<&>"'}`;
	const log = t.mock.method(console, 'log', () => {});
	const strict = new MarkdownIt().use(plugin, { throwOnError: true, enableFencedBlocks: true });
	for (const source of [`$${tex}$`, `before $$${tex}$$`, `$$${tex}$$`, `~~~math\n${tex}\n~~~`]) {
		const result = strict.render(`${source}\n\n$z$`);
		assert.match(result, /katex-error" title="\\unknown\{&lt;&amp;&gt;&quot;&#039;\}\s*">/);
		assert.ok(result.endsWith(`<p>${typeset('z')}</p>\n`), source);
	}
	assert.equal(log.mock.callCount(), 4);
	const relaxed = new MarkdownIt().use(plugin, { throwOnError: false });
	assert.equal(relaxed.renderInline('$\\unknown$'), katex.renderToString('\\unknown', { throwOnError: false }));
	assert.equal(log.mock.callCount(), 4);
});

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

test('bare, dollar and bracket displays preserve starred and unstarred AMS environments', () => {
	const parser = new MarkdownIt().use(plugin, { enableBareBlocks: true, enableLatexDelimiters: true });
	for (const [environment, body] of [
		['equation', 'x'], ['gather', 'x\\\\y'], ['align', 'x&=1\\\\y&=2'], ['alignat', '{2}x&=1& y&=2']
	]) {
		for (const name of [environment, `${environment}*`]) {
			const tex = `\\begin{${name}}${body}\\end{${name}}`;
			assert.equal(parser.render(tex), block(tex), tex);
			for (const source of [`$$${tex}$$`, `\\[${tex}\\]`]) {
				assert.equal(parser.render(source), block(tex + '\n'), source);
			}
		}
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

for (const [kind, prefixes] of [
	['ordinary and escaped breaks', ['', '\n', 'caption\n', 'caption \n', 'caption\\\n', 'caption\\\\\n']],
	['two-space hard breaks', ['caption  \n']]
] as const) {
	test(`bare environments in image descriptions preserve TeX and ${kind}`, () => {
		for (const prefix of prefixes) {
			for (const tex of ['\\begin{equation}x\\end{equation}', '\\begin{align}a &= b\\\\c &= d\\end{align}']) {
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
}

for (const [kind, gaps] of [
	['horizontal whitespace', [['', ''], [' ', '\t'], ['\t ', ' ']]],
	['line breaks before braces', [['', '\n'], ['\n', ''], ['\n', '\n'], [' \t\n', '\n ']]],
	['comments before braces', [['% name\n', ''], ['', '% name\n']]]
] as const) {
	test(`standalone and embedded bare environments accept TeX ${kind}`, () => {
		const failures: string[] = [];
		for (const [begin, end] of gaps) {
			for (const body of ['x', 'x\\%+y', 'x% \\end{equation}\n+y', '\\begin{split}a&=1\\\\[4pt]\nb&=2\\end{split}']) {
				const tex = `\\begin${begin}{equation}\n${body}\n\\end${end}{equation}`;
				const lines = tex.split('\n').length;
				typeset(tex, true);
				for (const [prefix, indent] of [['', ''], ['> ', '> '], ['- ', '  '], ['> - ', '>   ']]) {
					for (const before of ['', 'Before\n']) {
						const source = prefix + `${before}${tex}\n${tex}`.replaceAll('\n', '\n' + indent) + '\n\n# After';
						const tokens = bare.parse(source, {});
						const formulas = tokens.flatMap(t => t.children ?? t).filter(t => t.tag === 'math');
						const expected = [0, 1].map(i => before ? ['math_inline_bare_block', tex, null]
							: ['math_block', tex, [i * lines, (i + 1) * lines]]);
						const heading = 2 * lines + (before ? 2 : 1);
						if (!isDeepStrictEqual(formulas.map(t => [t.type, t.content, t.map]), expected)
							|| !tokens.some(t => t.type === 'heading_open' && t.map?.[0] === heading)) {
							failures.push(source);
						}
					}
				}
			}
		}
		assert.equal(failures.length, 0, failures[0]);
	});
}

function checkBareEnvironments(expressions: string[]) {
	const failures: string[] = [];
	for (const tex of expressions) {
		for (const [source, expected] of [[tex, block(tex)], [`Before\n${tex}`, `<p>Before${embedded(tex)}</p>\n`]]) {
			if (bare.render(source) !== expected) {
				failures.push(source);
			}
		}
	}
	assert.equal(failures.length, 0, failures[0]);
}

test('bare matrix superscripts, subscripts and operators belong to the equation, not the following prose', () => {
	const matrix = '\\begin{bmatrix}a&b\\\\c&d\\end{bmatrix}';
	checkBareEnvironments(['^T', '_{i}', '^{T_{x}}', '\\cdot v', ' + y', ' + \\frac{1}{2}', ' + \\frac {1} {2}',
		' + \\sqrt {x}', ' + \\sqrt[3]{x}', ' + \\mathbf {x}', '^{\\{a\\}}', ` + ${matrix}`, `${matrix} = 11`,
		' + \\frac12', ' + \\frac 1 2', ' + \\frac{x}2', ' + \\sqrt[3]x', ' + \\mathbf x', ' = 2x',
		' + \\left(a+b\\right)', ' + \\sum_{i=1}^n x_i']
		.map(suffix => matrix + suffix));
	checkBareEnvironments([`${matrix}.`, `${matrix}^T,`, `${matrix}${matrix} = 11.`]);
	assert.equal(bare.render(`Before\n${matrix}, then $z$`), `<p>Before${embedded(matrix)}, then ${typeset('z')}</p>\n`);
	assert.equal(bare.render(`Before\n${matrix}.  \nNext`), `<p>Before${embedded(`${matrix}.`)}<br>\nNext</p>\n`);
	for (const suffix of [' + 2nd example', ' + 22nd example', ' + \\frac{1}', ' + \\sqrt[3]', ' + \\frac 1 after']) {
		assert.equal(bare.render(matrix + suffix), `<p>${embedded(matrix)}${suffix}</p>\n`);
	}
	assert.equal(bare.render(`${matrix} + \\frac12 after $y$`), `<p>${embedded(`${matrix} + \\frac12`)} after ${typeset('y')}</p>\n`);
	assert.equal(bare.render(`${matrix}% $y$ **note**`), block(`${matrix}% $y$ **note**\n`));
	assert.equal(bare.render(`Before\n${matrix}% $y$\n$z$`), `<p>Before${embedded(`${matrix}% $y$\n`)}\n${typeset('z')}</p>\n`);
	for (const suffix of ['^{unfinished', '^{x\\\nnext}', ' + {x $y$']) {
		assert.equal(bare.render(matrix + suffix), md.render(`MATRIX${suffix}`).replace('MATRIX', () => embedded(matrix)));
	}
});

test('bare continuations keep complete commands and leave incomplete arguments to Markdown', () => {
	const matrix = '\\begin{bmatrix}1\\end{bmatrix}';
	checkBareEnvironments([
		'\\operatorname*{rank}(A)', '\\operatorname *{rank}(A)', '\\operatorname{rank}(A)', '\\operatorname*{argmax}_{x} f',
		'\\verb|x|', '\\verb*+x y+', '\\verb|%$|^2 = y', '\\verb!\\end{bmatrix}!', '\\text{\\verb|}|}',
		'\\hspace*{1em}x', '\\xrightarrow[b]{a}', '\\smash[b]{x}', '\\cfrac[l]{1}{2}', '\\cfrac [r] 12'
	].map(command => `${matrix} + ${command}`));
	for (const command of ['\\operatorname*{rank}(A)', '\\verb|x|', '\\alpha']) {
		const tex = `${matrix} + ${command}`;
		assert.equal(bare.render(`${tex} *then* $y$`), `<p>${embedded(tex)} <em>then</em> ${typeset('y')}</p>\n`);
	}
	for (const command of ['\\operatorname', '\\operatorname*', '\\operatorname*{rank', '\\verb', '\\verb|x', '\\verb|x\nnext|',
		'\\xrightarrow[b] after', '\\stackrel{a} after', '\\cfrac1 after', '\\cfrac[l]{1}', '\\alpha\\overline',
		'\\textcolor{red}x\\frac{1}', '\\overline{x%}', '\\sqrt[{x]', '\\rule[1em]{2em}', '\\rule{1em}x',
		'\\genfrac{(}{)}{0pt}{}after', '\\genfrac{(}{)}0pt{}xy', '\\textcolor{red}after', '\\sqrt xy']) {
		const suffix = ` + ${command}\nNext $y$`;
		assert.equal(bare.render(matrix + suffix), md.render(`MATRIX${suffix}`).replace('MATRIX', () => embedded(matrix)), command);
	}
});

test('bare commands require all their arguments before extending a display', () => {
	const matrix = '\\begin{bmatrix}1\\end{bmatrix}';
	const commands = [
		['\\overline', '{xy}'], ['\\underline', ' x'], ['\\widehat', '{x}'], ['\\underbrace', '{a+b}'],
		['\\boxed', '{x}'], ['\\cancel', '{x}'], ['\\phantom', '{x}'], ['\\textbf', '{word}'], ['\\bm', '{x}'],
		['\\textcolor', '{red}', 'xy'], ['\\colorbox', '{blue}', 'xy'], ['\\fcolorbox', '{red}', '{blue}', 'xy'],
		['\\mathchoice', '{1}', '{2}', '{3}', '{4}'], ['\\genfrac', '{(}', '{)}', '{0pt}', '{}', '{1}', '{2}'],
		['\\xleftrightarrow[b]', '{a}'], ['\\rule[1em]', '{2em}', '{3em}'], ['\\raisebox', '{1em}', '{x}'],
		['\\sqrt[{]}]', '{x}'], ['\\textcolor', '{red}', '{\\overline{x}}'], ['\\frac', ' x', 'y'],
	];
	checkBareEnvironments([...commands.map(parts => parts.join('')), '\\textcolor{red} x', '\\textcolor{red}xy^2',
		'\\textcolor{red}\\alpha', '\\color{red}xy', '\\mathchoice1234', '\\cfrac[l]xy', '\\sqrt\\frac12',
		'\\genfrac(){}{}xy', '\\genfrac\\langle\\rangle{0pt}0xy', '\\rule1em2em', '\\kern1em x']
		.map(command => `${matrix} + ${command}`));
	for (const parts of commands) {
		for (let i = 1; i < parts.length; i++) {
			const suffix = ` + ${parts.slice(0, i).join('')}`;
			for (const tail of ['', ' after $z$', '\nNext $z$']) {
				const expected = md.render(`MATRIX${suffix}${tail}`).replace('MATRIX', () => embedded(matrix));
				assert.equal(bare.render(matrix + suffix + tail), expected, suffix + tail);
			}
		}
		const tex = `${matrix} + ${parts.join('')}`;
		assert.equal(bare.render(`${tex} after $z$`), `<p>${embedded(tex)} after ${typeset('z')}</p>\n`, tex);
	}
});

test('verbatim TeX inside bare equations cannot start comments or open or close environments', () => {
	checkBareEnvironments(['\\verb|%|', '\\verb*+%+', '\\verb|\\end{equation}|', '\\verb`\\begin{x}`']
		.map(body => `\\begin{equation}${body}\\end{equation}`));
});

test('bare commands respect Markdown indentation, container ends and non-TeX whitespace', () => {
	const tex = '\\begin{equation}x\\end{equation}';
	const lazy = '> \\begin{matrix}\na&b\\\\\n> - c&d\n> \\end{matrix}';
	assert.equal(bare.render(lazy), `<blockquote>\n${block('\\begin{matrix}\na&b\\\\\n- c&d\n\\end{matrix}')}</blockquote>\n`);
	for (const indent of [' ', '  ', '   ']) {
		assert.equal(bare.render(indent + tex), block(tex));
	}
	for (const body of ['    ' + tex, '\t' + tex, '> \\begin{equation}x\n\n\\end{equation}',
		'- \\begin{equation}x\n- \\end{equation}', '\\begin{equation}x\\end\n# Title\n{equation}',
		'\\begin{equation}x\\end\u00a0{equation}', '\\begin{equation}x\\end\u2003{equation}',
		'\\begin%{\n> {matrix}x\\end{matrix}', '\\begin{matrix}x % \\end{matrix}\n\n# Heading\n\n~~~\n\\end{matrix}\n~~~']) {
		const source = `${body}\n\n# After\n\n$z$`;
		assert.equal(bare.render(source), md.render(source), source);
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

test('only a complete math info string overrides the host fence renderer', () => {
	const parser = new MarkdownIt();
	parser.renderer.rules.fence = (tokens, i) => `CODE(${tokens[i].info}:${tokens[i].content})\n`;
	parser.use(plugin, { enableFencedBlocks: true });
	for (const marker of ['```', '~~~~']) {
		for (const info of ['math', ' Math ', '\tMATH']) {
			assert.equal(parser.render(`${marker}${info}\nx\n${marker}`), block('x\n'));
		}
		for (const info of ['', 'latex', 'maths', 'math title', 'js']) {
			assert.equal(parser.render(`${marker}${info}\n$x$\n${marker}`), `CODE(${info}:$x$\n)\n`);
		}
	}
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
