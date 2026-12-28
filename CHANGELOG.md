# Changelog

# Unreleased
- Fix `TypeError: plugin.apply is not a function` when the package is imported by tools that do not unwrap the CommonJS `default` export. The module itself can now be passed to `md.use(...)` as well as its `default` export.
- Updated KaTeX to 0.19.1. Consumers must use the matching KaTeX 0.19.1 stylesheet because generated CSS class names changed.

# 1.1.2 — July 7, 2025
- Fix parsing of multiple inline `$$` blocks on a single line.

# 1.1.1 — December 11, 2024
- Added support for inline math with backticks. Thanks @wdhongtw!
- Added support for passing in a custom KaTeX instance using the `katex` options. Thanks @jackykwandesign!

# 1.1.0 — July 2, 2024
- Added support for rendering fenced math code blocks using `enableFencedBlocks`. Thanks @aaronchucarroll!