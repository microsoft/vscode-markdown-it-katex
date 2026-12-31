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
const protectedTag = /<(?:code|pre|script|style|textarea)\b/i;
const htmlEntity = /&[a-z#][a-z0-9]{1,31};/gi;

const tag = /<\/[a-z][\w.-]*(?=\s*>)|<[a-z][a-z0-9.-]*(?=(?:\s+[a-z_:][\w.:-]*)*\s*\/?>)/;
const rawAttributes = /(?:\s+[^\s"'<>/=]+)+\s*\/?>/;
// Accept unusual boolean names containing math delimiters, without turning
// TeX operators in "<a | Y>" or "<y - z>" into boolean attributes.
const rawMathTag = /<[a-z][\w.-]*(?=\s[^<>]*(?:\$|\\(?:\(|\[)))/;
// A quoted value disambiguates unusual names. Otherwise don't scan through
// TeX commands, delimiters or operators looking for "=".
const assignedTag = /<[a-z][\w.-]*(?=\s(?:[^<>/=\\$+|]+=|[^<>/=]+=\s*["']))/;
// Only carry a nested opener across blocks when it starts a line and has
// attribute syntax or a protected name. Matching all names splits "$$x\n<y + z$$".
const blockOpener = /(?<=^[ \t]*)<[a-z][\w.-]*(?=\s)/;
const splitAttributes = /(?:[ \t]+[\w.:@\[\]-]+)*[ \t]*\n/;
const markup = new RegExp([
    /<!--|<!\[CDATA\[|<[!?]/.source, tag.source, blockOpener.source,
    `${protectedTag.source}(?=${rawAttributes.source})`,
    `(?<=\\n[ \\t]*)(?:${protectedTag.source}(?=${splitAttributes.source})|${assignedTag.source})`,
    `(${assignedTag.source})`,
    `(${rawMathTag.source})(?=${rawAttributes.source})`,
].join('|'), 'gi');
const rawLookahead = new RegExp(markup);
const inlineLookahead = new RegExp(/\\[\\`<]|`/.source + '|' + markup.source, 'gi');
const voidTag = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;

const blockContexts = new WeakMap<StateBlock, { html: HtmlContext; next: number }>();
const inlineContexts = new WeakMap<Token[], { html: HtmlContext; next: number; advance?: () => void }>();

export function closesProtectedHtml(state: StateBlock, line: string, index: number, end: number): boolean | 'split' {
    if (!state.md.options.html || (!line.includes('>') && !line.includes('</'))) {
        return false;
    }
    const closingTag = line.includes('</') && /<\/(?:code|pre|script|style|textarea)\s*>/i.test(line);
    const split = !closingTag && index + 1 < end && /<\/(?:code|pre|script|style|textarea)\s*$/i.test(line)
        && state.src[state.bMarks[index + 1] + state.tShift[index + 1]] === '>';
    if (!closingTag && !split && !/--!?>|\]\]>|\?>/.test(line)) {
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

function scanInline(tokens: Token[], create = false) {
    let context = inlineContexts.get(tokens);
    if (!context && create) {
        context = { html: new HtmlContext(), next: 0 };
        inlineContexts.set(tokens, context);
    }
    if (!context) {
        return;
    }
    // Only tags recognized by Markdown-it count, not text in backticks or escapes.
    while (context.next < tokens.length) {
        const token = tokens[context.next++];
        if (token.type === 'html_inline') {
            context.html.scan(token.content);
        }
    }
    return context;
}

export function isLiteral(tokens: Token[]): boolean {
    return scanInline(tokens)?.html.protected ?? false;
}

export function decodeHtmlMath(content: string, md: StateCore['md'], tokens?: Token[]): string {
    if (!content.includes('&') || (tokens && (!md.options.html || !scanInline(tokens, true)?.html.openTags.length))) {
        return content;
    }
    // With backslashes, unescaping the whole formula would strip TeX escapes such as \{ and \\.
    return content.includes('\\')
        ? content.replace(htmlEntity, md.utils.unescapeAll)
        : md.utils.unescapeAll(content);
}

export function finishInline(tokens: Token[]): boolean {
    const context = scanInline(tokens);
    if (!context) {
        return false;
    }
    inlineContexts.delete(tokens);
    context.advance?.();
    return true;
}

// A bare single letter can be a comparison (a<b>c) or TeX such as <x>^2.
const angle = /<[a-z]>/i;
const inlineTag = /<(?![a-z]>)(?:[!?]|\/[a-z][a-z0-9-]*\s*>|[a-z][a-z0-9-]*(?:\s+[a-z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>)/i;
const rawBoundary = new RegExp(`(?!<[a-z]>)(?:${markup.source})`, 'gi');
const inlinePairs = new WeakMap<StateInline, TagPairs>();

function isAngle(src: string, index: number): boolean {
    return src[index + 2] === '>' && /[a-z]/i.test(src[index + 1]);
}

type AngleFormula = { end: number; tags: string[] };

// Keep source offsets and visible link labels, but hide destinations, titles
// and images from the tag probe. Silent parsing validates Markdown syntax.
function maskLinkMetadata(inline: StateInline): string {
    const { src, md } = inline;
    if (!src.includes('](') && !src.includes('][')) {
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
            if (!src.startsWith('![', start)) {
                continue;
            }
        }
        result += src.slice(offset, start) + ' '.repeat(inline.pos - start);
        offset = inline.pos;
    }
    return result + src.slice(offset);
}

class TagPairs {
    private absent = '';
    private paired?: Set<number>;
    private readonly candidates: RegExp;
    private displayClosers?: Set<number>;

    constructor(
        private readonly src: string,
        private readonly matchMath: MatchMath,
        latex: boolean,
        private readonly options?: MarkdownKatexOptions,
    ) {
        this.candidates = latex ? /\$|\\(?:\(|\[)/g : /\$/g;
    }

    rejectDisplay({ markup, end, content }: MathMatch) {
        // A closing $$ in "d$$ and $$e" must not turn " and " into a display.
        const disabled = this.options && !this.options.enableMathBlockInHtml;
        if (markup === '$$' && (disabled || (/\S$/.test(content) && /\s/.test(this.src[end])))) {
            (this.displayClosers ??= new Set()).add(end - 2);
        }
    }

    isDisplayCloser(pos: number): boolean {
        return this.displayClosers?.has(pos) ?? false;
    }

    formulaEnd(start: number, index: number): number {
        const { src, candidates, options } = this;
        // Only look for openers before the angle, but allow their closers to follow it.
        const prefix = src.slice(0, index);
        candidates.lastIndex = start;
        let candidate;
        while ((candidate = candidates.exec(prefix))) {
            const math = !this.isDisplayCloser(candidate.index) && this.matchMath(src, candidate.index);
            if (math) {
                if (math.end > index) {
                    const enabled = !options || (math.display ? options.enableMathBlockInHtml : options.enableMathInlineInHtml);
                    if (!enabled || (options ? HtmlContext.crossesBoundary(src, index, math.end) : inlineTag.test(math.content))) {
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

    private hasCloser(src: string, index: number): boolean {
        // Check each letter at most once. Most inequalities have no possible closer.
        const name = src[index + 1].toLowerCase();
        if (this.absent.includes(name)) {
            return false;
        }
        if (!src.includes('</' + name) && !src.includes('</' + name.toUpperCase())) {
            this.absent += name;
            return false;
        }
        return true;
    }

    has(index: number, end: number, context: HtmlContext | StateInline): boolean {
        const src = this.src;
        if (this.paired) {
            return this.paired.has(end);
        }
        let pos = index;
        while (!isAngle(src, pos) || !this.hasCloser(src, pos)) {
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
        const outer = context instanceof HtmlContext ? context : scanInline(context.tokens, true)?.html;
        const probe = new HtmlContext(tag => {
            if (tag.length === 2 && tag[0] === '/' && probe.openTags.at(-1) !== tag[1]) {
                const openers = candidates.get(tag[1]);
                let formula;
                while ((formula = openers?.pop())) {
                    if (!paired.has(formula.end)) {
                        paired.add(formula.end);
                        // Rejecting one angle makes its siblings real tags too.
                        for (const name of formula.tags) {
                            probe.openTags.push(name);
                        }
                        break;
                    }
                }
            }
        }, outer?.openTags.slice());
        const inline = context instanceof HtmlContext ? undefined : new context.md.inline.State(src, context.md, context.env, []);
        this.paired = paired;
        if (inline) {
            // Silent link-label parsing can itself encounter math in this run.
            inlinePairs.set(inline, this);
        }
        probe.scan(inline ? maskLinkMetadata(inline) : src, {
            angle: (start, pos) => {
                const formula: AngleFormula = { end: pos === index ? end : this.formulaEnd(start, pos), tags: [] };
                for (let i = pos; i >= 0 && i < formula.end; i = src.indexOf('<', i + 1)) {
                    if (isAngle(src, i)) {
                        const tag = src[i + 1].toLowerCase();
                        formula.tags.push(tag);
                        const positions = candidates.get(tag) ?? [];
                        positions.push(formula);
                        candidates.set(tag, positions);
                    }
                }
                return formula.end;
            }
        }, inline, index);
        return paired.has(end);
    }
}

export function containsHtml(state: StateInline, math: MathMatch, matchMath: MatchMath, latex: boolean): boolean {
    const { markup, content, end } = math;
    if (markup === '$$' && inlinePairs.get(state)?.isDisplayCloser(state.pos)) {
        return true;
    }
    if (!content.includes('<')) {
        return false;
    }
    const pos = content.search(angle);
    const start = state.pos + markup.length;
    if (pos < 0 || state.src.indexOf('<', start + pos + 3) < 0) {
        return inlineTag.test(content);
    }
    let pairs = inlinePairs.get(state);
    if (!pairs) {
        pairs = new TagPairs(state.src, matchMath, latex);
        inlinePairs.set(state, pairs);
    }
    if (inlineTag.test(content)) {
        pairs.rejectDisplay(math);
        return true;
    }
    return pairs.has(start + pos, end, state);
}

// Markdown can split one HTML element into several blocks at blank lines.
// Keep the context local to this parse and never pair delimiters across tags.
class HtmlContext {
    private readonly protectedTags: string[] = [];
    private containers?: number[];
    until?: RegExp;
    private tag = '';
    private quote = '';
    private attribute: 'name' | 'beforeValue' | 'unquoted' = 'name';

    constructor(private readonly onTag?: (tag: string) => void, readonly openTags: string[] = []) {}

    trackContainer(token: Token) {
        if (token.type === 'blockquote_open' || token.type === 'list_item_open') {
            (this.containers ??= []).push(this.protectedTags.length);
        } else if (token.type === 'blockquote_close' || token.type === 'list_item_close') {
            const depth = this.containers?.pop();
            // A container end closes local pre elements, but raw text consumes
            // the end tag literally and browsers can reopen inline code.
            if (depth !== undefined && !this.until && !this.tag) {
                for (let i = this.protectedTags.length - 1; i >= depth; i--) {
                    if (this.protectedTags[i] === 'pre') {
                        this.protectedTags.splice(i, 1);
                    } else if (this.protectedTags[i] !== 'code') {
                        break;
                    }
                }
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
        return !!(this.protectedTags.length || this.until || this.tag);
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

    private continueTag(src: string, pos: number, requireEnd = false): number {
        while (this.tag && pos < src.length) {
            const char = src[pos++];
            if (this.quote) {
                if (char === this.quote) {
                    this.quote = '';
                }
            } else if (requireEnd && char === '<') {
                break;
            } else if (char === '>') {
                if (this.tag === '/' + this.protectedTags.at(-1)) {
                    this.protectedTags.pop();
                } else if (/^(code|pre|script|style|textarea)$/.test(this.tag)) {
                    this.protectedTags.push(this.tag);
                } else if (!this.protectedTags.length) {
                    this.onTag?.(this.tag);
                    if (this.tag[0] === '/') {
                        if (this.tag.slice(1) === this.openTags.at(-1)) {
                            this.openTags.pop();
                        }
                    } else if (this.tag !== '!' && src[pos - 2] !== '/' && !voidTag.test(this.tag)) {
                        this.openTags.push(this.tag);
                    }
                }
                this.tag = '';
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
        return pos;
    }

    private assignedTagEnd(src: string, name: string, pos: number): number | undefined {
        this.tag = name.slice(1).toLowerCase();
        const end = this.continueTag(src, pos, true);
        if (!this.tag) {
            return end;
        }
        this.tag = this.quote = '';
        this.attribute = 'name';
        return undefined;
    }

    scan(src: string, math?: {
        angle: FormulaEnd;
        text?(start: number, end: number): void;
    }, inline?: StateInline, pos = 0) {
        const pattern = inline ? inlineLookahead : this.onTag ? rawLookahead : markup;
        while (pos < src.length) {
            if (this.until || this.tag) {
                pos = this.continueMarkup(src, pos);
                if (pos < 0) {
                    return;
                }
            } else {
                const top = this.protectedTags.at(-1);
                if (top === 'script' || top === 'style' || top === 'textarea') {
                    const close = /<\/(script|style|textarea)\s*>/gi;
                    close.lastIndex = pos;
                    let end;
                    do {
                        end = close.exec(src);
                        if (!end) {
                            return;
                        }
                    } while (end[1].toLowerCase() !== top);
                    this.protectedTags.pop();
                    pos = close.lastIndex;
                    continue;
                }
                pattern.lastIndex = pos;
                let match;
                let mathEnd = pos;
                // An assignment may be prose ("a<b and n=1"). Use the same
                // quote-aware scanner before committing to a text boundary.
                while ((match = pattern.exec(src))) {
                    if (inline && match[0][0] !== '<') {
                        inline.pos = match.index;
                        inline.md.inline.skipToken(inline);
                        pattern.lastIndex = inline.pos;
                        continue;
                    }
                    if (inline && match[2]) {
                        continue;
                    }
                    // An apparent raw attribute can span several formulas, e.g.
                    // "$x<y + z$ and $u$ if $y>z$". Check the first formula alone.
                    if (math && !top && (match[2] || isAngle(src, match.index))) {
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
                    case '<![CDATA[': this.until = /\]\]>/; break;
                    case '<?': this.until = /\?>/; break;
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
        if (!seenTag) {
            seenTag = type === 'html_block' || (type === 'inline' && content.includes('<'));
        } else if (type === 'math_block' || (type === 'inline' && /[$\\]/.test(content))) {
            if ((entities && content.search(htmlEntity) !== -1)
                || (type === 'inline' && hasAmbiguousComparison(content))) {
                return true;
            }
        }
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
            if (context.protected && token.type === 'math_block') {
                const source = blockSource.get(token);
                if (source !== undefined) {
                    token.content = source;
                    token.type = 'inline';
                    token.tag = token.markup = '';
                    token.children = [];
                }
            } else if (token.type === 'math_block' && context.openTags.length) {
                token.content = decodeHtmlMath(token.content, state.md);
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
                inlineContexts.set(token.children, { html: context, next: 0, advance });
                return;
            }
        }
        state.tokens = tokens;
    }

    function appendHtml(token: Token) {
        const src = token.content;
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
                const math = matchMath(run, candidate.index);
                if (!math || pairs?.isDisplayCloser(start + candidate.index)) {
                    continue;
                }
                candidates.lastIndex = math.end;
                if (!(math.display ? options?.enableMathBlockInHtml : options?.enableMathInlineInHtml)) {
                    continue;
                }
                pushHtml(start + candidate.index);
                const part = new state.Token(math.display ? 'math_inline_block' : 'math_inline', 'math', 0);
                part.level = token.level;
                part.block = true;
                part.markup = math.markup;
                part.content = decodeHtmlMath(math.content, state.md);
                tokens.push(part);
                offset = start + math.end;
            }
        }
        let pairs: TagPairs | undefined;
        context.scan(src, {
            text,
            angle(start, index) {
                pairs ??= new TagPairs(src, matchMath, !!options?.enableLatexDelimiters, options);
                const end = pairs.formulaEnd(start, index);
                return end > index && pairs.has(index, end, context) ? index : end;
            }
        });
        pushHtml(src.length);
    }
    advance();
}
