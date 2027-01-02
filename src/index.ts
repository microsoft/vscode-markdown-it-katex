/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import localKatex from 'katex';
import type ParserInline from 'markdown-it/lib/parser_inline';
import type * as StateBlock from 'markdown-it/lib/rules_block/state_block';
import type * as StateInline from 'markdown-it/lib/rules_inline/state_inline';
import type * as Token from 'markdown-it/lib/token';
import type { MarkdownKatexOptions } from '../types';
import { closesProtectedHtml, containsHtml, finishInline, handleMathInHtml, hasHtml, isLiteral, protectedFences, pushInlineMath, rememberBlockSource, trackFormatting } from './html';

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
const programmingCall = /^(?:\.[a-zA-Z_]\w*|\(\s*(?:"[^"]*"|'[^']*'|#[\w-]+|\w+)\s*\))/;

function programmingDollars(src: string, content: string, close: number): boolean {
    if (content.startsWith('#') || (/^[?@]\s/.test(content) && /\s$/.test(content))) {
        return true;
    }
    if (content[0] !== '.' && content[0] !== '(' && !/[\s"'=]$/.test(content)) {
        return false;
    }
    // Require evidence on both sides of the separator. A closing dollar in
    // "$ f' $?" or "$.x$?" is not itself a shell parameter.
    programmingCloser.lastIndex = close;
    const next = programmingCloser.test(src);
    const selector = next && (src[close + 1] === '(' || src[close + 1] === '.');
    const call = programmingCall.exec(content);
    if (call) {
        const rest = content.slice(call[0].length);
        if (selector && /^(?:[\s,;+*/=-]+|\s+(?:and|or)\s+)$/.test(rest)) {
            return true;
        }
        if (/^(?:\.[a-zA-Z_]|;)/.test(rest) || (content[0] === '.' && /^[()]/.test(rest))) {
            return selector || /\s$/.test(rest);
        }
        if (!/\s$/.test(rest)) {
            return false;
        }
        // A selector followed by prose can precede a separate padded
        // formula. Don't treat single variables in a product as prose.
        if (/^(?:\.\w{2}|\(\s*(?:["'#]|\w{2}))/.test(content) && /^\s+[a-zA-Z_]{2}/.test(rest)
            && /\s/.test(src[close + 1]) && src.includes('$', close + 1)) {
            return true;
        }
        // The second call of a pair can itself look like a math opener.
        const open = close - content.length - 1;
        const previous = src.lastIndexOf('$', open - 1);
        return previous >= 0 && programmingCall.test(src.slice(previous + 1, open));
    }
    return (next && /^\w+(?:\s+|"\s+"|'\s+')$/.test(content)) || (selector && /^\w+\s*=\s*$/.test(content));
}

function matchMath(src: string, pos: number) {
    const dollar = src[pos] === '$';
    const display = src[pos + 1] === (dollar ? '$' : '[');
    const markup = dollar ? (display ? '$$' : '$') : (display ? '\\[' : '\\(');
    const close = dollar ? markup : (display ? '\\]' : '\\)');
    if ((!dollar && !src.startsWith(markup, pos)) || isEscaped(src, pos)) {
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
    const content = src.slice(start, match);
    // A dollar inside a tag may look like an invalid closer. The HTML
    // scanner still needs the rejected span to find the visible closer.
    const invalidCloser = dollar && (src[end] === '$' || (!display && end < src.length && /\w/.test(src[end])));
    if (invalidCloser && !content.includes('<')) {
        return;
    }
    if ((!dollar && !content.trim()) || (dollar && !display && programmingDollars(src, content, match))) {
        return;
    }
    return { markup, content, end, display, invalidCloser };
}

function inlineMath(state: StateInline, silent: boolean, latex: boolean): boolean {
    if (isLiteral(state)) {
        return false;
    }
    const match = matchMath(state.src, state.pos);
    if (match && match.end > state.posMax) {
        return false;
    }
    if (state.md.options.html && containsHtml(state, match, matchMath, latex)) {
        return false;
    }
    if (!match || match.invalidCloser) {
        if (state.src[state.pos] !== '$') {
            return false;
        }
        if (!silent) {
            state.pending += '$';
        }
        state.pos++;
        return true;
    }
    if (!silent) {
        pushInlineMath(state, match.display ? 'math_inline_block' : 'math_inline', match.markup, match.content);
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
    let outdent: number | undefined;
    let last: string | undefined;
    for (; next < end; next++) {
        const line = state.src.slice(state.bMarks[next] + state.tShift[next], state.eMarks[next]);
        // Markdown-it marks lazy blockquote continuations with negative indentation.
        if (!state.isEmpty(next) && state.sCount[next] >= 0 && state.sCount[next] < indent) {
            // Allow an outdented body only for a complete display in this
            // list. An unfinished one must not consume a sibling or heading.
            if (state.listIndent < 0 || state.sCount[next] < state.listIndent
                || /^(?:(?:[-+*]|\d{1,9}[.)]|#{1,6})(?:[ \t]|$)|```|~~~|>)/.test(line)) {
                break;
            }
            outdent ??= next;
        }
        const index = findClosing(line, 0, markup, close);
        if (index === nestedOpener) {
            return;
        }
        if (index !== -1) {
            if ((bracket || outdent !== undefined) && line.slice(index + 2).trim()) {
                if (bracket) {
                    return;
                }
                break;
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
    if (last === undefined && outdent !== undefined) {
        next = outdent;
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
                    // Older paragraph rules consult lineMax even in a nested tokenize call.
                    const limit = state.lineMax;
                    state.lineMax = line;
                    try {
                        state.md.block.tokenize(state, start, line);
                    } finally {
                        state.lineMax = limit;
                    }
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
const verbatim = /\\verb(?:\*([^\n]).*?\1|([^a-zA-Z*\n]).*?\2)/y;

// Index once per input. Verbatim spans, escaped backslashes and comments
// cannot open or close an environment. A block still contains quote prefixes.
function indexEnvironments(src: string, block: boolean) {
    const ends = new Map<number, number>();
    const stack: { name: string; start: number }[] = [];
    const commands = new RegExp(`${verbatim.source}|` + /\\[\\%]|%[^\n]*|\\(begin|end)(?![a-zA-Z])|^[ \t>]*(?:#{1,6}(?=[ \t\n]|$)|```|~~~)/.source, 'gm');
    const argument = block
        ? /[ \t]*(?:(?:%[^\n]*)?\n[ \t>]*)*\{([^{}\n]+)\}/y
        : /[ \t]*(?:(?:%[^\n]*)?\n[ \t]*)*\{([^{}\n]+)\}/y;
    let match;
    while ((match = commands.exec(src))) {
        if (!match[3]) {
            // A later heading or fence starts a new Markdown block. Forget
            // all pending openers together rather than walking each range.
            if (block && match[0][0] !== '\\' && match[0][0] !== '%') {
                stack.length = 0;
            }
            continue;
        }
        argument.lastIndex = commands.lastIndex;
        const arg = argument.exec(src);
        if (!arg) {
            continue;
        }
        commands.lastIndex = argument.lastIndex;
        const name = arg[1].trim();
        if (match[3] === 'begin') {
            stack.push({ name, start: match.index });
        } else if (stack.at(-1)?.name === name) {
            ends.set(stack.pop()!.start, commands.lastIndex);
        } else {
            stack.length = 0;
        }
    }
    return ends;
}

const operator = /[ \t]*(?:[_^+=-]|\\(?:cdot|times|pm|mp|div|otimes)(?![a-zA-Z])|(?=\\begin))[ \t]*/y;
const operand = /[ \t]*(\\[a-zA-Z]+|[a-zA-Z]+|\d+(?:\.\d+)?(?!\d|[a-zA-Z]{2})|[{(])/y;
const delimiter = /[ \t]*(\\[a-zA-Z]+|\\[{}|]|[{()[\]|.<>])/y;
const dimension = /[ \t]*(\{|[+-]?(?:\d+(?:\.\d*)?|\.\d+)[ \t]*(?:bp|cc|cm|dd|em|ex|in|mm|mu|pc|pt|px|sp))/y;
const braced = /[ \t]*(\{)/y;
const fractionStyle = /[ \t]*([0-3{])/y;
const optionalArgument = /[ \t]*\[/y;
const star = /[ \t]*\*/y;
const lineEnd = /([.,;:]?)[ \t]*(%[^\n]*)?(?=\n|$)/y;

// Required arguments and leading modifiers for common KaTeX continuations.
// Symbols and custom commands can still be followed by explicit groups.
const commandSignatures = [
    [/^\\operatorname$/, [operand], star],
    [/^\\hspace$/, [dimension], star],
    [/^\\(?:m?kern|[hm]skip)$/, [dimension]],
    [/^\\rule$/, [dimension, dimension], optionalArgument],
    [/^\\raisebox$/, [dimension, operand]],
    [/^\\cfrac$/, [operand, operand], optionalArgument],
    [/^\\(?:sqrt|smash|includegraphics)$/, [operand], optionalArgument],
    [/^\\x(?:[a-zA-Z]+arrows?|mapsto|[a-z]+harpoon(?:up|down|s)|longequal|tofrom|[a-z]+equilibrium)$/, [operand], optionalArgument],
    [/^\\(?:[dt]?(?:frac|binom)|overset|underset|stackrel|textcolor|colorbox|href|html(?:Class|Id|Style|Data))$/, [operand, operand]],
    [/^\\fcolorbox$/, [operand, operand, operand]],
    [/^\\mathchoice$/, [operand, operand, operand, operand]],
    [/^\\genfrac$/, [delimiter, delimiter, braced, fractionStyle, operand, operand]],
    [/^\\(?:math[a-z]+|text(?:rm|sf|tt|normal|bf|md|it|up)?|emph|Bbb|bold|frak|boldsymbol|bm|pmb|color|url|operatornamewithlimits)$/, [operand]],
    [/^\\(?:acute|grave|d{1,4}ot|tilde|bar|breve|check|hat|vec|mathring|wide(?:check|hat|tilde)|utilde|Overrightarrow)$/, [operand]],
    [/^\\(?:over|under)(?:line|brace|bracket|group|linesegment|(?:left|right|leftright)arrow|(?:left|right)harpoon)$/, [operand]],
    [/^\\(?:[hv]?phantom|[bx]?cancel|boxed|[fh]box|reflectbox|sout|angl|phase|vcenter|[crl]lap|underbar|substack|[Bb]ra|[Kk]et|[Bb]raket|pmod|pod|left|[bB]igg?[lrm]?)$/, [operand]],
] as const;

function groupEnd(src: string, pos: number, open: string, close: string) {
    let depth = 1;
    while (depth) {
        const ch = src[pos++];
        if (!ch || ch === '\n' || ch === '$' || ch === '%') {
            return;
        }
        if (ch === '\\') {
            verbatim.lastIndex = pos - 1;
            if (verbatim.test(src)) {
                pos = verbatim.lastIndex;
                continue;
            }
            if (src[pos++] === '\n') {
                return;
            }
        } else if (ch === '{' && open !== '{') {
            const end = groupEnd(src, pos, '{', '}');
            if (!end) {
                return;
            }
            pos = end;
        } else if (ch === open) {
            depth++;
        } else if (ch === close) {
            depth--;
        }
    }
    return pos;
}

// An unbraced TeX argument can be a single token: \frac12, \sqrt x.
// Reject the whole continuation if it would leave a command incomplete.
function operandEnd(src: string, pos: number, ends: Map<number, number>): number | undefined {
    const start = pos;
    const pending = [operand];
    while (pos < src.length) {
        const pattern = pending.at(-1) ?? operand;
        pattern.lastIndex = pos;
        const atom = pattern.exec(src)?.[1];
        if (!atom || atom === '\\end' || (!pending.length && atom === '(' && src[pos] !== '(')) {
            break;
        }
        let next: number | undefined = pattern.lastIndex;
        if (pattern === operand && /^[a-zA-Z0-9]/.test(atom)) {
            // A run of letters can fill the remaining slots (\frac xy), or
            // be a directly attached product (\textcolor{red}xy), not prose.
            const product = pos > start && next === pos + 2 && atom.length === 2;
            if (atom.length > 1 && /^[a-zA-Z]/.test(atom) && !product && atom.length !== pending.length) {
                break;
            }
            pending.length = Math.max(0, pending.length - atom.length);
            pos = next;
            continue;
        }
        pending.pop();
        if (atom === '\\begin') {
            next = ends.get(next - atom.length);
        } else if (atom === '\\verb') {
            verbatim.lastIndex = next - atom.length;
            if (!verbatim.test(src)) {
                return;
            }
            next = verbatim.lastIndex;
        } else if (atom === '{' || (pattern === operand && atom === '(')) {
            next = groupEnd(src, next, atom, atom === '{' ? '}' : ')');
        } else if (pattern === operand && atom[0] === '\\') {
            const signature = commandSignatures.find(([pattern]) => pattern.test(atom));
            if (signature) {
                const [, args, modifier] = signature;
                for (let i = args.length - 1; i >= 0; i--) {
                    pending.push(args[i]);
                }
                if (modifier) {
                    modifier.lastIndex = next;
                    if (modifier.test(src)) {
                        next = modifier === star ? modifier.lastIndex : groupEnd(src, modifier.lastIndex, '[', ']');
                    }
                }
            }
        }
        if (!next) {
            return;
        }
        pos = next;
    }
    return pending.length ? undefined : pos;
}

function environmentEnd(state: StateBlock | StateInline, start: number) {
    let ends = environmentEnds.get(state);
    if (!ends) {
        ends = indexEnvironments(state.src, 'bMarks' in state);
        environmentEnds.set(state, ends);
    }
    let end = ends.get(start);
    if (end === undefined) {
        return;
    }
    while (end < state.src.length && state.src[end] !== '\n') {
        operator.lastIndex = end;
        if (!operator.test(state.src)) {
            break;
        }
        const next = operandEnd(state.src, operator.lastIndex, ends);
        if (!next) {
            break;
        }
        end = next;
    }
    // Punctuation belongs to the display only at the end of the line.
    // Preserve a terminator for a trailing TeX comment even at EOF.
    lineEnd.lastIndex = end;
    const tail = lineEnd.exec(state.src);
    const comment = !!tail?.[2];
    return { end: comment ? lineEnd.lastIndex : end + (tail?.[1].length ?? 0), complete: !!tail, comment };
}

function blockBareMath(state: StateBlock, start: number, end: number, silent: boolean): boolean {
    const startPos = state.bMarks[start] + state.tShift[start];
    if (!state.src.startsWith('\\begin', startPos)) {
        // A bare equation following prose is parsed inline. Its protected closer
        // can occur in a later paragraph, where '>' would start a blockquote.
        if (state.src.startsWith('</', startPos) && state.src.includes('\\begin')
            && closesProtectedHtml(state, state.src.slice(startPos, state.eMarks[start]), start, end) === 'split') {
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

    // Reject trailing prose before traversing nested environments.
    const close = environmentEnd(state, startPos);
    if (!close?.complete || close.end > state.eMarks[end - 1]) {
        return false;
    }
    if (silent) {
        return true;
    }

    for (let next = start; next < end; next++) {
        const pos = state.bMarks[next] + state.tShift[next];
        const max = state.eMarks[next];

        if (pos < max && state.sCount[next] >= 0 && state.sCount[next] < state.blkIndent) {
            return false;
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
        if (close.end <= max) {
            const content = (start === next ? line : state.getLines(start, next + 1, state.blkIndent, false)).trim();
            // Only the current Markdown container knows which '>' prefixes
            // actually belonged to a quote rather than to the equation.
            if (next > start && /\n[ \t]*>/.test(content) && !indexEnvironments(content, false).has(0)) {
                return false;
            }
            pushDisplay(state, start, { markup: '$$', next: next + 1, content: close.comment ? content + '\n' : content });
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
    if (!close || close.end > state.posMax) {
        return false;
    }
    if (!silent) {
        const content = state.src.slice(start, close.end);
        const token = pushInlineMath(state, 'math_inline_bare_block', state.src.slice(state.pos, start), close.comment ? content + '\n' : content);
        token.block = true;
    }
    state.pos = close.end;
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
        md.inline.ruler.before('newline', 'math_inline_bare_block', inlineBareBlock);
    }

    md.block.ruler.after('blockquote', 'math_block', (state, start, end, silent) => {
        if (enableBareBlocks && blockBareMath(state, start, end, silent)) {
            return true;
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
    md.inline.ruler.before('strikethrough', 'math_formatting', trackFormatting);
    md.inline.ruler2.after('emphasis', 'math_end_inline', finishInline);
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
    const altMarkers = new Map<string, Token[]>();
    function markerTokens(source: string) {
        let tokens = altMarkers.get(source);
        if (!tokens) {
            // Hosts differ on escaped punctuation and hard breaks in alt text.
            // Use only native rules, never rerun plugins on the equation.
            const Inline = md.inline.constructor as typeof ParserInline;
            tokens = [];
            new Inline().parse(source, md, {}, tokens);
            altMarkers.set(source, tokens);
        }
        return tokens;
    }
    md.renderer.renderInlineAsText = function (tokens, options, env) {
        let text = '';
        let start = 0;
        for (let i = 0; i < tokens.length; i++) {
            const { type, markup, content } = tokens[i];
            if (type === 'math_inline' || type === 'math_inline_block' || type === 'math_inline_bare_block') {
                text += renderInlineAsText.call(this, tokens.slice(start, i), options, env);
                if (type === 'math_inline_bare_block') {
                    if (markup) {
                        let end = text.length;
                        while (text[end - 1] === ' ') {
                            end--;
                        }
                        const breakSource = text.length - end >= 2 ? '  \n' : '\n';
                        text = text.slice(0, end) + renderInlineAsText.call(this, markerTokens(breakSource), options, env);
                    }
                    text += content;
                } else if (markup === '\\(' || markup === '\\[') {
                    text += renderInlineAsText.call(this, markerTokens(markup), options, env) + content
                        + renderInlineAsText.call(this, markerTokens(markup === '\\(' ? '\\)' : '\\]'), options, env);
                } else {
                    text += markup + content + markup;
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
