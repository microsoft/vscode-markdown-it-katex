# Changelog

# Unreleased
- Made the ESM default import and CommonJS `require()` result directly callable by `md.use()`, with matching TypeScript declarations.
- Added opt-in `enableLatexDelimiters` support for `\(...\)` and `\[...\]`.
- Fixed `$$` displays swallowing text after a same-line closing delimiter and restarting lists when a display immediately follows an item.
- Changed displays embedded in paragraphs or HTML to use `span.katex-block` instead of nesting paragraphs.
- Preserved adjacent bare environments and trailing prose, and left unmatched or mismatched environments as Markdown.
- Kept common jQuery calls and shell parameters such as `echo $1 $#` literal while recognizing complete formulas such as `$("x")$`, `$.x$` and `What is $ x^2 $?`.
- Preserved math source in image descriptions and kept math delimiters in SVG, MathML and text-only HTML elements literal.
- Fixed math inside inline HTML formatting tags and prevented delimiters from pairing across tags or consuming later displays.
- Distinguished comparisons and angle-bracket expressions such as `$a<b >c$`, `$<x >^2$`, `$a<bc>d$` and `$<a_n>$` from HTML tags, including inside formatted link labels and next to reference images.
- Decoded HTML text references once, including legacy and numeric references without semicolons, without changing TeX escapes.
- Applied Markdown delimiter rules to raw HTML math, skipped attributes, comments and protected elements, and reduced repeated scans of long HTML blocks.
- Protected dollar signs in HTML attributes, including mixed boolean and assigned attributes, custom elements and inline tags following a literal dollar sign.
- Protected nested tags split by blank lines, double-escaped script data, `noscript` content and everything after `<plaintext>`, including fenced math.
- Fixed HTML entity decoding leaking into later Markdown formulas after mismatched or omitted end tags or the end of a paragraph, blockquote, list item, heading or table cell.
- Resumed math after HTML tags that exit SVG or MathML, and distinguished foreign CDATA from HTML comments and processing instructions.
- Fixed unmatched displays and bare `\begin` environments in protected HTML consuming subsequent Markdown, including after split end tags and ancestor tags that close a `pre` element.
- Handled trailing slashes on non-void HTML elements and end tags containing slashes or quoted attributes in raw HTML.
- Preserved the source map of each raw HTML block containing math so preview markers no longer split paragraphs.
- Updated KaTeX to 0.19.1. Consumers must use the matching KaTeX 0.19.1 stylesheet because generated CSS class names changed.

# 1.1.2 — July 7, 2025
- Fix parsing of multiple inline `$$` blocks on a single line.

# 1.1.1 — December 11, 2024
- Added support for inline math with backticks. Thanks @wdhongtw!
- Added support for passing in a custom KaTeX instance using the `katex` options. Thanks @jackykwandesign!

# 1.1.0 — July 2, 2024
- Added support for rendering fenced math code blocks using `enableFencedBlocks`. Thanks @aaronchucarroll!