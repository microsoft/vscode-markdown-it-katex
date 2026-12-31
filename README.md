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

Existing `require("@vscode/markdown-it-katex").default` calls also work.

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

Inline math accepts spaces inside the delimiters (`$ x $`) and optional backticks
(`` $`x`$ ``). Dollar signs in prices such as `$20,000 and $30,000` and common
jQuery expressions like `$.get`, `$("#id")` are not math. Escape a literal dollar
sign as `\$` or put code in backticks to avoid ambiguity.

A display formula on the line immediately after list item text stays in that item.
Leave a blank line before an unindented `$$` block to put it outside the list.
Text following a same-line closing `$$` stays in the paragraph.

### Optional delimiters and HTML

```javascript
const md = new MarkdownIt({ html: true }).use(mk, {
  enableLatexDelimiters: true,
  enableMathInlineInHtml: true,
  enableMathBlockInHtml: true
});
```

- `enableLatexDelimiters` recognizes `\(x\)` as inline math and `\[x\]` as
  display math, including multiline displays. By default Markdown treats the
  backslashes as escapes. Code spans and fenced code keep their normal behavior.
- With Markdown-it's `html` enabled, ordinary inline formatting such as
  `Mean <span>$x$</span>` allows math. The two HTML options independently enable
  inline and display math in **raw HTML blocks** such as `<div>...</div>`.
  Comparisons such as `<p>$x<y + z$ and $w$</p>` render both formulas.
  In compact comparisons like `$a<b>c$`, a single letter between operands
  is treated as a variable, not an opening HTML tag, even in
  `<b><i>note</i> $a<b>c$</b>`.
  A comparison like `a<b and n=1` at the end of a raw HTML block leaves
  formatting and math in the next paragraph intact.
  Math is confined to text, skipping attributes, comments, `code`, `pre`,
  `script`, `style` and `textarea`. Inside these elements, even bare equations
  stay literal. A comment split across blank lines in a raw HTML block
  keeps math literal until `-->` or `--!>`. Markdown-it handles inline formatting, escapes and other
  plugins such as footnotes in a single pass. The plugin does not sanitize HTML.

All three options default to `false`.

## Math Syntax Support

KaTeX is based on TeX and LaTeX. Support for both is growing. Here's a list of
currently supported functions:

[Things that KaTeX does not (yet) support](https://github.com/KaTeX/KaTeX/wiki/Things-that-KaTeX-does-not-%28yet%29-support)
