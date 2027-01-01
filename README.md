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

To check Markdown compatibility, run the following after compilation with a
local copy of the [CommonMark examples](https://spec.commonmark.org/0.31.2/spec.json)
and the [markdown-it fixtures](https://github.com/markdown-it/markdown-it/tree/14.0.0/test/fixtures/markdown-it):

```bash
node test/compatibility.js spec.json path/to/markdown-it/test/fixtures/markdown-it
```

This compares the installed markdown-it renderer with the plugin in its default
configuration and with both raw HTML math options enabled.

`npm test` also generates TeX angles with independent spacing at each token
boundary. It checks the formula and display mode against HTML-disabled parsing
and genuine HTML tags against plain markdown-it. To compare the dollar forms
with a compiled checkout of `main` as well, run:

```bash
node test/angles.js path/to/main/dist/index.js
```

The offline corpus in `npm test` uses parse5's tokenizer modes and HTML trees
to test text-only elements and omitted end tags independently of the plugin.
It varies blank lines inside tags and checks that later formulas use the right
entity decoding. To also generate controls from the CommonMark examples and
local checkouts of
[html5lib-tests](https://github.com/html5lib/html5lib-tests/tree/c5495c539ca8a79c3c5107f5f14010bcff9a35d5)
and the [jQuery API](https://github.com/jquery/api.jquery.com/tree/8280e688ed72d47409419aef35048cd733e0c8e9), run:

```bash
node test/corpus.mjs spec.json path/to/html5lib-tests/tokenizer path/to/api.jquery.com/entries
```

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
`$("x")$` and `$.x$` still render. Escape a literal dollar sign as `\$` or put
code in backticks to avoid ambiguity.

A display formula on the line immediately after list item text stays in that item.
Leave a blank line before an unindented `$$` block to put it outside the list.
Text following a same-line closing `$$` stays in the paragraph.

### LaTeX delimiters and math in HTML

Set `enableLatexDelimiters` to `true` to use `\(x\)` for inline math and
`\[x\]` for display math, including multiline displays.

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
`<div title="$x$">$y$</div>` renders only `y` as math. Formulas stay literal
in attributes, comments, SVG and MathML subtrees, `code`, `pre` and text-only
elements such as `script`, `style`, `title`, `textarea` and `noscript`.
The obsolete `<plaintext>` element makes the rest of the input literal, even
after `</plaintext>`. Image descriptions retain formula text instead of
inserting typeset HTML in the `alt` attribute.
Inside HTML, `<div>$a &lt; b$</div>` renders the inequality `a < b`. When blank
lines separate a Markdown formula from its enclosing HTML tags, character
references in the formula are decoded even with both raw HTML math options off.
Subscripts in `$<a_n>$` and `$x<y_1>z$` render as math. Bare identifiers
in angle brackets can include spaces or tabs before `>`. Expressions such as
`$a <b> c$`, `$a<b >c$`, `$<x >^2$`, `$a<bc>d$`, `$<xy>$` and `$a<x1>b$`
are math unless they open a matching HTML element in the same text block,
as in `$a<b>c$<i>note</i></b>`. Multi-letter HTML elements such as `<br>`
and `<span>` are boundaries. Tag matching sees formatting in link labels,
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
