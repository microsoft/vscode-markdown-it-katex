# Markdown-it Katex

Markdown It plugin that adds [KaTeX](https://github.com/Khan/KaTeX) rendering. This is used by VS Code to render math in Markdown.

Originally forked from [@iktakahiro/markdown-it-katex](https://github.com/iktakahiro/markdown-it-katex)

## Development

Development requires Node.js 24.23.0 or newer and npm 11.21.3 or newer. The
`.nvmrc` selects the minimum supported Node.js release so that it remains
tested. With nvm installed, set up the repository and run its checks with:

```bash
nvm use
npm ci
npm run compile
npm test
```

The repository configuration enforces these minimum tool versions, a seven-day
minimum package release age, and explicit approval for dependency lifecycle
scripts.

`npm test` type-checks the tests and import declarations, then runs the TypeScript
tests directly with Node. It works offline after installation. Rendering tests
compare the plugin's wrappers and TeX with the installed KaTeX rather than
storing snapshots of KaTeX's internal markup.

The angle tests vary spacing at each token boundary and compare formulas with
HTML-disabled parsing and genuine tags with plain markdown-it. The corpus uses
parse5's tokenizer modes and HTML trees to test text-only elements, escaped
script data, split tags and end tags implied by a sibling or ancestor.
The corpus inserts formulas between tags as well as after complete fragments,
and checks entity decoding against the formula's ancestors in stock markdown-it
output. It covers generated paragraphs, code blocks, links, line breaks and
formatting, foreign content, form and template boundaries, and malformed markup.
Stateful inline rules check reference numbering inside and around formulas.
Rendering tests also check the parsed DOM around bare equations so that browser
repairs to invalid nested paragraphs are visible.

The suite exercises all combinations of the five syntax switches with Markdown
HTML on and off. It checks incomplete editor input, list and quote source maps,
link labels, TeX whitespace and comments, custom renderers and parse errors.
Scaling tests count tag visits and line reads on increasingly nested or
incomplete inputs, independent of machine speed.

[CI](.github/workflows/npm.yml) runs on pull requests and pushes to `main`.
It runs the full suite on markdown-it 12.3.0, 13.0.2, the locked version
and VS Code's version (14.3.3). Set either environment
variable before `npm test` to repeat the corresponding CI check locally:

- `KATEX_TEST_BASELINE`: path to `dist/index.js` in a compiled checkout of
  `main` for comparisons of dollar-delimited angles, spacing, punctuation
  and formulas in Markdown formatting, links and tables.
- `KATEX_TEST_FIXTURES`: directory containing CommonMark's `spec.json`, the
  `markdown-it` fixture directory, html5lib's `tokenizer`, the jQuery API's
  `entries` and `wpt` with the selected Web Platform Tests HTML tree-construction
  `.dat` files. Tests compare unmodified Markdown examples with stock markdown-it
  in default and HTML math modes. They insert all four delimiter styles into
  CommonMark text and check the surrounding markup, check html5lib text references and
  insert math into upstream examples to verify where it renders and where
  it stays literal. Use the versions pinned in the workflow.

## Usage

Install markdown-it

```bash
npm install markdown-it
```

Install the plugin

```bash
npm install @vscode/markdown-it-katex
```

Use it with ES modules or TypeScript:

```javascript
import MarkdownIt from "markdown-it";
import mk from "@vscode/markdown-it-katex";

const md = new MarkdownIt().use(mk);
```

Or with CommonJS:

```javascript
const md = require("markdown-it")();
const mk = require("@vscode/markdown-it-katex");

md.use(mk);

// double backslash is required for javascript strings, but not html input
const result = md.render("# Math Rulez! \n  $\\sqrt{3x-1}+(1+x)^2$");
```

Include the KaTeX stylesheet in your html:

```html
<link
  rel="stylesheet"
  href="https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.css"
/>
```

If you're using the default markdown-it parser, I also recommend the [github stylesheet](https://github.com/sindresorhus/github-markdown-css):

```html
<link
  rel="stylesheet"
  href="https://cdnjs.cloudflare.com/ajax/libs/github-markdown-css/4.0.0/github-markdown.min.css"
/>
```

`KaTeX` options can be supplied with the second argument to use.

```javascript
md.use(mk, { throwOnError: false, errorColor: " #cc0000" });
```

## Examples

### Inline

Surround your LaTeX with a single `$` on each side for inline rendering.

```latex
$\sqrt{3x-1}+(1+x)^2$
```

### Block

Use two (`$$`) for block rendering. This mode uses bigger symbols and centers
the result.

```latex
$$\begin{array}{c}

\nabla \times \vec{\mathbf{B}} -\, \frac1c\, \frac{\partial\vec{\mathbf{E}}}{\partial t} &
= \frac{4\pi}{c}\vec{\mathbf{j}}    \nabla \cdot \vec{\mathbf{E}} & = 4 \pi \rho \\

\nabla \times \vec{\mathbf{E}}\, +\, \frac1c\, \frac{\partial\vec{\mathbf{B}}}{\partial t} & = \vec{\mathbf{0}} \\

\nabla \cdot \vec{\mathbf{B}} & = 0

\end{array}$$
```

### Using your own version of KaTeX

```js
import MarkdownIt from "markdown-it";
import mk from "@vscode/markdown-it-katex";
import katex from "katex";

// Load some katex extensions
import "katex/contrib/mhchem";
import "katex/contrib/copy-tex";

const md = new MarkdownIt();
md.use(mk, { katex });

const result = md.render("# Math Rulez! \n  $\\sqrt{3x-1}+(1+x)^2$");
const chemResult = md.render("$\\ce{Hg^2+ ->[I-] HgI2 ->[I-] [Hg^{II}I4]^2-}$");
console.log(result);
console.log(chemResult);
```

## Syntax

Common programming expressions such as `$(this).hide(); $("#id").show()`,
`$.get, $.ajax` and `echo $1 $#` stay literal. Complete formulas such as
`$("x")$` and `$.x$` render, as do padded products and tuples such as
`$(x) y $` and `$(x), (y) $` and formulas followed by punctuation,
such as `What is $ x^2 $?` and `What is $(2)(3)$?`. Escape a literal dollar sign as `\$` or put
code in backticks to avoid ambiguity.

A display formula on the line immediately after list item text stays in that item.
Leave a blank line before an unindented `$$` block to put it outside the list.
Text following a same-line closing `$$` stays in the paragraph.

### LaTeX delimiters and math in HTML

Set `enableLatexDelimiters` to `true` to use `\(x\)` for inline math and
`\[x\]` for display math, including multiline displays.

Set `enableBareBlocks` to `true` to render matching `\begin{...}` and
`\end{...}` environments starting on their own line without dollar signs.
An environment immediately following prose uses an embedded display, leaving
trailing text and subsequent equations in the same paragraph.
The parser matches nested environment names, skips TeX comments and `\verb`
spans, and accepts whitespace or comments before the name. Matrix products,
scripts and common continuations such as `\end{bmatrix}^T + \frac{1}{2}`,
`+ \operatorname*{rank}(A)`, `+ \textcolor{red}xy` and `+ \verb|x|` stay
in the display. If a required argument is missing, as in `+ \overline`
or `+ \frac{1}`, the continuation stays in Markdown.
Use explicit delimiters for expressions where the end of
the math could be mistaken for prose.

With Markdown-it's `html` enabled, inline formatting tags can surround math,
as in `Mean <span>$x$</span>`. For math in **raw HTML blocks** such as
`<div>...</div>`, enable inline and display math separately:

```javascript
const md = new MarkdownIt({ html: true }).use(mk, {
  enableLatexDelimiters: true,
  enableMathInlineInHtml: true,
  enableMathBlockInHtml: true
});
```

Math delimiters must pair within the same text segment. For example,
`<div title="$x$">$y$</div>` renders only `y` as math. In
`Before $$a<br>b$$ then $$z$$` and `Before $ a<br>b $ then $ z $`, the line
break splits the first expression and only `z` renders as math. Formulas stay
literal in attributes (even across blank lines), comments, SVG and MathML
subtrees, `code`, `pre` and text-only
elements such as `script`, `style`, `title`, `textarea` and `noscript`.
Math resumes when a Markdown-generated tag, such as the `br` from a hard
line break or the `pre` from a fenced or indented code block, takes the
following text out of SVG or MathML.
The obsolete `<plaintext>` element makes the rest of the input literal, even
after `</plaintext>`. Image descriptions retain formula text instead of
inserting typeset HTML in the `alt` attribute.
Inside HTML, `<div>$a &lt; b$</div>` renders the inequality `a < b`. HTML text
references such as `&lt` and `&#60` also work without a semicolon. When blank
lines separate a Markdown formula from its enclosing HTML tags, character
references in the formula are decoded even with both raw HTML math options off.
If a paragraph, blockquote, list item, heading or table cell implicitly closes the HTML
element, formulas outside it keep their Markdown character references.
For example, `Before <span>one` does not enclose the next paragraph. A block
element such as `<div>` can enclose multiple paragraphs.
A trailing slash on a non-void HTML tag such as `<span/>` does not close it.
Subscripts in `$<a_n>$` and `$x<y_1>z$` render as math. Bare identifiers
in angle brackets can include spaces or tabs before `>`. Expressions such as
`$a <b> c$`, `$a<b >c$`, `$<x >^2$`, `$a<bc>d$`, `$<xy>$` and `$a<x-y>b$`
are math unless they open a matching HTML element, as in
`$a<b>c$<i>note</i></b>`. A formatting element such as `<b>` can also
have its matching `</b>` in a later paragraph. Multi-letter HTML elements such as `<br>`
and `<span>` and custom elements such as `<my-widget>` are boundaries.
An inline link, reference link or autolink closes an earlier HTML anchor.
Tag matching sees formatting in link labels,
but skips destinations, titles and image descriptions, including shortcut
reference images. An enclosing `<b>` takes precedence,
even when it starts in an earlier paragraph. For example, in
`<div>$a<b>c<br>d$ and $e<b>f$</b></div>` the line break splits the first
formula, and the second renders inside the bold text.
Only enable raw HTML for trusted input.

## Math Syntax Support

KaTeX is based on TeX and LaTeX. Support for both is growing. Here's a list of
currently supported functions:

[Things that KaTeX does not (yet) support](https://github.com/KaTeX/KaTeX/wiki/Things-that-KaTeX-does-not-%28yet%29-support)
