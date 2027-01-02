/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import localKatex from 'katex';
import type * as StateBlock from 'markdown-it/lib/rules_block/state_block';
import type * as StateInline from 'markdown-it/lib/rules_inline/state_inline';
import type * as Token from 'markdown-it/lib/token';
import type { MarkdownKatexOptions } from '../types';
import { closesProtectedHtml, containsHtml, finishInline, handleMathInHtml, hasHtml, isLiteral, protectedFences, pushInlineMath, rememberBlockSource } from './html';

function isEscaped(src: string, pos: number): boolean {
    let i = pos;
    while (src[i - 1] === '\\') {
        i--;
    }
    return (pos - i) % 2 === 1;
}

const nestedOpener = -2;

function findClosing(src: string, start: number, open: string, close: string): number {
    if (open === close) {
        for (let i = src.indexOf(close, start); i !== -1; i = src.indexOf(close, i + 1)) {
            if (!isEscaped(src, i)) {
                return i;
            }
        }
    } else {
        // A second LaTeX opener starts a new candidate, not a nested expression.
        for (let i = src.indexOf('\\', start); i !== -1; i = src.indexOf('\\', i + 2)) {
            if (src[i + 1] === close[1]) {
                return i;
            }
            if (src[i + 1] === open[1]) {
                return nestedOpener;
            }
        }
    }
    return -1;
}

