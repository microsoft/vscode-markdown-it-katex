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
    invalidCloser?: boolean;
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
// A complete literal run containing neither math nor Markdown boundaries
// cannot protect a later formula. Avoid tracking HTML just for these runs.
const simpleLiteral = /(code|pre)>(?:[^<$`\\\]|\n!]|!(?!\[)|\](?![[(]))*<\/\1>/;
const simpleBlock = new RegExp(`^<${simpleLiteral.source}\\s*$`, 'i');
// With raw HTML math disabled, only unfinished tags or comments can carry
// markup into the next block. A quoted '>' does not finish a tag.
const completeTags = /^[^<]*(?:<\/?[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>[^<]*)*$/i;
const needsProtection = new RegExp(`<(?!${simpleLiteral.source})(?:${protectedNames})(?=[\\s/>])`, 'i');
const protectedName = new RegExp(`^(?:${protectedNames})$`);
const splitProtectedClose = new RegExp(`</(?:${protectedNames})\\s*$`, 'i');
const bogusCommentEnd = />/;

// Raw HTML also permits names outside Markdown's ASCII tag grammar.
const rawName = /[a-z][^\t\n\f\r /<>]*(?:<(?!\/)[^\t\n\f\r /<>]*)?/;
const tag = new RegExp(`</${rawName.source}(?=${tagBoundary.source})|<${rawName.source}` + /(?=(?:\s+[a-z_:][\w.:-]*)*\s*\/?>)/.source);
const rawAttributes = /(?:[\t\n\f\r ]+[^\t\n\f\r "'<>/=]+(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"[^"]*"|'[^']*'|[^\t\n\f\r "'<>`=]+))?)+[\t\n\f\r ]*\/?>/;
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
    /<!--|<[!?]/.source, tag.source, blockOpener.source,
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
const paragraphScope = /^(?:p|applet|button|caption|marquee|object|select|table|td|th|template)$/;
const heading = /^h[1-6]$/;
const headings = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
const definition = /^d[dt]$/;
const formatting = /^(?:a|b|big|code|em|font|i|nobr|s|small|strike|strong|tt|u)$/;
const formattingBoundary = /^(?:applet|caption|marquee|object|td|th|template)$/;
const tableFrame = /^(?:table|colgroup|tbody|tfoot|thead|tr)$/;
const cellName = /^(?:td|th)$/;
const endsCell = /^(?:caption|col|colgroup|tbody|td|tfoot|th|thead|tr)$/;
const specialElement = /^(?:applet|button|caption|colgroup|frameset|head|html|iframe|marquee|noembed|noframes|noscript|object|script|select|style|tbody|td|template|textarea|tfoot|th|thead|title|tr)$/;
const foreignBreakout = /^(?:b|big|blockquote|body|br|center|code|dd|div|dl|dt|em|embed|h[1-6]|head|hr|i|img|li|listing|menu|meta|nobr|ol|p|pre|ruby|s|small|span|strike|strong|sub|sup|table|tt|u|ul|var|\/br|\/p)$/;
const svgIntegration = /^:(?:desc|foreignobject|title)$/;
const mathIntegration = /^:(?:mi|mo|mn|ms|mtext)$/;

const htmlSpace = /[\t\n\f\r ]/;
const attributes = /([^\t\n\f\r /=<>]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r >]*)))?/g;

