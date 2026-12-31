/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type MarkdownIt = require('markdown-it');
import type Katex from 'katex';

interface MarkdownKatexOptions {
    /**
     * Recognize `\(...\)` inline and `\[...\]` display math instead of Markdown escapes.
     */
    readonly enableLatexDelimiters?: boolean;

    /**
     * Enable rendering of bare `\begin` `\end` blocks without `$$` delimiters.
     */
    readonly enableBareBlocks?: boolean;

    /**
     * Enable rendering of `$$` match blocks inside of html elements.
     */
    readonly enableMathBlockInHtml?: boolean;

    /**
     * Enable rendering of inline match of html elements.
     */
    readonly enableMathInlineInHtml?: boolean;

    /**
     * Enable rendering of of fenced math code blocks:
     * 
     * ~~~md
     * ```math
     * \pi
     * ```
     * ~~~
     */
    readonly enableFencedBlocks?: boolean;

    /**
     * Controls if an exception is thrown on katex errors.
     */
    readonly throwOnError?: boolean;

    /**
     * Support for custom katex instance for extension such as mhchem 
     */
    katex?: typeof Katex
}

declare function markdownItKatex(md: MarkdownIt, options?: MarkdownKatexOptions): MarkdownIt;

declare namespace markdownItKatex {
    export { markdownItKatex as default, MarkdownKatexOptions };
}

export = markdownItKatex;