// A selector or shell parameter can also be mistaken for the closing dollar
// in "var $node = $(this)" or "echo $1 $#". Keep punctuation after $x$ valid.
const programmingCloser = /\$(?:\.[a-zA-Z_]|\(\s*(?:["'#]|\w+\s*\))|[#?@])/y;

function programmingDollars(src: string, content: string, close: number): boolean {
    if (content.startsWith('#') || (/^[?@]\s/.test(content) && /\s$/.test(content))) {
        return true;
    }
    // Require evidence on both sides of the separator. A closing dollar in
    // "$ f' $?" or "$.x$?" is not itself a shell parameter.
    programmingCloser.lastIndex = close;
    const next = programmingCloser.test(src);
    const selector = next && (src[close + 1] === '(' || src[close + 1] === '.');
    const call = /^(?:\.[a-zA-Z_]\w*|\(\s*(?:"[^"]*"|'[^']*'|#[\w-]+|\w+)\s*\))/.exec(content);
    if (call) {
        const rest = content.slice(call[0].length);
        if (/^(?:[.,;(]|\s+[/a-zA-Z_])/.test(rest)) {
            const groups = /^(?:\(|\s+\/\s*\()/.test(rest) && /\)\s*$/.test(rest);
            return selector || (!groups && /\s$/.test(rest));
        }
        return selector && /^\s+$/.test(rest);
    }
    return (next && /^\w+(?:\s+|"\s+"|'\s+')$/.test(content)) || (selector && /^\w+\s*=\s*$/.test(content));
}

function matchMath(src: string, pos: number) {
    const dollar = src[pos] === '$';
    const display = src[pos + 1] === (dollar ? '$' : '[');
    const markup = dollar ? (display ? '$$' : '$') : (display ? '\\[' : '\\(');
    const close = dollar ? markup : (display ? '\\]' : '\\)');
    if (!src.startsWith(markup, pos) || isEscaped(src, pos)) {
        return;
    }
    if (dollar) {
        if (src[pos - 1] === '$' || (display && src[pos + 2] === '$')) {
            return;
        }
        if (!display && pos > 0 && /\w/.test(src[pos - 1])) {
            return;
        }
    }
    const start = pos + markup.length;
    const match = findClosing(src, start, markup, close);
    if (match <= start) {
        return;
    }
    const end = match + close.length;
    if (dollar && (src[end] === '$' || (!display && end < src.length && /\w/.test(src[end])))) {
        return;
    }
    const content = src.slice(start, match);
    if ((!dollar && !content.trim()) || (dollar && !display && programmingDollars(src, content, match))) {
        return;
    }
    return { markup, content, end, display };
}

function inlineMath(state: StateInline, silent: boolean, latex: boolean): boolean {
    if (isLiteral(state)) {
        return false;
    }
    const match = matchMath(state.src, state.pos);
    if (!match) {
        if (state.src[state.pos] !== '$') {
            return false;
        }
        if (!silent) {
            state.pending += '$';
        }
        state.pos++;
        return true;
    }
    if (match.end > state.posMax) {
        return false;
    }
    // Never consume an HTML tag as part of a formula, including a closing tag.
    if (state.md.options.html && containsHtml(state, match, matchMath, latex)) {
        return false;
    }
    if (!silent) {
        pushInlineMath(state, match.display ? 'math_inline_block' : 'math_inline', match.markup, match.content, match.end);
    }
    state.pos = match.end;
    return true;
}

type Display = { markup: string; next: number; content: string } | { literal: true; next: number };

function readDisplay(state: StateBlock, start: number, end: number, latex: boolean, mode: 'list'): Display | undefined;
function readDisplay(state: StateBlock, start: number, end: number, latex: boolean, mode: 'block' | 'probe'): Display | true | undefined;
function readDisplay(state: StateBlock, start: number, end: number, latex: boolean, mode: 'block' | 'probe' | 'list') {
    const pos = state.bMarks[start] + state.tShift[start];
    const bracket = latex && state.src.startsWith('\\[', pos);
    if (!bracket && !state.src.startsWith('$$', pos)) {
        return;
    }
    const markup = bracket ? '\\[' : '$$';
    const close = bracket ? '\\]' : '$$';
    const first = state.src.slice(pos + 2, state.eMarks[start]);
    const match = findClosing(first, 0, markup, close);
    if (match === nestedOpener) {
        return;
    }
    // Prose or another formula after the closer belongs to the inline parser.
    if (match !== -1 && match + 2 < first.length && first.slice(match + 2).trim()) {
        return;
    }
    // Markdown-it can probe a paragraph terminator several times. Only an
    // open-ended $$ display with possible HTML needs a boundary scan.
    if (mode === 'probe' && !bracket && (match !== -1 || !hasHtml(state))) {
        return true;
    }
    if (match !== -1) {
        const content = first.slice(0, match).trimStart();
        if (bracket && !content) {
            return;
        }
        return mode === 'probe' || { markup, next: start + 1, content: content ? content + '\n' : '' };
    }
    // Do not let a literal opener inside HTML consume blocks beyond its closing tag.
    const boundary = closesProtectedHtml(state, first, start, end);
    if (boundary) {
        return boundary === 'split' ? { literal: true, next: start + 2 } : undefined;
    }
    const indent = mode === 'list' ? state.listIndent : state.blkIndent;
    let next = start + 1;
    let last: string | undefined;
    for (; next < end; next++) {
        // Markdown-it marks lazy blockquote continuations with negative indentation.
        if (!state.isEmpty(next) && state.sCount[next] >= 0 && state.sCount[next] < indent) {
            break;
        }
        const line = state.src.slice(state.bMarks[next] + state.tShift[next], state.eMarks[next]);
        const index = findClosing(line, 0, markup, close);
        if (index === nestedOpener) {
            return;
        }
        if (index !== -1) {
            if (bracket && line.slice(index + 2).trim()) {
                return;
            }
            last = line.slice(0, index);
            break;
        }
        const boundary = closesProtectedHtml(state, line, next, end);
        if (boundary) {
            return boundary === 'split' ? { literal: true, next: next + 2 } : undefined;
        }
    }
    // A list or blockquote can end immediately before an outdented closer.
    // Consume only that delimiter, never the next unrelated line.
    if (last === undefined && state.src.slice(state.bMarks[next], state.eMarks[next]).trim() === close) {
        last = '';
    }
    if (last === undefined && (bracket || mode === 'list')) {
        return;
    }
    if (mode === 'probe' && !bracket) {
        return true;
    }
    const content = (first.trim() ? first + '\n' : '')
        + state.getLines(start + 1, next, state.tShift[start], true)
        + (last?.trim() ? last : '');
    if (bracket && !content.trim()) {
        return;
    }
    return mode === 'probe' || { markup, next: last === undefined ? next : next + 1, content };
}

function pushDisplay(state: StateBlock, start: number, display: Display) {
    // Keep both halves of </code\n> together for the inline HTML rule.
    // Otherwise Markdown-it treats the second line as a new blockquote.
    if ('literal' in display) {
        const token = state.push('inline', '', 0);
        token.map = [start, display.next];
        token.content = state.getLines(start, display.next, state.blkIndent, true);
        token.children = [];
        state.line = display.next;
        return;
    }
    const token = state.push('math_block', 'math', 0);
    token.block = true;
    token.content = display.content;
    token.map = [start, display.next];
    token.markup = display.markup;
    rememberBlockSource(state, token);
    state.line = display.next;
}

// An unindented display directly following list prose would end the list before
// the block parser could consume it. Keep the whole display in the current item.
function listDisplay(state: StateBlock, start: number, end: number, latex: boolean): boolean {
    if (start + 1 >= end) {
        return false;
    }
    const terminators = state.md.block.ruler.getRules('paragraph');
    const parent = state.parentType;
    state.parentType = 'paragraph';
    try {
        for (let line = start + 1; line < end && !state.isEmpty(line); line++) {
            if (state.sCount[line] < state.blkIndent && state.sCount[line] >= state.listIndent) {
                let display = readDisplay(state, line, end, latex, 'list');
                if (display) {
                    state.parentType = parent;
                    state.md.block.tokenize(state, start, line);
                    do {
                        pushDisplay(state, line, display);
                        line = state.line;
                        display = line < end && state.sCount[line] >= state.listIndent && state.sCount[line] < state.blkIndent
                            ? readDisplay(state, line, end, latex, 'list') : undefined;
                    } while (display);
                    return true;
                }
            }
            if (terminators.some(rule => rule(state, line, end, true))) {
                break;
            }
        }
    } finally {
        state.parentType = parent;
    }
    return false;
}

const environmentEnds = new WeakMap<StateBlock | StateInline, Map<number, number>>();

// Index once per input so a run of unmatched openers never rescans the suffix.
function environmentEnd(state: StateBlock | StateInline, start: number): number | undefined {
    let ends = environmentEnds.get(state);
    if (!ends) {
        ends = new Map();
        const stack: { name: string; start: number }[] = [];
        const commands = /\\[\\%]|%[^\n]*|\\(begin|end)[ \t]*\{([^{}\n]+)\}/g;
        let match;
        while ((match = commands.exec(state.src))) {
            if (!match[1]) {
                continue;
            }
            const name = match[2].trim();
            if (match[1] === 'begin') {
                stack.push({ name, start: match.index });
            } else {
                const opener = stack.pop();
                if (opener?.name === name) {
                    ends.set(opener.start, commands.lastIndex);
                } else {
                    stack.length = 0;
                }
            }
        }
        environmentEnds.set(state, ends);
    }
    return ends.get(start);
}

function blockBareMath(state: StateBlock, start: number, end: number, silent: boolean): boolean {
    const startPos = state.bMarks[start] + state.tShift[start];
    const startMax = state.eMarks[start];
    const firstLine = state.src.slice(startPos, startMax);

    const beginMatch = firstLine.match(/^\s*\\begin\s*\{([^{}]+)\}/);
    if (!beginMatch) {
        // A bare equation following prose is parsed inline. Its protected closer
        // can occur in a later paragraph, where '>' would start a blockquote.
        if (firstLine.startsWith('</') && closesProtectedHtml(state, firstLine, start, end) === 'split') {
            if (!silent) {
                pushDisplay(state, start, { literal: true, next: start + 2 });
            }
            return true;
        }
        return false;
    }

    const previous = state.tokens.at(-1);
    if (start > 0 && !(previous?.type === 'math_block' && previous.map?.[1] === start)) {
        // Environments immediately following prose belong to the inline parser.
        const previousStart = state.bMarks[start - 1] + state.tShift[start - 1];
        const previousEnd = state.eMarks[start - 1];
        const previousLine = state.src.slice(previousStart, previousEnd);
        if (!/^\s*$/.test(previousLine)) {
            return false;
        }
    }

    const close = environmentEnd(state, startPos);
    if (!close || close > state.eMarks[end - 1]) {
        return false;
    }
    if (silent) {
        return true;
    }

    for (let next = start; next < end; next++) {
        const pos = state.bMarks[next] + state.tShift[next];
        const max = state.eMarks[next];

        if (pos < max && state.tShift[next] < state.blkIndent) {
            // non-empty line with negative indent should stop the list:
            break;
        }

        const line = state.src.slice(pos, max);
        const boundary = closesProtectedHtml(state, line, next, end);
        if (boundary === 'split') {
            pushDisplay(state, start, { literal: true, next: next + 2 });
            return true;
        }
        if (boundary) {
            return false;
        }
        if (close <= max) {
            if (state.src.slice(close, max).trim()) {
                return false;
            }
            const content = (state.getLines(start, next, state.tShift[start], true) + line).trim();
            pushDisplay(state, start, { markup: '$$', next: next + 1, content });
            return true;
        }
    }
    return false;
}

function inlineBareBlock(state: StateInline, silent: boolean): boolean {
    if (state.pos !== 0 && state.src[state.pos] !== '\n' && state.src[state.pos - 1] !== '\n') {
        return false;
    }
    const start = state.src[state.pos] === '\n' ? state.pos + 1 : state.pos;
    if (!state.src.startsWith('\\begin', start) || isLiteral(state)) {
        return false;
    }
    const close = environmentEnd(state, start);
    if (!close || close > state.posMax) {
        return false;
    }
    if (!silent) {
        const token = pushInlineMath(state, 'math_inline_bare_block', state.src.slice(state.pos, start), state.src.slice(start, close), close);
        token.block = true;
    }
    state.pos = close;
    return true;
}

function escapeHtml(unsafe: string): string {
    return unsafe
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}


function markdownItKatex(md: import('markdown-it'), options?: MarkdownKatexOptions) {
    const katex = options?.katex ?? localKatex;
    const enableBareBlocks = options?.enableBareBlocks;
    const latex = !!options?.enableLatexDelimiters;
    const enableFencedBlocks = options?.enableFencedBlocks;

    // #region Parsing
    md.inline.ruler.after('escape', 'math_inline', (state, silent) =>
        state.src[state.pos] === '$' && state.src[state.pos + 1] !== '$' && inlineMath(state, silent, latex));
    md.inline.ruler.after('escape', 'math_inline_block', (state, silent) =>
        state.src.startsWith('$$', state.pos) && inlineMath(state, silent, latex));
    if (latex) {
        md.inline.ruler.before('escape', 'math_latex', (state, silent) =>
            state.src[state.pos] === '\\' && inlineMath(state, silent, latex));
    }
    if (enableBareBlocks) {
        md.inline.ruler.before('text', 'math_inline_bare_block', inlineBareBlock);
    }

    const bareBlocks = new WeakMap<StateBlock, boolean>();
    md.block.ruler.after('blockquote', 'math_block', (state, start, end, silent) => {
        if (enableBareBlocks) {
            let possible = bareBlocks.get(state);
            if (possible === undefined) {
                possible = state.src.includes('\\begin');
                bareBlocks.set(state, possible);
            }
            if (possible && blockBareMath(state, start, end, silent)) {
                return true;
            }
        }
        const display = readDisplay(state, start, end, latex, silent ? 'probe' : 'block');
        if (!display) {
            return false;
        }
        if (!silent && display !== true) {
            pushDisplay(state, start, display);
        }
        return true;
    }, {
        alt: ['paragraph', 'reference', 'blockquote', 'list']
    });

    const listDisplays = new WeakMap<StateBlock, boolean>();
    md.block.ruler.before('paragraph', 'math_list', (state, start, end, silent) => {
        if (silent || state.listIndent < 0) {
            return false;
        }
        let possible = listDisplays.get(state);
        if (possible === undefined) {
            possible = state.src.includes('$$') || (latex && state.src.includes('\\['));
            listDisplays.set(state, possible);
        }
        return possible && listDisplay(state, start, end, latex);
    });

    md.core.ruler.before('inline', 'math_in_html', state => handleMathInHtml(state, options, matchMath));
    // Resolve generated formatting after delimiter pairing but before text tokens merge.
    md.inline.ruler2.before('fragments_join', 'math_end_inline', finishInline);
    // #endregion

    // #region Rendering
    const katexInline = (latex: string) => {
        const displayMode = /\\begin\{(align|equation|gather|cd|alignat)\}/ig.test(latex);
        try {
            return katex.renderToString(latex, { ...options, displayMode });
        } catch (error) {
            if (options?.throwOnError) {
                console.log(error);
            }
            return `<span class="katex-error" title="${escapeHtml(latex)}">${escapeHtml(error + '')}</span>`;
        }
    };

    const inlineRenderer = (tokens: readonly Token[], idx: number) => {
        const content = tokens[idx].content;
        // To support expression like $`1+1 = 2`$, check if the the expression has leading and trailing "`".
        const hasBacktick = content.length > 2 && content[0] === "`" && content[content.length - 1] === "`";
        const sanitized = hasBacktick ? content.slice(1, -1) : content;

        return katexInline(sanitized);
    };

    const katexBlockRenderer = (latex: string, tag: 'p' | 'span' = 'p') => {
        try {
            return `<${tag} class="katex-block">${katex.renderToString(latex, { ...options, displayMode: true })}</${tag}>`;
        } catch (error) {
            if (options?.throwOnError) {
                console.log(error);
            }
            return `<${tag} class="katex-block katex-error" title="${escapeHtml(latex)}">${escapeHtml(error + '')}</${tag}>`;
        }
    }

    const blockRenderer = (tokens: readonly Token[], idx: number) => {
        return katexBlockRenderer(tokens[idx].content) + '\n';
    }

    md.renderer.rules.math_inline = inlineRenderer;
    md.renderer.rules.math_inline_block = (tokens, idx) => katexBlockRenderer(tokens[idx].content, 'span');
    md.renderer.rules.math_inline_bare_block = md.renderer.rules.math_inline_block;
    md.renderer.rules.math_block = blockRenderer;

    // Markdown-it skips unknown tokens when turning image descriptions into
    // plain text. Preserve the source, not the typeset HTML, including in nested images.
    const renderInlineAsText = md.renderer.renderInlineAsText;
    md.renderer.renderInlineAsText = function (tokens, options, env) {
        let text = '';
        let start = 0;
        for (let i = 0; i < tokens.length; i++) {
            const { type, markup, content } = tokens[i];
            if (type === 'math_inline' || type === 'math_inline_block' || type === 'math_inline_bare_block') {
                text += renderInlineAsText.call(this, tokens.slice(start, i), options, env);
                // Markdown-it omits escaped punctuation in image descriptions.
                if (type === 'math_inline_bare_block') {
                    if (markup) {
                        let end = text.length;
                        while (text[end - 1] === ' ') {
                            end--;
                        }
                        text = text.slice(0, end) + markup;
                    }
                    text += content;
                } else {
                    text += markup.startsWith('$') ? markup + content + markup : content;
                }
                start = i + 1;
            }
        }
        return text + renderInlineAsText.call(this, start ? tokens.slice(start) : tokens, options, env);
    };

    if (enableFencedBlocks) {
        const mathLanguageId = 'math';

        const originalFenceRenderer = md.renderer.rules.fence;
        md.renderer.rules.fence = function (tokens: Token[], idx: number, options, env, self) {
            const token = tokens[idx];
            if (token.info.trim().toLowerCase() === mathLanguageId && !protectedFences.has(token)) {
                return katexBlockRenderer(token.content) + '\n';
            } else {
                return originalFenceRenderer?.call(this, tokens, idx, options, env, self) || '';
            }
        };
    }

    // #endregion
    return md;
}

// Keep require(...).default working while exporting the callable plugin itself.
export = Object.assign(markdownItKatex, { default: markdownItKatex });