// Skip complete values so title="color" does not make a font tag break out.
function foreignAttributes(name: string, source: string): boolean {
    for (const match of source.matchAll(attributes)) {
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

function formattingKey(name: string, source: string): string {
    const values = new Map<string, string>();
    for (const match of source.matchAll(attributes)) {
        const attr = match[1].toLowerCase();
        if (!values.has(attr)) {
            values.set(attr, decodeHTMLAttribute(match[2] ?? match[3] ?? match[4] ?? ''));
        }
    }
    return values.size ? name + JSON.stringify([...values].sort(([a], [b]) => a.localeCompare(b))) : name;
}

const blockContexts = new WeakMap<StateBlock, { html: HtmlContext; next: number }>();
type InlineContext = {
    html: HtmlContext;
    next: number;
    initialTags?: TagStack;
    advance?: () => void;
    needsProtection: boolean;
    literalEnd?: number;
    pairing?: boolean;
    lastTag?: number;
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
            walkInline(inline, context.html);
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
        if (!run && (context.html.foreign || (!context.html.protected && (context.lastTag ??= state.src.lastIndexOf('<')) > state.pos))) {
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
    const context = scanInline(state);
    return !!context && (context.html.protected || state.pos < (context.literalEnd ?? 0));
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
// Single variables and numbers separated by minus signs can spell a
// custom element name. Give a matching end tag priority, as for <x>.
const angleOperand = /(?:[a-z][a-z0-9]*|[a-z]\d*(?:-(?:\d*[a-z]\d*|\d+))+)/;
const angle = new RegExp(`<(?!(?:${htmlNames})[ \\t]*>)${angleOperand.source}[ \\t]*>`, 'i');
const angleCloser = new RegExp(`</(?!(?:${htmlNames})${tagBoundary.source})(${angleOperand.source})(?=${tagBoundary.source})`, 'i');
const angleClosers = new RegExp(angleCloser, 'ig');
const angles = new RegExp(angle, 'ig');
const angleAt = new RegExp(angle, 'iy');
// These are valid tokenizer names too, but in a formula prefer operands
// with subscripts, operators or TeX commands over an attribute-free tag.
const operand = new RegExp(`<${angleOperand.source}` + /[_+^\\=()*{}][^\t\n\f\r /<>]*[ \t]*>/.source);
const operandAt = new RegExp(operand, 'iy');
const inlineMarkup = /<(?:[!?]|\/[a-z][a-z0-9-]*\s*>|[a-z][a-z0-9-]*(?:\s+[a-z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>)/;
const inlineLookahead = new RegExp(`<!--|<[!?]|(?=${inlineMarkup.source})` + /<\/?[a-z][a-z0-9-]*/.source, 'gi');
const inlineTag = new RegExp(`(?!${angle.source})${inlineMarkup.source}`, 'i');
const markdownBoundary = /`|^\]|\]\(|\[$/;
const inlineMarkupAt = new RegExp(inlineMarkup, 'iy');
const rawBoundary = new RegExp(`(?!${angle.source}|${operand.source})(?:${markup.source})`, 'gi');
const inlinePairs = new WeakMap<StateInline, TagPairs>();

// A single end tag belonging to the enclosing formatting cannot claim
// an angle inside it. Anchors are different: another link can close them.
function hasFreeCloser(src: string): boolean {
    return src.includes('</') && (src[0] !== '<' || !/^<([bisu])>[^]*<\/\1\s*>$/i.test(src) || src.indexOf('</') !== src.lastIndexOf('</'));
}

// Check a single following tag or tag pair without allocating a pairing
// index. Stop at the next tag, not the end of a long run of comparisons.
function mayPairAngle(src: string, index: number, content: string): boolean {
    let next = src.indexOf('<', index + 1);
    if (next >= 0 && src[next + 1] !== '/') {
        next = src.indexOf('<', next + 1);
    }
    if (next < 0) {
        return false;
    }
    if (src.indexOf('<', next + 1) >= 0) {
        return true;
    }
    if (src[next + 1] !== '/' || !hasFreeCloser(src)) {
        return false;
    }
    const close = angleCloser.exec(src.slice(next));
    return !!close && content.toLowerCase().includes('<' + close[1].toLowerCase());
}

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

type AngleFormula = { end: number; tags: string[]; paired: Set<number> };
type Candidates = Map<string, AngleFormula[]>;

// Pair a closer with a real opener first, then the nearest ambiguous formula.
// Rejecting one angle makes its siblings real tags too.
class AnglePairs {
    private pending: Candidates = new Map();
    private readonly scopes: Candidates[] = [];
    readonly html: HtmlContext;

    constructor(outer?: TagStack) {
        this.html = new HtmlContext((tag, generated) => {
            if (tag === 'a' || generated) {
                // A new anchor closes any earlier anchor. The end of a link
                // label also consumes any anchor opened within that label.
                this.pending.delete('a');
                return;
            }
            if (tag[0] !== '/' || this.html.hasOpen(tag.slice(1))) {
                return;
            }
            const openers = this.pending.get(tag.slice(1));
            let formula;
            while ((formula = openers?.pop())) {
                if (!formula.paired.has(formula.end)) {
                    formula.paired.add(formula.end);
                    for (const name of formula.tags) {
                        this.html.openTag(name);
                    }
                    break;
                }
            }
        }, outer, opening => {
            if (opening) {
                this.scopes.push(this.pending);
                this.pending = new Map();
            } else {
                this.pending = this.scopes.pop() ?? new Map();
            }
        });
    }

    add(src: string, pos: number, end: number, paired: Set<number>, formattingOnly = false) {
        const formula: AngleFormula = { end, tags: [], paired };
        for (let i = pos; i >= 0 && i < end; i = src.indexOf('<', i + 1)) {
            const tag = angleName(src, i);
            if (tag && (!formattingOnly || formatting.test(tag))) {
                formula.tags.push(tag);
                const positions = this.pending.get(tag) ?? [];
                positions.push(formula);
                this.pending.set(tag, positions);
            }
        }
    }
}

// Visit generated links in source order, including the visible contents of
// their labels, without emitting tokens or visiting image alt text and titles.
function walkInline(inline: StateInline, html: HtmlContext, formula?: (pos: number, end: number) => void) {
    const { src, md } = inline;
    inlineContexts.set(inline.tokens, { html, next: 0, needsProtection: true, pairing: !!formula });
    let labelEnd = -1;
    let linkEnd = -1;
    let markers: Map<number, Token[]> | undefined;
    while (inline.pos < src.length) {
        const start = inline.pos;
        if (start === labelEnd) {
            html.trackInlineTag('a', -1);
            inline.pos = linkEnd;
            inline.posMax = src.length;
            continue;
        }
        if (html.foreign && /[*_~]/.test(src[start])) {
            markers ??= resolveFormatting(inline);
            for (const marker of markers.get(start) ?? []) {
                html.trackInline(marker);
            }
        }
        md.inline.skipToken(inline);
        if (html.foreign) {
            const code = src[start] === '`' && inline.pos > start + 1 && /[^`]/.test(src.slice(start, inline.pos));
            const image = src.startsWith('![', start) && inline.pos > start + 1;
            const br = (src[start] === '\n' && (md.options.breaks || src.slice(start - 2, start) === '  '))
                || src.startsWith('\\\n', start);
            if (code || image || br) {
                html.exitForeign();
            }
        }
        if (inline.pos === start + 1) {
            continue;
        }
        if (src[start] === '[') {
            const end = md.helpers.parseLinkLabel(inline, start, true);
            if (end > start && end < inline.pos && (end + 1 < inline.pos || inline.env?.references?.[md.utils.normalizeReference(src.slice(start + 1, end))])) {
                html.trackInlineTag('a', 1);
                labelEnd = end;
                linkEnd = inline.pos;
                inline.pos = start + 1;
                inline.posMax = end;
            }
        } else if (src[start] === '<') {
            // A consumed angle token that isn't HTML is an autolink.
            inlineMarkupAt.lastIndex = start;
            if (inlineMarkupAt.test(src)) {
                html.scan(src.slice(start, inline.pos));
            } else {
                html.trackInlineTag('a', 1);
                html.trackInlineTag('a', -1);
            }
        } else if (formula && !html.protected && (src[start] === '$' || src[start] === '\\')) {
            formula(start, inline.pos);
        }
    }
}

const laterPairs = new WeakMap<Token | Token[], Set<number>>();
const formattingAngle = /<[abisu][ \t]*>/i;

// Only active formatting survives the generated </p>. Index visible closers
// once, giving real open tags priority over the nearest ambiguous operand.
function pairParagraphs(state: StateCore, matchMath: MatchMath, options?: MarkdownKatexOptions) {
    const pairs = new AnglePairs();
    const { html } = pairs;
    for (const token of state.tokens) {
        html.trackContainer(token);
        const src = token.content;
        if (token.type === 'html_block') {
            if (!(options?.enableMathInlineInHtml || options?.enableMathBlockInHtml) || !hasDelimitedAngle(src)) {
                html.scan(src);
                continue;
            }
            const tags = new TagPairs(src, matchMath, !!options.enableLatexDelimiters, options);
            const paired = new Set<number>();
            laterPairs.set(token, paired);
            html.scan(src, {
                angle(start, index) {
                    const end = tags.formulaEnd(start, index);
                    pairs.add(src, index, end, paired, true);
                    return end;
                }
            });
        } else if (token.type === 'inline' && token.children && (src.includes('<') || src.includes('['))) {
            const inline = new state.md.inline.State(src, state.md, state.env, []);
            const paired = new Set<number>();
            laterPairs.set(token.children, paired);
            walkInline(inline, html, (pos, end) => {
                const math = matchMath(src, pos);
                if (math?.end === end && formattingAngle.test(math.content)) {
                    pairs.add(src, src.indexOf('<', pos), end, paired, true);
                }
            });
        }
    }
}

class TagPairs {
    private closers?: Set<string>;
    private paired?: Set<number>;
    private readonly candidates: RegExp;
    private rejected?: MathMatch;
    private rejectedClosers?: Set<number>;

    constructor(
        private readonly src: string,
        private readonly matchMath: MatchMath,
        latex: boolean,
        private readonly options?: MarkdownKatexOptions,
    ) {
        this.candidates = latex ? /\$|\\(?:\(|\[)/g : /\$/g;
    }

    reject(math: MathMatch) {
        if (math.markup[0] === '$') {
            // The first dollar may be hidden in an attribute or protected element.
            this.rejected = math;
        }
    }

    isRejectedCloser(pos: number, math: MathMatch | undefined): boolean {
        const known = this.rejectedClosers?.has(pos);
        if (!this.rejected || pos < this.rejected.end - this.rejected.markup.length || this.src[pos] !== '$') {
            return !!known;
        }
        // Consume the first visible dollar even when it cannot open math.
        const display = this.rejected.display;
        this.rejected = undefined;
        if (known || !math || math.display !== display) {
            return !!known;
        }
        if (!display && !markdownBoundary.test(math.content)) {
            // Pair a run of ambiguous, spaced dollars from the right. An
            // unmatched price before HTML must not displace complete pairs.
            let opener = true;
            let next = math;
            while (!next.content.includes('<')) {
                const candidate = this.matchMath(this.src, next.end - 1);
                if (!candidate || candidate.invalidCloser || markdownBoundary.test(candidate.content)
                    || inlineTag.test(candidate.content) || /<[a-z]\s*>\s*$/i.test(candidate.content)) {
                    break;
                }
                opener = !opener;
                next = candidate;
            }
            if (opener) {
                return false;
            }
        } else if (display && !math.content.startsWith(']')) {
            // Don't typeset the separator in "b$$ then $$z$$", but allow an
            // unmatched opener before a tag followed by a complete "$$ z $$".
            const disabled = this.options && !this.options.enableMathBlockInHtml;
            const standalone = math.end === this.src.length || this.src.startsWith('</', math.end)
                || (this.src[pos - 1] === '>' && /\s/.test(this.src[math.end]));
            if (!disabled && !math.content.startsWith('</') && (standalone || !/^[,.;:!?]?\s/.test(math.content))) {
                return false;
            }
        }
        (this.rejectedClosers ??= new Set()).add(pos);
        return true;
    }

    formulaEnd(start: number, index: number): number {
        const { candidates, options, src } = this;
        // Only look for openers before the angle, but allow their closers to follow it.
        const prefix = src.slice(0, index);
        candidates.lastIndex = start;
        let candidate;
        while ((candidate = candidates.exec(prefix))) {
            const math = this.matchMath(src, candidate.index);
            if (!this.isRejectedCloser(candidate.index, math) && math) {
                if (math.end > index) {
                    const enabled = !options || (math.display ? options.enableMathBlockInHtml : options.enableMathInlineInHtml);
                    if (!enabled || math.invalidCloser || (options ? HtmlContext.crossesBoundary(src, index, math.end) : crossesInlineTag(src, candidate.index, math))) {
                        this.reject(math);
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
            const pattern = this.options ? angleClosers : /<\/([a-z][a-z0-9-]*)\s*>/gi;
            pattern.lastIndex = 0;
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
        // A silent link-label probe hasn't emitted the label's opening tags.
        // Start from the same initial context in both passes, including the label.
        const outer = context instanceof HtmlContext ? context.comparisonTags() : inlineContexts.get(context.tokens)?.initialTags;
        const candidates = new AnglePairs(outer);
        this.paired = paired;
        // Without escapes, code, links or autolinks, scan tag boundaries
        // directly rather than invoking every inline rule a second time.
        const raw = context instanceof HtmlContext;
        if (raw || !/[\\`[:@]/.test(src)) {
            candidates.html.scan(src, {
                inline: !raw,
                angle: (start, pos) => {
                    const limit = pos === index ? end : this.formulaEnd(start, pos);
                    candidates.add(src, pos, limit, paired);
                    return limit;
                }
            }, raw ? index : 0);
        } else {
            // Silent link-label parsing can itself encounter math in this run.
            const inline = new context.md.inline.State(src, context.md, context.env, []);
            inlinePairs.set(inline, this);
            walkInline(inline, candidates.html, (pos, limit) => {
                const first = src.slice(pos, limit).indexOf('<');
                if (first >= 0) {
                    candidates.add(src, pos + first, limit, paired);
                }
            });
        }
        return paired.has(end);
    }
}

export function containsHtml(state: StateInline, math: MathMatch | undefined, matchMath: MatchMath, latex: boolean): boolean {
    if (inlinePairs.get(state)?.isRejectedCloser(state.pos, math)) {
        return true;
    }
    if (!math) {
        return false;
    }
    const { markup, content, end } = math;
    const firstAngle = content.indexOf('<');
    if (firstAngle < 0) {
        return false;
    }
    const start = state.pos + markup.length;
    const crosses = laterPairs.get(state.tokens)?.has(end) || crossesInlineTag(state.src, state.pos, math);
    if (!crosses && (!mayPairAngle(state.src, start + firstAngle, content)
        || (inlineContexts.get(state.tokens)?.pairing && formattingAngle.test(content)))) {
        return false;
    }
    const pos = content.search(angle);
    if (!crosses && pos < 0) {
        return false;
    }
    let pairs = inlinePairs.get(state);
    if (!pairs) {
        pairs = new TagPairs(state.src, matchMath, latex);
        inlinePairs.set(state, pairs);
    }
    if (crosses || pairs.has(start + pos, end, state)) {
        pairs.reject(math);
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
        if (name === 'select' || formattingBoundary.test(name)) {
            (this.scopeBarriers ??= []).push(this.names.length - 1);
        }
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
    private formattingAttributes?: Map<number, string>;
    private reopen?: { tags: { name: string; attributes?: string }[]; code: boolean };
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

    constructor(
        private readonly onTag?: (tag: string, generated?: boolean) => void,
        private readonly tags = new TagStack(),
        private readonly onMarker?: (opening: boolean) => void,
    ) { }

    get openTags(): readonly string[] {
        return this.tags.names;
    }

    hasOpen(name: string) {
        return this.tags.lastIndex(name) >= 0;
    }

    private get top() {
        return this.protectedTags.at(-1)?.name;
    }

    get foreign() {
        return this.top === 'svg' || this.top === 'math';
    }

    openTag(name: string, mode = protectedName.test(name) ? name : '', attributes?: string) {
        if (this.onMarker && formattingBoundary.test(name)) {
            this.onMarker(true);
        }
        if (attributes && formatting.test(name)) {
            (this.formattingAttributes ??= new Map()).set(this.openTags.length, attributes);
        }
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
        this.formattingAttributes?.delete(this.openTags.length - 1);
        const name = this.tags.pop();
        while (this.protectedTags.length && this.protectedTags[this.protectedTags.length - 1].index >= this.openTags.length) {
            this.protectedTags.pop();
        }
        if (this.paragraph && this.paragraph.depth > this.openTags.length) {
            this.paragraph.depth = this.openTags.length;
        }
        if (this.containers) {
            this.trimDepths(this.containers);
        }
        if (this.inlineDepths) {
            this.trimDepths(this.inlineDepths);
        }
        if (formattingBoundary.test(name)) {
            this.reopen = undefined;
            this.onMarker?.(false);
        }
        return name;
    }

    private trimDepths(depths: number[]) {
        for (let i = depths.length - 1; i >= 0 && depths[i] > this.openTags.length; i--) {
            depths[i] = this.openTags.length;
        }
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
        const index = form ? this.tags.formIndex ?? -1 : heading.test(name)
            ? Math.max(...headings.map(tag => this.tags.lastIndex(tag)))
            : this.tags.lastIndex(name);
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
            this.formattingAttributes?.delete(index);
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
            const attributes = this.formattingAttributes?.get(this.openTags.length - 1);
            const tag = this.popTag();
            // Popping a table past an unclosed formatting marker leaves the
            // formatting before that marker outside the reconstruction list.
            if (closingTable && (tag === 'object' || tag === 'applet' || tag === 'marquee')) {
                reconstruct = false;
            }
            if (reconstruct && (!explicit || this.openTags.length > depth) && formatting.test(tag)) {
                this.reopen ??= { tags: [], code: false };
                this.reopen.tags.push({ name: tag, attributes });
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
        const tags = this.reopen.tags;
        // Only the newest three equivalent entries can be reconstructed.
        // This limit never evicts elements still on the open stack.
        if (tags.length > 3) {
            const counts = new Map<string, number>();
            let kept = 0;
            for (const tag of tags) {
                const key = tag.attributes ? formattingKey(tag.name, tag.attributes) : tag.name;
                const count = counts.get(key) ?? 0;
                if (count < 3) {
                    counts.set(key, count + 1);
                    tags[kept++] = tag;
                }
            }
            tags.length = kept;
        }
        while (tags.length) {
            const { name, attributes } = tags.pop()!;
            this.openTag(name, undefined, attributes);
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

    exitForeign() {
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
        if (name === 'table' && (scope === 'select' ? this.tags.paragraphScopes?.at(-2) : scope) === 'table') {
            // A select blocks ordinary end tags, not table insertion mode.
            this.closeTag('table');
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
        this.trackInlineTag(token.tag, token.nesting);
    }

    // Code and pre suppress math but still participate in HTML tree construction.
    private get literalMarkup() {
        const top = this.top;
        return this.tag || this.until || this.plaintext || top === 'script' || (top && rawTextClosers.has(top));
    }

    trackInlineTag(tag: string, nesting: number) {
        const literal = this.literalMarkup;
        if (tag === 'a' && !literal && !this.foreign) {
            this.onTag?.(nesting === 1 ? 'a' : '/a', true);
        }
        if (nesting === -1) {
            const depth = this.inlineDepths?.pop();
            if (!literal && depth !== undefined && depth >= 0 && this.openTags.length > depth) {
                if (tag === 'a' && this.tags.lastIndex('a') >= depth) {
                    this.closeTag('a');
                }
                this.closeTo(depth, false);
            }
        } else if (!literal) {
            if (foreignBreakout.test(tag)) {
                this.exitForeign();
            } else if (tag === 'a' && !this.foreign) {
                this.restoreFormatting();
                this.closeImplied('a');
                this.restoreFormatting();
            }
        }
        if (nesting === 1) {
            (this.inlineDepths ??= []).push(literal || this.foreign ? -1 : this.openTags.length);
        }
    }

    trackContainer(token: Token) {
        if (token.hidden) {
            return;
        }
        const code = token.type === 'fence' || token.type === 'code_block';
        const opening = token.nesting === 1 || token.type === 'hr' || code;
        const tag = code ? 'pre' : token.tag;
        // The generated <p> terminates an unfinished, unquoted start tag
        // unless the paragraph itself continues the attribute list.
        if (this.tag && opening && tag === 'p' && !this.quote && this.attribute === 'name'
            && this.followingInline && !this.continuesAttributes && !/^[^<>=$\\]+=/.test(this.followingInline)) {
            this.continueTag('>', 0);
        }
        if (this.until === bogusCommentEnd && (opening || token.nesting === -1)) {
            this.until = undefined;
            return;
        }
        if (!this.tag && !this.until && opening && foreignBreakout.test(tag)) {
            this.exitForeign();
        }
        const literal = this.literalMarkup;
        if (!literal && !this.foreign && opening) {
            this.closeParagraph(tag);
            if (heading.test(tag) && heading.test(this.openTags.at(-1) ?? '')) {
                this.popTag();
            }
        } else if (!this.protected && token.type === 'math_block') {
            this.closeParagraph('p');
        }
        if (!token.nesting) {
            return;
        }
        // Reconstruct before recording the generated container's depth so
        // retained formatting isn't popped and replayed on every block.
        if (opening && !literal && this.reopen) {
            this.restoreFormatting();
        }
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
        if (cell && !literal) {
            this.onMarker?.(opening);
        }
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
        if ((name === 'input' || name === 'select') && this.tags.lastIndex('select') >= 0) {
            const depth = this.openTags.length;
            this.closeTag('select');
            if (name === 'select' && this.openTags.length < depth) {
                return;
            }
        }
        if (!this.tags.tables && (cellName.test(name) || (name !== 'table' && tableFrame.test(name)) || name === 'caption')) {
            return;
        }
        // Table scope crosses ordinary descendants (including code and pre),
        // but stops at a nested table or template.
        if (this.tags.tables && endsCell.test(name)) {
            const cell = Math.max(this.tags.lastIndex('td'), this.tags.lastIndex('th'), this.tags.lastIndex('caption'));
            if (cell > this.tags.lastIndex('table') && cell > this.tags.lastIndex('template')) {
                this.closeTo(cell, true);
            }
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
        if (this.openTags.length || this.paragraph) {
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
        } else if (!voidTag.test(name)) {
            this.openTag(name, undefined, this.attributes);
        }
    }

    private continueTag(src: string, pos: number, requireEnd = false): number {
        const start = pos;
        const collect = this.tag === 'annotation-xml' || formatting.test(this.tag);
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
            } else if (this.attribute === 'beforeValue' && (char === '"' || char === "'")) {
                this.quote = char;
                this.attribute = 'name';
            } else if (this.attribute === 'name' && char === '=') {
                this.attribute = 'beforeValue';
            } else if (this.attribute === 'beforeValue' && !htmlSpace.test(char)) {
                this.attribute = 'unquoted';
            } else if (this.attribute === 'unquoted' && htmlSpace.test(char)) {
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
        inline?: boolean;
        angle: FormulaEnd;
        text?(start: number, end: number): void;
    }, pos = 0) {
        const pattern = math?.inline ? inlineLookahead : this.onTag ? rawLookahead : markup;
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
                    // An apparent raw attribute can span several formulas, e.g.
                    // "$x<y + z$ and $u$ if $y>z$". Check the first formula alone.
                    operandAt.lastIndex = match.index;
                    if (math && !top && match[0][1] !== '/' && (match[2] || match[0].includes('$') || angleName(src, match.index) || operandAt.test(src))) {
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
                    case '<!':
                        // Integration points are themselves foreign elements;
                        // only their HTML children switch back to bogus comments.
                        this.until = this.openTags.at(-1)?.startsWith(':') && src.startsWith('[CDATA[', pos) ? /\]\]>/ : bogusCommentEnd;
                        break;
                    case '<?': this.until = bogusCommentEnd; break;
                    default: {
                        const name = match[0].slice(1).toLowerCase();
                        if (src[pos] === '>') {
                            this.finishTag(name, false);
                            pos++;
                        } else {
                            this.tag = name;
                        }
                    }
                }
            }
        }
    }
}

function delimitedAngles(src: string) {
    const end = Math.max(src.lastIndexOf('$'), src.lastIndexOf('\\'));
    if (end <= 0 || src.indexOf('<') >= end) {
        return '';
    }
    const start = src.search(/[$\\]/);
    const tag = src.indexOf('<', start);
    return tag >= 0 && tag < end ? src.slice(tag, end) : '';
}

function hasDelimitedAngle(src: string): boolean {
    return angle.test(delimitedAngles(src));
}

// An earlier tag can change entity decoding or claim the closing tag of an apparent comparison.
function prepareTagPairs(state: StateCore, matchMath: MatchMath, options?: MarkdownKatexOptions): boolean {
    const entities = state.src.includes('&');
    const closers = angleCloser.test(state.src);
    if (!entities && !closers) {
        return false;
    }
    let seenTag = false;
    let needed = false;
    const firstAngle = new Map<string, number>();
    for (let i = 0; i < state.tokens.length; i++) {
        const { type, content } = state.tokens[i];
        if (type !== 'inline' && type !== 'math_block' && type !== 'html_block') {
            continue;
        }
        const tags = content.includes('<');
        if (entities && (seenTag || tags) && content.includes('&') && (type === 'math_block' || /[$\\]/.test(content))) {
            if (!closers) {
                return true;
            }
            needed = true;
        }
        if (!tags || type === 'math_block') {
            continue;
        }
        const possible = closers && delimitedAngles(content);
        if (possible) {
            angles.lastIndex = 0;
            let match;
            while ((match = angles.exec(possible))) {
                const name = match[0].slice(1, -1).trimEnd().toLowerCase();
                if (!firstAngle.has(name)) {
                    firstAngle.set(name, i);
                }
            }
        }
        if (firstAngle.size && hasFreeCloser(content)) {
            angleClosers.lastIndex = 0;
            let match;
            while ((match = angleClosers.exec(content))) {
                const name = match[1].toLowerCase();
                const first = firstAngle.get(name);
                if (first !== undefined && first < i && formatting.test(name)) {
                    pairParagraphs(state, matchMath, options);
                    return true;
                }
                needed ||= first !== undefined && seenTag && !!possible && type === 'inline';
            }
        }
        seenTag = true;
    }
    return needed;
}

export function handleMathInHtml(state: StateCore, options: MarkdownKatexOptions | undefined, matchMath: MatchMath) {
    if (!state.md.options.html || !state.src.includes('<')) {
        return;
    }
    if (!state.src.includes('$') && !(options?.enableLatexDelimiters && /\\[([]/.test(state.src))
        && !(options?.enableBareBlocks && state.src.includes('\\begin'))
        && !(options?.enableFencedBlocks && /(?:```|~~~)/.test(state.src))) {
        return;
    }
    const enabled = options?.enableMathInlineInHtml || options?.enableMathBlockInHtml;
    const scanBlocks = state.tokens.some(t => t.type === 'html_block' && !simpleBlock.test(t.content) && (enabled || !completeTags.test(t.content)));
    if (!prepareTagPairs(state, matchMath, options) && !scanBlocks && !needsProtection.test(state.src)) {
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
                // Let markdown-it parse emphasis and escapes in a continued
                // attribute, but don't interpret its dollars or embedded tags.
                const literalEnd = end > 0 && !until && !token.content.slice(0, end).includes('<') ? end : 0;
                if (!literalEnd && end > until.length) {
                    const prefix = new state.Token('text', '', 0);
                    prefix.content = state.md.utils.unescapeAll(token.content.slice(0, end - until.length));
                    token.children.push(prefix);
                }
                if (!literalEnd && end > 0) {
                    if (until) {
                        // Escaping the '>' would leave the browser inside the comment.
                        const close = new state.Token('html_inline', '', 0);
                        close.content = until;
                        token.children.push(close);
                    }
                    token.content = token.content.slice(end);
                }
                const initialTags = context.inHtml && token.content.includes('</') && hasDelimitedAngle(token.content) ? context.comparisonTags() : undefined;
                const protect = literalEnd > 0 || context.protected || needsProtection.test(token.content);
                inlineContexts.set(token.children, { html: context, initialTags, next: 0, advance, needsProtection: protect, literalEnd });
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
                if (pairs?.isRejectedCloser(pos, math) || !math) {
                    continue;
                }
                if (math.end > end) {
                    getPairs().reject(math);
                    continue;
                }
                if (math.invalidCloser) {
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
                return end > index && (laterPairs.get(token)?.has(end) || tags.has(index, end, context)) ? index : end;
            }
        });
        pushHtml(src.length);
    }
    advance();
}
