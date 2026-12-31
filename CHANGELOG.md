# Changelog

# Unreleased
- Added ESM and CommonJS entry points with matching TypeScript declarations. Pass the default import or `require()` result directly to `md.use()`. Existing `require(...).default` calls still work.
- Added opt-in `enableLatexDelimiters` support for `\(...\)` and `\[...\]`.
- Fixed display math swallowing trailing prose and restarting lists after a single newline.
- Fixed display math splitting at a blockquote continuation line without a `>` marker.
- Display formulas embedded in paragraphs or HTML now use a `span.katex-block` wrapper instead of nesting paragraphs. Standalone displays retain their `p.katex-block` wrapper.
- Avoided interpreting common jQuery expressions and shell `$#` variables as inline math.
- Fixed math inside inline formatting tags. Raw HTML math now follows Markdown delimiter rules, skips markup and protected elements, and avoids repeated scans of long blocks.
- Preserved the original source map when rendering math in raw HTML so preview markers no longer split paragraphs.
- Fixed quotes in unquoted HTML attributes suppressing later math and unmatched displays or bare `\begin` environments in code swallowing subsequent Markdown blocks.
- Kept compact comparisons such as `$a<b>c$` inside formulas even after nested HTML formatting.
- Fixed HTML comments split across blank lines suppressing later math or letting an unmatched equation consume following Markdown.
- Fixed comparisons such as `$x<y + z$` and `a<b and n=1` being mistaken for tags and suppressing later formulas or Markdown after a raw HTML block.
- Kept math literal in raw HTML attributes and protected elements, including nested tags such as `<code @once>` and `<code [disabled]>` split across blank lines. Attribute text after the split preserves Markdown escapes and HTML entities.
- Updated KaTeX to 0.19.1. Consumers must use the matching KaTeX 0.19.1 stylesheet because generated CSS class names changed.

# 1.1.2 — July 7, 2025
- Fix parsing of multiple inline `$$` blocks on a single line.

# 1.1.1 — December 11, 2024
- Added support for inline math with backticks. Thanks @wdhongtw!
- Added support for passing in a custom KaTeX instance using the `katex` options. Thanks @jackykwandesign!

# 1.1.0 — July 2, 2024
- Added support for rendering fenced math code blocks using `enableFencedBlocks`. Thanks @aaronchucarroll!