/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { decodeHTML, decodeHTMLAttribute } from 'entities';
import type ParserInline from 'markdown-it/lib/parser_inline';
import type StateCore from 'markdown-it/lib/rules_core/state_core';
import type StateBlock from 'markdown-it/lib/rules_block/state_block';
import type StateInline from 'markdown-it/lib/rules_inline/state_inline';
import type Token from 'markdown-it/lib/token';
import type { MarkdownKatexOptions } from '../types';

type MathMatch = {
    markup: string;
    content: string;
    display: boolean;
    end: number;
};

type MatchMath = (src: string, pos: number) => MathMatch | undefined;
type FormulaEnd = (start: number, index: number) => number;

const htmlPresence = new WeakMap<StateBlock, boolean>();
const blockSource = new WeakMap<Token, string>();
export const protectedFences = new WeakSet<Token>();
const rawTextNames = ['style', 'textarea', 'title', 'iframe', 'xmp', 'noembed', 'noframes', 'noscript'];
const tagBoundary = /[\t\n\f\r />]/;
const rawTextClosers = new Map(rawTextNames.map(name => [name, new RegExp(`</${name}(?=${tagBoundary.source})`, 'gi')]));
const scriptMarker = /<!(?=--)|<\/?script(?=[\t\n\f\r />])|>/gi;
const protectedNames = `code|pre|svg|math|plaintext|script|${rawTextNames.join('|')}`;
const protectedTag = new RegExp(`<(?:${protectedNames})(?=[\\s/>])`, 'i');
const protectedName = new RegExp(`^(?:${protectedNames})$`);
const splitProtectedClose = new RegExp(`</(?:${protectedNames})\\s*$`, 'i');
const bogusCommentEnd = />/;

// Raw HTML also permits names outside Markdown's ASCII tag grammar.
const rawName = /[a-z][^\t\n\f\r /<>]*(?:<(?!\/)[^\t\n\f\r /<>]*)?/;
const tag = new RegExp(`</${rawName.source}(?=${tagBoundary.source})|<${rawName.source}` + /(?=(?:\s+[a-z_:][\w.:-]*)*\s*\/?>)/.source);
const rawAttributes = /(?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>`=]+))?)+\s*\/?>/;
// Accept unusual boolean names containing math delimiters, without turning
// TeX operators in "<a | Y>" or "<y - z>" into boolean attributes.
const rawMathTag = new RegExp(`<${rawName.source}` + /(?=\s[^<>]*(?:\$|\\(?:\(|\[)))/.source);
// A quoted value disambiguates unusual names. Otherwise don't scan through
// TeX commands, delimiters or operators looking for "=".
const assignedTag = new RegExp(`<${rawName.source}` + /(?=\s(?:[^<>/=\\$+|]+=|[^<>/=]+=\s*["']))/.source);
// A nested tag can start partway through a line. Only carry an unfinished
// attribute list at the block boundary, not comparisons like "x<y + z".
const blockOpener = new RegExp(`(?<=^[ \\t]*)<${rawName.source}(?=\\s)`);
const splitOpener = new RegExp(`<${rawName.source}` + /(?=(?:\s+[\w.:@\[\]-]+)*\s*\n$)/.source);
const attributeContinuation = new RegExp(`^${rawAttributes.source}`);
const markup = new RegExp([
    /<!--|<!\[CDATA\[|<[!?]/.source, tag.source, blockOpener.source,
    `${protectedTag.source}(?=${rawAttributes.source})`,
    `(?<=\\n[ \\t]*)${assignedTag.source}`,
    `(${assignedTag.source})`,
    `(${rawMathTag.source})(?=${rawAttributes.source})`,
    `(${splitOpener.source})`,
].join('|'), 'gi');
const rawLookahead = new RegExp(markup);
const voidName = /area|base|basefont|bgsound|br|col|embed|frame|hr|img|input|keygen|link|meta|param|source|track|wbr/;
const voidTag = new RegExp(`^(?:${voidName.source})$`);
const paragraphEnd = /^(?:address|article|aside|blockquote|center|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hgroup|hr|li|listing|main|menu|nav|ol|p|plaintext|pre|search|section|summary|table|ul|xmp)$/;
const paragraphScope = /^(?:p|applet|button|caption|marquee|object|table|td|th|template)$/;
const heading = /^h[1-6]$/;
const definition = /^d[dt]$/;
const formatting = /^(?:a|b|big|code|em|font|i|nobr|s|small|strike|strong|tt|u)$/;
const formattingBoundary = /^(?:applet|caption|marquee|object|td|th|template)$/;
const tableFrame = /^(?:table|colgroup|tbody|tfoot|thead|tr)$/;
const cellName = /^(?:td|th)$/;
const specialElement = /^(?:applet|button|caption|colgroup|frameset|head|html|iframe|marquee|noembed|noframes|noscript|object|script|select|style|tbody|td|template|textarea|tfoot|th|thead|title|tr)$/;
const foreignBreakout = /^(?:b|big|blockquote|body|br|center|code|dd|div|dl|dt|em|embed|h[1-6]|head|hr|i|img|li|listing|menu|meta|nobr|ol|p|pre|ruby|s|small|span|strike|strong|sub|sup|table|tt|u|ul|var|\/br|\/p)$/;
const svgIntegration = /^:(?:desc|foreignobject|title)$/;
const mathIntegration = /^:(?:mi|mo|mn|ms|mtext)$/;

// Only these two foreign-content decisions depend on attributes. Skip over
// complete values so e.g. title="color" does not make a font tag break out.
function foreignAttributes(name: string, source: string): boolean {
    for (const match of source.matchAll(/([^\s/=<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/g)) {
        const attr = match[1].toLowerCase();
        if (name === 'font' && /^(?:color|face|size)$/.test(attr)) {
            return true;
        }
        if (name === 'annotation-xml' && attr === 'encoding') {
            return /^(?:text\/html|application\/xhtml\+xml)$/i.test(decodeHTMLAttribute(match[2] ?? match[3] ?? match[4] ?? ''));
        }
    }
    return false;
}

const blockContexts = new WeakMap<StateBlock, { html: HtmlContext; next: number }>();
type InlineContext = {
    html: HtmlContext;
    next: number;
    initialTags?: TagStack;
    advance?: () => void;
    needsProtection: boolean;
    pendingFormatting?: Token[];
};
const inlineContexts = new WeakMap<Token[], InlineContext>();

export function closesProtectedHtml(state: StateBlock, line: string, index: number, end: number): boolean | 'split' {
    if (!state.md.options.html || (!line.includes('>') && !line.includes('</'))) {
        return false;
    }
    // An ancestor's end tag may also terminate a protected element. Leave
    // the tag itself to Markdown-it, which may escape it outside raw HTML.
    const closingTag = /<\/[a-z]/i.test(line);
    const split = closingTag && index + 1 < end && splitProtectedClose.test(line)
        && state.src[state.bMarks[index + 1] + state.tShift[index + 1]] === '>';
    if (!closingTag && !/--!?>|\]\]>|\?>/.test(line)) {
        return false;
    }
    // Check earlier blocks only at a potential boundary. A closing tag written
    // in ordinary TeX (e.g. \text{</code>}) must not terminate a display.
    let context = blockContexts.get(state);
    if (!context) {
        context = { html: new HtmlContext(), next: 0 };
        blockContexts.set(state, context);
    }
    while (context.next < state.tokens.length) {
        const token = state.tokens[context.next++];
        context.html.trackContainer(token);
        if (token.type === 'html_block') {
            context.html.scan(token.content);
        } else if (token.type === 'inline') {
            const pos = context.html.continueMarkup(token.content, 0);
            if (pos < 0 || !token.content.includes('<', pos)) {
                continue;
            }
            // Use silent token boundaries so escaped tags and code spans don't
            // open an element, without running stateful inline plugins twice.
            const inline = new state.md.inline.State(token.content, state.md, state.env, []);
            inline.pos = pos;
            while (inline.pos < inline.posMax) {
                const start = inline.pos;
                state.md.inline.skipToken(inline);
                if (inline.src[start] === '<' && inline.pos > start + 1) {
                    context.html.scan(inline.src.slice(start, inline.pos));
                }
            }
        } else if (context.html.protected && token.type === 'math_block') {
            const source = blockSource.get(token);
            if (source !== undefined) {
                context.html.scan(source);
            }
        }
    }
    if (context.html.until) {
        return context.html.until.test(line);
    }
    return context.html.protected && (split ? 'split' : closingTag);
}

export function hasHtml(state: StateBlock): boolean {
    if (!state.md.options.html) {
        return false;
    }
    let possible = htmlPresence.get(state);
    if (possible === undefined) {
        possible = state.src.includes('<');
        htmlPresence.set(state, possible);
    }
    return possible;
}

export function rememberBlockSource(state: StateBlock, token: Token) {
    if (token.map && hasHtml(state)) {
        // Only the block parser can strip quote/list prefixes while retaining
        // the original line breaks, including blank lines between displays.
        const [start, end] = token.map;
        blockSource.set(token, state.getLines(start, state.skipEmptyLines(end), state.blkIndent, true));
    }
}

// Only pair formatting markers. All other rules, including math and third-party
// plugins, run in validation mode so lookahead cannot emit references or mutate env.
const formatParsers = new WeakMap<ParserInline, ParserInline>();
const formattingRuns = new WeakMap<StateInline.Delimiter[], Map<number, Token[]>>();
function resolveFormatting(state: StateInline) {
    const { md, src } = state;
    let parser = formatParsers.get(md.inline);
    if (!parser) {
        // Use the host version's delimiter rules, without installing a second markdown-it.
        const Inline = md.inline.constructor as typeof ParserInline;
        parser = new Inline();
        parser.ruler.enableOnly(['emphasis', 'strikethrough']);
        parser.ruler2.enableOnly(['balance_pairs', 'strikethrough', 'emphasis']);
        formatParsers.set(md.inline, parser);
    }
    const probe = new md.inline.State(src, md, state.env, []);
    probe.pos = state.pos;
    probe.posMax = state.posMax;
    const markers = new Map<number, Token[]>();
    const rules = parser.ruler.getRules('').filter(rule => md.inline.ruler.getRules('').includes(rule));
    while (probe.pos < probe.posMax) {
        const pos = probe.pos;
        const first = probe.tokens.length;
        if (rules.some(rule => rule(probe, false))) {
            markers.set(pos, probe.tokens.slice(first));
        } else {
            md.inline.skipToken(probe);
            probe.pending = ' ';
        }
    }
    const enabled = md.inline.ruler2.getRules('');
    for (const rule of parser.ruler2.getRules('')) {
        if (enabled.includes(rule)) {
            rule(probe);
        }
    }
    return markers;
}

export function trackFormatting(state: StateInline, silent: boolean): boolean {
    if (silent || (state.src[state.pos] !== '*' && state.src[state.pos] !== '_' && !state.src.startsWith('~~', state.pos))) {
        return false;
    }
    const context = scanInline(state);
    if (context) {
        // Link labels have their own delimiter list and end position.
        let run = formattingRuns.get(state.delimiters);
        if (!run && (context.html.foreign || !context.html.protected)) {
            run = resolveFormatting(state);
            formattingRuns.set(state.delimiters, run);
        }
        context.pendingFormatting = run?.get(state.pos);
    }
    return false;
}

function scanInline(state: StateInline) {
    const { tokens } = state;
    const context = inlineContexts.get(tokens);
    // If only entity decoding depends on HTML, wait for markdown-it to
    // resolve formatting itself rather than looking ahead for marker pairs.
    if (!context?.needsProtection) {
        return;
    }
    if (context.pendingFormatting) {
        for (const marker of context.pendingFormatting) {
            context.html.trackInline(marker);
        }
        context.pendingFormatting = undefined;
    }
    while (context.next < tokens.length) {
        context.html.trackInline(tokens[context.next++], state.md.options.breaks);
    }
    return context;
}

export function isLiteral(state: StateInline): boolean {
    return !!scanInline(state)?.html.protected;
}

export function pushInlineMath(state: StateInline, type: string, markup: string, content: string) {
    const token = state.push(type, 'math', 0);
    token.markup = markup;
    token.content = content;
    if (content.includes('&') && state.md.options.html && !inlineContexts.has(state.tokens) && state.src.includes('<')) {
        inlineContexts.set(state.tokens, { html: new HtmlContext(), next: 0, needsProtection: false });
    }
    return token;
}

function decodeHtmlMath(content: string): string {
    // HTML text mode accepts legacy references and leaves TeX escapes intact.
    return content.includes('&') ? decodeHTML(content) : content;
}

export function finishInline(state: StateInline): boolean {
    const { tokens } = state;
    const context = inlineContexts.get(tokens);
    if (!context) {
        return false;
    }
    inlineContexts.delete(tokens);
    for (let i = context.next; i < tokens.length; i++) {
        context.html.trackInline(tokens[i], state.md.options.breaks);
    }
    context.advance?.();
    return true;
}

// Bare identifiers can be operands (a<bc>d). Keep multi-letter HTML names
// as boundaries even when the element ends in another Markdown block.
const htmlNames = [
    voidName.source,
    'abbr|acronym|address|applet|article|aside|audio|bdi|bdo|big|blink|blockquote|body|button',
    'canvas|caption|center|cite|code|colgroup|data|datalist|dd|del|details|dfn|dialog|dir|div|dl|dt',
    'em|fieldset|figcaption|figure|font|footer|form|frameset|h[1-6]|head|header|hgroup|html|iframe|ins|isindex',
    'kbd|label|legend|li|listing|main|map|mark|marquee|math|menu|menuitem|meter|multicol|nav|nextid|nobr',
    'noembed|noframes|noscript|object|ol|optgroup|option|output|picture|plaintext|pre|progress|rb|rp|rt|rtc|ruby',
    'samp|script|search|section|select|selectedcontent|slot|small|spacer|span|strike|strong|style|sub|summary|sup|svg',
    'table|tbody|td|template|textarea|tfoot|th|thead|time|title|tr|tt|ul|var|video|xmp',
].join('|');
const angle = new RegExp(`<(?!(?:${htmlNames})[ \\t]*>)[a-z][a-z0-9]*[ \\t]*>`, 'i');
const angleAt = new RegExp(angle, 'iy');
// These are valid tokenizer names too, but in a formula prefer operands
// with subscripts, operators or TeX commands over an attribute-free tag.
const operand = /<[a-z][a-z0-9]*[_+^\\=()*{}][^\t\n\f\r /<>]*[ \t]*>/;
const operandAt = new RegExp(operand, 'iy');
const inlineMarkup = /<(?:[!?]|\/[a-z][a-z0-9-]*\s*>|[a-z][a-z0-9-]*(?:\s+[a-z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>)/;
const inlineLookahead = new RegExp(/\\[\\`<]|`|<!--|<!\[CDATA\[|<[!?]/.source + `|(?=${inlineMarkup.source})` + /<\/?[a-z][a-z0-9-]*/.source, 'gi');
const inlineTag = new RegExp(`(?!${angle.source})${inlineMarkup.source}`, 'i');
const inlineMarkupAt = new RegExp(inlineMarkup, 'iy');
const rawBoundary = new RegExp(`(?!${angle.source}|${operand.source})(?:${markup.source})`, 'gi');
const inlinePairs = new WeakMap<StateInline, TagPairs>();

function crossesInlineTag(src: string, start: number, math: MathMatch): boolean {
    if (inlineTag.test(math.content)) {
        return true;
    }
    // A dollar in a quoted attribute can end the candidate before the tag's '>'.
    if (math.content.includes('=')) {
        for (let i = math.content.indexOf('<'); i >= 0; i = math.content.indexOf('<', i + 1)) {
            inlineMarkupAt.lastIndex = start + math.markup.length + i;
            if (inlineMarkupAt.test(src) && inlineMarkupAt.lastIndex > math.end) {
                return true;
            }
        }
    }
    return false;
}

function angleName(src: string, index: number): string | undefined {
    angleAt.lastIndex = index;
    return angleAt.exec(src)?.[0].slice(1, -1).trimEnd().toLowerCase();
}

type AngleFormula = { end: number; tags: string[] };

// Keep offsets and visible link labels. Neither tags nor math delimiters in
// code spans, images, destinations or titles participate in pairing.
function maskInlineSyntax(inline: StateInline): string {
    const { src, md } = inline;
    if (!src.includes('`') && !src.includes('](') && !src.includes('][') && !(inline.env?.references && src.includes('!['))) {
        return src;
    }
    let result = '';
    let offset = 0;
    let labelEnd = -1;
    let linkEnd = -1;
    while (inline.pos < inline.posMax) {
        const start = inline.pos;
        if (start === labelEnd) {
            inline.pos = linkEnd;
        } else {
            md.inline.skipToken(inline);
            if (inline.pos === start + 1) {
                continue;
            }
            if (src[start] === '[') {
                const end = md.helpers.parseLinkLabel(inline, start, true);
                if (end > start && end < inline.pos) {
                    labelEnd = end;
                    linkEnd = inline.pos;
                    inline.pos = start + 1;
                }
                continue;
            }
            if (src[start] !== '`' && !src.startsWith('![', start)) {
                continue;
            }
        }
        result += src.slice(offset, start) + ' '.repeat(inline.pos - start);
        offset = inline.pos;
    }
    return result + src.slice(offset);
}

class TagPairs {
    private closers?: Set<string>;
    private paired?: Set<number>;
    private readonly candidates: RegExp;
    private rejectedDisplay?: number;
    private displayClosers?: Set<number>;

    constructor(
        private readonly src: string,
        private readonly matchMath: MatchMath,
        latex: boolean,
        private readonly options?: MarkdownKatexOptions,
    ) {
        this.candidates = latex ? /\$|\\(?:\(|\[)/g : /\$/g;
    }

    rejectDisplay({ markup, end }: MathMatch) {
        if (markup === '$$') {
            // The first $$ may be hidden in an attribute or a protected element.
            this.rejectedDisplay = end - 2;
        }
    }

    isDisplayCloser(pos: number, math: MathMatch): boolean {
        if (math.markup !== '$$') {
            return false;
        }
        if (this.displayClosers?.has(pos)) {
            return true;
        }
        if (this.rejectedDisplay === undefined || pos < this.rejectedDisplay) {
            return false;
        }
        this.rejectedDisplay = undefined;
        // Don't typeset the separator in "b$$ then $$z$$", but allow an
        // unmatched opener before a tag followed by a complete "$$ z $$".
        const disabled = this.options && !this.options.enableMathBlockInHtml;
        const standalone = math.end === this.src.length || this.src.startsWith('</', math.end)
            || (this.src[pos - 1] === '>' && /\s/.test(this.src[math.end]));
        if (!disabled && !math.content.startsWith('</') && (standalone || !/^[,.;:!?]?\s/.test(math.content))) {
            return false;
        }
        (this.displayClosers ??= new Set()).add(pos);
        return true;
    }

    formulaEnd(start: number, index: number, src = this.src): number {
        const { candidates, options } = this;
        // Only look for openers before the angle, but allow their closers to follow it.
        const prefix = src.slice(0, index);
        candidates.lastIndex = start;
        let candidate;
        while ((candidate = candidates.exec(prefix))) {
            const math = this.matchMath(src, candidate.index);
            if (math && !this.isDisplayCloser(candidate.index, math)) {
                if (math.end > index) {
                    const enabled = !options || (math.display ? options.enableMathBlockInHtml : options.enableMathInlineInHtml);
                    if (!enabled || (options ? HtmlContext.crossesBoundary(src, index, math.end) : crossesInlineTag(src, candidate.index, math))) {
                        this.rejectDisplay(math);
                        return index;
                    }
                    return math.end;
                }
                candidates.lastIndex = math.end;
            }
        }
        return index;
    }

    private hasCloser(index: number): boolean {
        const name = angleName(this.src, index);
        if (!name) {
            return false;
        }
        // Index once, even for a paragraph with many distinct operands.
        if (!this.closers) {
            this.closers = new Set();
            const pattern = this.options ? /<\/([a-z][a-z0-9]*)(?=[\t\n\f\r />])/gi : /<\/([a-z][a-z0-9]*)\s*>/gi;
            for (const match of this.src.matchAll(pattern)) {
                this.closers.add(match[1].toLowerCase());
            }
        }
        return this.closers.has(name);
    }

    has(index: number, end: number, context: HtmlContext | StateInline): boolean {
        const src = this.src;
        if (this.paired) {
            return this.paired.has(end);
        }
        let pos = index;
        while (!this.hasCloser(pos)) {
            pos = src.indexOf('<', pos + 1);
            if (pos < 0 || pos >= end) {
                return false;
            }
        }

        // Index whole formulas by their end, so a paired tag rejects all their angles.
        // In <b>$a<b>c$</b> the outer b claims the closer;
        // in $a<b>c$<i>note</i></b> only the ambiguous opening tag can claim it.
        const paired = new Set<number>();
        const candidates = new Map<string, AngleFormula[]>();
        // A silent link-label probe hasn't emitted the label's opening tags.
        // Start from the same initial context in both passes, including the label.
        const outer = context instanceof HtmlContext ? context.comparisonTags() : inlineContexts.get(context.tokens)?.initialTags;
        const probe = new HtmlContext(tag => {
            if (tag[0] === '/' && probe.openTags.at(-1) !== tag.slice(1)) {
                const openers = candidates.get(tag.slice(1));
                let formula;
                while ((formula = openers?.pop())) {
                    if (!paired.has(formula.end)) {
                        paired.add(formula.end);
                        // Rejecting one angle makes its siblings real tags too.
                        for (const name of formula.tags) {
                            probe.openTag(name);
                        }
                        break;
                    }
                }
            }
        }, outer);
        const inline = context instanceof HtmlContext ? undefined : new context.md.inline.State(src, context.md, context.env, []);
        this.paired = paired;
        if (inline) {
            // Silent link-label parsing can itself encounter math in this run.
            inlinePairs.set(inline, this);
        }
        const visible = inline ? maskInlineSyntax(inline) : src;
        probe.scan(visible, {
            angle: (start, pos) => {
                const formula: AngleFormula = { end: pos === index ? end : this.formulaEnd(start, pos, visible), tags: [] };
                for (let i = pos; i >= 0 && i < formula.end; i = visible.indexOf('<', i + 1)) {
                    const tag = angleName(visible, i);
                    if (tag) {
                        formula.tags.push(tag);
                        const positions = candidates.get(tag) ?? [];
                        positions.push(formula);
                        candidates.set(tag, positions);
                    }
                }
                return formula.end;
            }
        }, inline, inline ? 0 : index);
        return paired.has(end);
    }
}

export function containsHtml(state: StateInline, math: MathMatch, matchMath: MatchMath, latex: boolean): boolean {
    const { markup, content, end } = math;
    if (markup === '$$' && inlinePairs.get(state)?.isDisplayCloser(state.pos, math)) {
        return true;
    }
    if (!content.includes('<')) {
        return false;
    }
    const crosses = crossesInlineTag(state.src, state.pos, math);
    if (crosses && markup !== '$$') {
        return true;
    }
    const pos = content.search(angle);
    const start = state.pos + markup.length;
    if (!crosses && (pos < 0 || state.src.indexOf('<', start + pos + 1) < 0)) {
        return false;
    }
    let pairs = inlinePairs.get(state);
    if (!pairs) {
        pairs = new TagPairs(state.src, matchMath, latex);
        inlinePairs.set(state, pairs);
    }
    if (crosses || pairs.has(start + pos, end, state)) {
        pairs.rejectDisplay(math);
        return true;
    }
    return false;
}

class TagStack {
    readonly names: string[] = [];
    private positions?: Map<string, number[]>;
    barriers?: number[];
    scopeBarriers?: number[];
    itemBarriers?: number[];
    paragraphScopes?: string[];
    tables = 0;
    // An implicitly popped form still suppresses new forms until </form>.
    formIndex?: number;
    private sharedDepth = 0;
    private probe?: TagStack;

    // Lookahead and the real parse can both close or replace inherited tags.
    // Reconcile only the suffix changed by either pass since the last probe.
    comparison() {
        const probe = this.probe ??= new TagStack();
        const depth = Math.min(this.sharedDepth, probe.sharedDepth);
        while (probe.names.length > depth) {
            probe.pop();
        }
        for (let i = probe.names.length; i < this.names.length; i++) {
            probe.push(this.names[i]);
        }
        // Opening a form indexes the stack to check for an enclosing template.
        // Lookahead inherits only a form still present outside templates.
        const form = this.positions?.get('form')?.[0];
        probe.formIndex = form !== undefined && form < (this.positions?.get('template')?.[0] ?? Infinity) ? form : undefined;
        this.sharedDepth = probe.sharedDepth = this.names.length;
        return probe;
    }

    push(name: string) {
        if (this.positions && name) {
            this.indexTag(name, this.names.length);
        }
        this.names.push(name);
        if (paragraphScope.test(name)) {
            (this.paragraphScopes ??= []).push(name);
            if (name === 'table') {
                this.tables++;
            }
        }
    }

    lastIndex(name: string) {
        if (!this.positions) {
            this.positions = new Map();
            this.names.forEach((tag, index) => this.indexTag(tag, index));
        }
        return this.positions.get(name)?.at(-1) ?? -1;
    }

    private indexTag(name: string, index: number) {
        if (formattingBoundary.test(name)) {
            (this.scopeBarriers ??= []).push(index);
        }
        if (paragraphEnd.test(name) || specialElement.test(name)) {
            (this.barriers ??= []).push(index);
            if (name !== 'address' && name !== 'div' && name !== 'p') {
                (this.itemBarriers ??= []).push(index);
            }
        }
        const stack = this.positions!.get(name);
        if (stack) {
            stack.push(index);
        } else {
            this.positions!.set(name, [index]);
        }
    }

    remove(index: number) {
        this.sharedDepth = Math.min(this.sharedDepth, index);
        this.positions!.get(this.names[index])!.pop();
        this.names[index] = '';
        if (this.barriers?.at(-1) === index) {
            this.barriers.pop();
        }
    }

    pop() {
        const name = this.names.pop()!;
        this.positions?.get(name)?.pop();
        while (this.names.at(-1) === '') {
            this.names.pop();
        }
        this.sharedDepth = Math.min(this.sharedDepth, this.names.length);
        if (this.formIndex !== undefined && this.formIndex >= this.names.length) {
            this.formIndex = -1;
        }
        while (this.scopeBarriers?.length && this.scopeBarriers.at(-1)! >= this.names.length) {
            this.scopeBarriers.pop();
        }
        while (this.barriers?.length && !this.names[this.barriers.at(-1)!]) {
            this.barriers.pop();
        }
        while (this.itemBarriers?.length && !this.names[this.itemBarriers.at(-1)!]) {
            this.itemBarriers.pop();
        }
        if (this.paragraphScopes?.at(-1) === name) {
            this.paragraphScopes.pop();
            if (name === 'table') {
                this.tables--;
            }
        }
        return name;
    }
}

// Markdown can split one HTML element into several blocks at blank lines.
// Keep the context local to this parse and never pair delimiters across tags.
class HtmlContext {
    private readonly protectedTags: { name: string; index: number; foreignStart: number }[] = [];
    private reopen?: { tags: string[]; code: boolean };
    private paragraph?: { depth: number; scopes: number };
    private scriptState: 'data' | 'escaped' | 'doubleEscaped' = 'data';
    private plaintext = false;
    followingInline?: string;
    private containers?: number[];
    private inlineDepths?: number[];
    until?: RegExp;
    private tag = '';
    private quote = '';
    private attributes = '';
    private attribute: 'name' | 'beforeValue' | 'unquoted' = 'name';

    constructor(private readonly onTag?: (tag: string) => void, private readonly tags = new TagStack()) { }

    get openTags(): readonly string[] {
        return this.tags.names;
    }

    private get top() {
        return this.protectedTags.at(-1)?.name;
    }

    get foreign() {
        return this.top === 'svg' || this.top === 'math';
    }

    openTag(name: string, mode = protectedName.test(name) ? name : '') {
        this.tags.push(name);
        if (mode) {
            const index = this.openTags.length - 1;
            // A foreign end tag can cross namespaces, but not an HTML child
            // of an integration point. Keep the start of the contiguous run.
            const foreignStart = name[0] === ':' && this.openTags.at(-2)?.[0] === ':'
                ? this.protectedTags.at(-1)?.foreignStart ?? index : index;
            this.protectedTags.push({ name: mode, index, foreignStart });
        }
    }

    private popTag() {
        const name = this.tags.pop();
        while (this.protectedTags.length && this.protectedTags[this.protectedTags.length - 1].index >= this.openTags.length) {
            this.protectedTags.pop();
        }
        if (formattingBoundary.test(name)) {
            this.reopen = undefined;
        }
        return name;
    }

    private closeTag(name: string) {
        if (name === 'p' && this.paragraph) {
            this.endParagraph();
            return;
        }
        const last = this.openTags.at(-1);
        if (last === name && name !== 'form') {
            this.popTag();
            return;
        }
        const top = this.protectedTags.at(-1);
        const foreignName = last?.[0] === ':' ? ':' + name : undefined;
        if (foreignName && last === foreignName) {
            this.popTag();
            return;
        }
        // Index only on a mismatch so repeated stray or out-of-scope end
        // tags never rescan the stack.
        const foreignIndex = foreignName ? this.tags.lastIndex(foreignName) : -1;
        if (top && foreignIndex >= top.foreignStart) {
            this.closeTo(foreignIndex, true);
            return;
        }
        const form = name === 'form' && this.tags.lastIndex('template') < 0;
        const index = form ? this.tags.formIndex ?? -1 : this.tags.lastIndex(name);
        if (form) {
            this.tags.formIndex = undefined;
        }
        if (index < 0 || (name !== 'template' && this.tags.lastIndex('table') > index)) {
            return;
        }
        // Table end tags use table scope. Ordinary scoped end tags cannot
        // cross a cell, object, applet, marquee, caption or template.
        if (((this.tags.scopeBarriers?.at(-1) ?? -1) > index && !tableFrame.test(name) && !cellName.test(name) && name !== 'template' && name !== 'caption')
            || (name === 'li' && (this.tags.lastIndex('ul') > index || this.tags.lastIndex('ol') > index))
            || (name === 'p' && this.tags.lastIndex('button') > index)) {
            return;
        }
        const barrier = (this.tags.barriers?.at(-1) ?? -1) > index;
        if (form && last === name) {
            this.popTag();
            return;
        }
        if (form || (barrier && formatting.test(name))) {
            // Removing a form or misnested formatting does not close the
            // intervening block. Keep indices stable until descendants pop.
            this.tags.remove(index);
            if (top?.index === index) {
                this.protectedTags.pop();
            }
            return;
        }
        // Generic end tags cannot pop through a special element. Index these
        // barriers with the tags rather than walking the stack on every miss.
        if (barrier && !paragraphEnd.test(name) && !specialElement.test(name)) {
            return;
        }
        if (top?.name === '#integration' && top.index > index && !tableFrame.test(name) && !cellName.test(name)) {
            return;
        }
        this.closeTo(index, true);
    }

    private closeTo(depth: number, explicit: boolean) {
        const closingTable = explicit && this.openTags[depth] === 'table';
        let reconstruct = true;
        while (this.openTags.length > depth) {
            const tag = this.popTag();
            // Popping a table past an unclosed formatting marker leaves the
            // formatting before that marker outside the reconstruction list.
            if (closingTable && (tag === 'object' || tag === 'applet' || tag === 'marquee')) {
                reconstruct = false;
            }
            if (reconstruct && (!explicit || this.openTags.length > depth) && formatting.test(tag)) {
                this.reopen ??= { tags: [], code: false };
                this.reopen.tags.push(tag);
                this.reopen.code ||= tag === 'code';
            }
        }
    }

    // Only reconstruct when a tag or comparison needs the stack. Plain
    // text between ancestor end tags only needs to know if code is active.
    private restoreFormatting() {
        if (!this.reopen) {
            return;
        }
        while (this.reopen.tags.length) {
            this.openTag(this.reopen.tags.pop()!);
        }
        this.reopen = undefined;
    }

    comparisonTags() {
        this.restoreFormatting();
        return this.tags.comparison();
    }

    private closeParagraph(name: string) {
        if ((!this.paragraph && !this.tags.paragraphScopes?.length) || !paragraphEnd.test(name)) {
            return;
        }
        if (this.paragraph) {
            this.endParagraph();
        } else if (this.tags.paragraphScopes?.at(-1) === 'p') {
            this.closeTag('p');
        }
    }

    private endParagraph() {
        const top = this.protectedTags.at(-1);
        if (this.paragraph && (this.tags.paragraphScopes?.length ?? 0) <= this.paragraph.scopes
            && !(top?.name === '#integration' && top.index >= this.paragraph.depth)) {
            this.closeTo(this.paragraph.depth, false);
            this.paragraph = undefined;
        }
    }

    private exitForeign() {
        let top = this.protectedTags.at(-1);
        while (top && (top.name === 'svg' || top.name === 'math')) {
            while (this.openTags.length > top.index) {
                this.popTag();
            }
            top = this.protectedTags.at(-1);
        }
    }

    private closeImplied(name: string) {
        this.closeParagraph(name);
        const scope = this.tags.paragraphScopes?.at(-1);
        if (scope && ((cellName.test(scope) && cellName.test(name)) || (scope === 'table' && name === 'table'))) {
            this.closeTag(scope);
        }
        const top = this.openTags.at(-1);
        if (!top) {
            return;
        }
        if (name === 'li' || definition.test(name)) {
            // List and definition items close through phrasing content, p,
            // address and div, but not through a nested list or table.
            const index = name === 'li' ? this.tags.lastIndex(name) : Math.max(this.tags.lastIndex('dt'), this.tags.lastIndex('dd'));
            if (index >= 0 && index === this.tags.itemBarriers?.at(-1)) {
                this.closeTo(index, true);
            }
        } else if (name === 'a' || (name === 'button' && (scope === 'p' ? this.tags.paragraphScopes?.at(-2) : scope) === name)) {
            this.closeTag(name);
        } else if ((top === 'option' && (name === 'option' || name === 'optgroup'))
            || (heading.test(top) && heading.test(name))) {
            this.closeTag(top);
        }
    }

    trackInline(token: Token, breaks?: boolean) {
        if (token.type === 'html_inline') {
            this.scan(token.content);
            return;
        }
        if (token.tag === 'math') {
            if (this.inHtml) {
                token.content = decodeHtmlMath(token.content);
            }
            return;
        }
        if (!token.tag || token.hidden || (token.type === 'softbreak' && !breaks)) {
            return;
        }
        const literal = this.tag || this.until || this.plaintext || (this.top && rawTextClosers.has(this.top)) || this.top === 'script';
        if (token.nesting === -1) {
            const depth = this.inlineDepths?.pop();
            if (!literal && depth !== undefined && depth >= 0 && this.openTags.length > depth) {
                this.closeTo(depth, false);
            }
        } else if (!literal) {
            if (foreignBreakout.test(token.tag)) {
                this.exitForeign();
            } else if (token.tag === 'a' && !this.protected) {
                this.closeImplied('a');
                this.restoreFormatting();
            }
        }
        if (token.nesting === 1) {
            (this.inlineDepths ??= []).push(literal ? -1 : this.openTags.length);
        }
    }

    trackContainer(token: Token) {
        if (token.hidden) {
            return;
        }
        const code = token.type === 'fence' || token.type === 'code_block';
        const opening = token.nesting === 1 || token.type === 'hr' || code;
        const tag = code ? 'pre' : token.tag;
        if (this.until === bogusCommentEnd && (opening || token.nesting === -1)) {
            this.until = undefined;
            return;
        }
        if (!this.tag && !this.until && opening && foreignBreakout.test(tag)) {
            this.exitForeign();
        }
        if (!this.protected && (opening || token.type === 'math_block')) {
            this.closeParagraph(token.type === 'math_block' ? 'p' : tag);
        }
        if (!token.nesting) {
            return;
        }
        const top = this.top;
        const literal = this.plaintext || this.until || this.tag || top === 'script' || (top && rawTextClosers.has(top));
        // A generated <p> is not itself raw HTML. A block start can already
        // have closed it before Markdown-it emits the corresponding </p>.
        if (token.tag === 'p') {
            if (!literal && opening) {
                this.paragraph = { depth: this.openTags.length, scopes: this.tags.paragraphScopes?.length ?? 0 };
            } else if (!literal && (this.paragraph || this.tags.paragraphScopes?.at(-1) === 'p')) {
                this.closeTag('p');
                this.paragraph = undefined;
            }
            return;
        }
        const cell = cellName.test(token.tag);
        if (!cell && token.tag !== 'blockquote' && token.tag !== 'li' && !heading.test(token.tag)) {
            return;
        }
        if (token.nesting === 1) {
            (this.containers ??= []).push(this.openTags.length);
            return;
        }
        const depth = this.containers?.pop();
        // Inside raw text or unfinished markup the generated end tag is not an HTML boundary.
        if (depth === undefined || literal) {
            return;
        }
        if (this.openTags.length > depth) {
            this.closeTo(depth, false);
            if (cell) {
                this.reopen = undefined;
            }
        }
    }

    // Check the entire candidate before skipping any tags, including when
    // looking ahead on behalf of an earlier formula in the same text run.
    static crossesBoundary(src: string, pos: number, end: number): boolean {
        const prefix = src.slice(0, end);
        rawBoundary.lastIndex = pos;
        let match;
        while ((match = rawBoundary.exec(prefix))) {
            if (!match[1] || new HtmlContext().assignedTagEnd(src, match[1], rawBoundary.lastIndex) !== undefined) {
                return true;
            }
        }
        return false;
    }

    get protected(): boolean {
        return !!(this.plaintext || this.protectedTags.length || this.reopen?.code || this.until || this.tag);
    }

    get inHtml(): boolean {
        // A paragraph directly in a table or row is inserted before the
        // table, so only an element outside that table can enclose it.
        return !!this.reopen || (this.openTags.length > 0 && !(this.openTags[0] === 'table' && tableFrame.test(this.openTags.at(-1)!)));
    }

    private get continuesAttributes(): boolean {
        // Markdown-it trims the whitespace separating the name from the next block.
        return !!this.followingInline && attributeContinuation.test(' ' + this.followingInline);
    }

    continueMarkup(src: string, pos: number, end = this.until?.exec(src.slice(pos))): number {
        if (!this.until) {
            return this.continueTag(src, pos);
        }
        if (!end) {
            return -1;
        }
        this.until = undefined;
        return pos + end.index + end[0].length;
    }

    private finishTag(name: string, selfClosing: boolean) {
        const closing = name[0] === '/';
        if (this.reopen && (!closing || formatting.test(name.slice(1)))) {
            this.restoreFormatting();
        }
        let top = this.top;
        // MathML text integration points keep these two children in MathML.
        if (top === '#integration' && (name === 'mglyph' || name === 'malignmark') && mathIntegration.test(this.openTags.at(-1)!)) {
            if (!selfClosing) {
                this.openTag(':' + name, 'math');
            }
            return;
        }
        if (top === 'svg' || top === 'math') {
            if (foreignBreakout.test(name) || (name === 'font' && foreignAttributes(name, this.attributes))) {
                this.exitForeign();
                top = this.top;
            } else if (!closing) {
                if (!selfClosing) {
                    // A foreign td, for example, must not shadow an enclosing HTML table cell.
                    const tag = ':' + name;
                    if (top === 'math' && name === 'svg' && this.openTags.at(-1) === ':annotation-xml') {
                        this.openTag(tag, 'svg');
                    } else {
                        const integration = top === 'svg' ? svgIntegration.test(tag)
                            : mathIntegration.test(tag) || (name === 'annotation-xml' && foreignAttributes(name, this.attributes));
                        this.openTag(tag, integration ? '#integration' : '');
                    }
                }
                return;
            }
        }
        if (!top) {
            this.onTag?.(name);
        }
        if (closing) {
            this.closeTag(name.slice(1));
            return;
        }
        if (name === 'body' || name === 'head' || name === 'html') {
            return;
        }
        if (!this.tags.tables && (cellName.test(name) || (name !== 'table' && tableFrame.test(name)) || name === 'caption')) {
            return;
        }
        const form = name === 'form' && this.tags.lastIndex('template') < 0;
        if (form && this.tags.formIndex !== undefined) {
            return;
        }
        if (name === 'form' && this.tags.tables && tableFrame.test(this.openTags.at(-1)!)) {
            // In table mode a form is immediately popped, but retains its pointer.
            if (form) {
                this.tags.formIndex = -1;
            }
            return;
        }
        if ((!top || top === '#integration') && (this.openTags.length || this.paragraph)) {
            this.closeImplied(name);
        }
        if (form) {
            this.tags.formIndex = this.openTags.length;
        }
        if (name === 'plaintext') {
            // The HTML tokenizer never leaves PLAINTEXT, even for </plaintext>.
            this.plaintext = true;
        } else if (name === 'svg' || name === 'math') {
            // A trailing slash only closes elements in foreign content.
            if (!selfClosing) {
                this.openTag(':' + name, name);
            }
        } else if (name !== '!' && !voidTag.test(name)) {
            this.openTag(name);
        }
    }

    private continueTag(src: string, pos: number, requireEnd = false): number {
        const start = pos;
        const collect = this.tag === 'font' || this.tag === 'annotation-xml';
        while (this.tag && pos < src.length) {
            const char = src[pos++];
            if (this.quote) {
                if (char === this.quote) {
                    this.quote = '';
                }
            } else if (requireEnd && char === '<') {
                break;
            } else if (char === '>') {
                if (collect) {
                    this.attributes += src.slice(start, pos - 1);
                }
                this.finishTag(this.tag, src[pos - 2] === '/' && this.attribute !== 'unquoted');
                this.tag = this.attributes = '';
                this.attribute = 'name';
            } else if ((this.attribute === 'beforeValue' || this.tag === '!') && (char === '"' || char === "'")) {
                this.quote = char;
                this.attribute = 'name';
            } else if (this.attribute === 'name' && char === '=') {
                this.attribute = 'beforeValue';
            } else if (this.attribute === 'beforeValue' && !/\s/.test(char)) {
                this.attribute = 'unquoted';
            } else if (this.attribute === 'unquoted' && /\s/.test(char)) {
                this.attribute = 'name';
            }
        }
        if (collect && this.tag && pos === src.length) {
            this.attributes += src.slice(start) + '\n';
        }
        return pos;
    }

    private assignedTagEnd(src: string, name: string, pos: number): number | undefined {
        this.tag = name.slice(1).toLowerCase();
        const end = this.continueTag(src, pos, true);
        if (!this.tag || (end === src.length && src.endsWith('\n')
            && (this.quote || this.attribute === 'beforeValue' || protectedName.test(this.tag) || this.continuesAttributes))) {
            return end;
        }
        this.tag = this.quote = this.attributes = '';
        this.attribute = 'name';
        return undefined;
    }

    private scanScript(src: string, pos: number): number {
        // In double-escaped script data </script> returns to escaped data, not HTML.
        // Leave the dashes of <!-- visible so <!--> can immediately end the escape.
        scriptMarker.lastIndex = pos;
        let match;
        while ((match = scriptMarker.exec(src))) {
            const marker = match[0];
            if (marker === '>') {
                // Unlike an HTML comment, escaped script data does not end on --!>.
                if (src.startsWith('-->', match.index - 2)) {
                    this.scriptState = 'data';
                }
            } else if (marker === '<!') {
                if (this.scriptState === 'data') {
                    this.scriptState = 'escaped';
                }
            } else if (marker[1] === '/') {
                if (this.scriptState !== 'doubleEscaped') {
                    this.scriptState = 'data';
                    this.tag = '/script';
                    return scriptMarker.lastIndex;
                }
                this.scriptState = 'escaped';
            } else if (this.scriptState === 'escaped') {
                this.scriptState = 'doubleEscaped';
            }
        }
        return src.length;
    }

    scan(src: string, math?: {
        angle: FormulaEnd;
        text?(start: number, end: number): void;
    }, inline?: StateInline, pos = 0) {
        const pattern = inline ? inlineLookahead : this.onTag ? rawLookahead : markup;
        while (!this.plaintext && pos < src.length) {
            if (this.until || this.tag) {
                pos = this.continueMarkup(src, pos);
                if (pos < 0) {
                    return;
                }
            } else {
                const top = this.reopen?.code ? 'code' : this.top;
                if (top === 'script') {
                    pos = this.scanScript(src, pos);
                    continue;
                }
                const close = top && rawTextClosers.get(top);
                if (close) {
                    close.lastIndex = pos;
                    if (!close.test(src)) {
                        return;
                    }
                    this.tag = '/' + top;
                    pos = close.lastIndex;
                    continue;
                }
                pattern.lastIndex = pos;
                let match;
                let mathEnd = pos;
                // An assignment may be prose ("a<b and n=1"). Use the same
                // quote-aware scanner before committing to a text boundary.
                while ((match = pattern.exec(src))) {
                    if (match[3] && !this.continuesAttributes && !protectedName.test(match[3].slice(1).toLowerCase())) {
                        continue;
                    }
                    if (inline && match[0][0] !== '<') {
                        inline.pos = match.index;
                        inline.md.inline.skipToken(inline);
                        pattern.lastIndex = inline.pos;
                        continue;
                    }
                    // An apparent raw attribute can span several formulas, e.g.
                    // "$x<y + z$ and $u$ if $y>z$". Check the first formula alone.
                    operandAt.lastIndex = match.index;
                    if (math && !top && (match[2] || match[0].includes('$') || angleName(src, match.index) || operandAt.test(src))) {
                        mathEnd = math.angle(mathEnd, match.index);
                        if (mathEnd > match.index) {
                            pattern.lastIndex = mathEnd;
                            continue;
                        }
                    }
                    if (!match[1]) {
                        break;
                    }
                    const end = this.assignedTagEnd(src, match[1], pattern.lastIndex);
                    if (end !== undefined) {
                        pattern.lastIndex = end;
                        break;
                    }
                }
                if (!top && math?.text && pos < (match?.index ?? src.length)) {
                    math.text(pos, match?.index ?? src.length);
                }
                if (!match) {
                    return;
                }
                pos = pattern.lastIndex;
                if (match[1]) {
                    continue;
                }
                switch (match[0]) {
                    case '<!--':
                        // Only <!--> and <!---> close before a full terminator.
                        if (src[pos] === '>' || src.startsWith('->', pos)) {
                            pos += src[pos] === '>' ? 1 : 2;
                        } else {
                            this.until = /--!?>/;
                        }
                        break;
                    case '<![CDATA[': this.until = top === 'svg' || top === 'math' ? /\]\]>/ : bogusCommentEnd; break;
                    case '<?': this.until = bogusCommentEnd; break;
                    case '<!':
                        if (/^doctype/i.test(src.slice(pos, pos + 7))) {
                            this.tag = '!';
                        } else {
                            this.until = bogusCommentEnd;
                        }
                        break;
                    default: this.tag = match[0].slice(1).toLowerCase();
                }
            }
        }
    }
}

function hasAmbiguousComparison(src: string): boolean {
    const end = src.lastIndexOf('</');
    if (end <= 0) {
        return false;
    }
    return angle.test(src.slice(0, end));
}

// An earlier tag can change entity decoding or claim the closing tag of an apparent comparison.
function needsEarlierTags(state: StateCore): boolean {
    const entities = state.src.includes('&');
    if (!entities && !state.src.includes('</')) {
        return false;
    }
    let seenTag = false;
    for (const { type, content } of state.tokens) {
        if (type === 'math_block' || (type === 'inline' && /[$\\]/.test(content))) {
            // A block start in the same inline run can close the generated
            // paragraph and any span opened before it.
            if ((entities && content.includes('&') && (seenTag || content.includes('<')))
                || (seenTag && type === 'inline' && hasAmbiguousComparison(content))) {
                return true;
            }
        }
        seenTag ||= type === 'html_block' || (type === 'inline' && content.includes('<'));
    }
    return false;
}

export function handleMathInHtml(state: StateCore, options: MarkdownKatexOptions | undefined, matchMath: MatchMath) {
    if (!state.md.options.html || !state.src.includes('<')) {
        return;
    }
    const enabled = options?.enableMathInlineInHtml || options?.enableMathBlockInHtml;
    const scanBlocks = (enabled || state.src.includes('<!--')) && state.tokens.some(t => t.type === 'html_block');
    if (!scanBlocks && !protectedTag.test(state.src) && !needsEarlierTags(state)) {
        return;
    }
    const context = new HtmlContext();
    const candidates = options?.enableLatexDelimiters ? /\$|\\(?:\(|\[)/g : /\$/g;
    const tokens: Token[] = [];
    let next = 0;

    // Pause at each inline run. Markdown-it parses it once, then finishInline
    // picks up any trailing tags before we prepare the next block.
    function advance() {
        while (next < state.tokens.length) {
            const token = state.tokens[next++];
            context.trackContainer(token);
            if (token.type === 'html_block') {
                appendHtml(token);
                continue;
            }
            tokens.push(token);
            if (context.protected && token.type === 'fence') {
                protectedFences.add(token);
            } else if (context.protected && token.type === 'math_block') {
                const source = blockSource.get(token);
                if (source !== undefined) {
                    token.content = source;
                    token.type = 'inline';
                    token.tag = token.markup = '';
                    token.children = [];
                }
            } else if (token.type === 'math_block' && context.inHtml) {
                token.content = decodeHtmlMath(token.content);
            }
            if (token.type === 'inline' && token.children) {
                // A blank line can split an attribute or comment across Markdown blocks.
                const match = context.until?.exec(token.content);
                const until = match?.[0] ?? '';
                const end = context.continueMarkup(token.content, 0, match);
                if (end > until.length) {
                    const prefix = new state.Token('text', '', 0);
                    prefix.content = state.md.utils.unescapeAll(token.content.slice(0, end - until.length));
                    token.children.push(prefix);
                }
                if (end > 0) {
                    if (until) {
                        // Escaping the '>' would leave the browser inside the comment.
                        const close = new state.Token('html_inline', '', 0);
                        close.content = until;
                        token.children.push(close);
                    }
                    token.content = token.content.slice(end);
                }
                const initialTags = context.inHtml && hasAmbiguousComparison(token.content) ? context.comparisonTags() : undefined;
                const needsProtection = context.protected || protectedTag.test(token.content);
                inlineContexts.set(token.children, { html: context, initialTags, next: 0, advance, needsProtection });
                return;
            }
        }
        state.tokens = tokens;
    }

    function appendHtml(token: Token) {
        const src = token.content;
        const following = state.tokens[next];
        const continuation = following?.type === 'paragraph_open' ? state.tokens[next + 1] : following;
        context.followingInline = continuation?.type === 'inline' ? continuation.content : undefined;
        candidates.lastIndex = 0;
        if (!enabled || !candidates.test(src)) {
            context.scan(src);
            tokens.push(token);
            return;
        }
        let offset = 0;
        const pushHtml = (end: number) => {
            if (offset === 0 || offset < end) {
                // Keep the original source map without triggering block renderers between formulas.
                const part = offset === 0 ? token : new state.Token('html_inline', '', 0);
                part.level = token.level;
                part.content = src.slice(offset, end);
                tokens.push(part);
            }
        };
        function text(start: number, end: number) {
            const run = src.slice(start, end);
            candidates.lastIndex = 0;
            let candidate;
            while ((candidate = candidates.exec(run))) {
                const pos = start + candidate.index;
                const math = matchMath(src, pos);
                if (!math || pairs?.isDisplayCloser(pos, math)) {
                    continue;
                }
                if (math.end > end) {
                    if (math.markup === '$$') {
                        getPairs().rejectDisplay(math);
                    }
                    continue;
                }
                candidates.lastIndex = math.end - start;
                if (!(math.display ? options?.enableMathBlockInHtml : options?.enableMathInlineInHtml)) {
                    continue;
                }
                pushHtml(pos);
                const part = new state.Token(math.display ? 'math_inline_block' : 'math_inline', 'math', 0);
                part.level = token.level;
                part.block = true;
                part.markup = math.markup;
                part.content = decodeHtmlMath(math.content);
                tokens.push(part);
                offset = math.end;
            }
        }
        let pairs: TagPairs | undefined;
        const getPairs = () => pairs ??= new TagPairs(src, matchMath, !!options?.enableLatexDelimiters, options);
        context.scan(src, {
            text,
            angle(start, index) {
                const tags = getPairs();
                const end = tags.formulaEnd(start, index);
                return end > index && tags.has(index, end, context) ? index : end;
            }
        });
        pushHtml(src.length);
    }
    advance();
}
