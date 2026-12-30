import type StateCore from 'markdown-it/lib/rules_core/state_core';
import type StateBlock from 'markdown-it/lib/rules_block/state_block';
import type Token from 'markdown-it/lib/token';
import type { MarkdownKatexOptions } from '../types';

type MatchMath = (src: string, pos: number) => {
    markup: string;
    content: string;
    display: boolean;
    end: number;
} | undefined;

const hasHtml = new WeakMap<StateBlock, boolean>();
const blockSource = new WeakMap<Token, string>();
const protectedTag = /<(?:code|pre|script|style|textarea)\b/i;
const inlineContexts = new WeakMap<Token[], { html: HtmlContext; next: number }>();

export function rememberBlockSource(state: StateBlock, token: Token) {
    if (!state.md.options.html || !token.map) {
        return;
    }
    let possible = hasHtml.get(state);
    if (possible === undefined) {
        possible = state.src.includes('<');
        hasHtml.set(state, possible);
    }
    if (possible) {
        // Only the block parser can strip quote/list prefixes while retaining
        // the original line breaks, including blank lines between displays.
        const [start, end] = token.map;
        blockSource.set(token, state.getLines(start, state.skipEmptyLines(end), state.blkIndent, true));
    }
}

export function isLiteral(tokens: Token[]): boolean {
    const context = inlineContexts.get(tokens);
    if (!context) {
        return false;
    }
    // Only tags recognized by Markdown-it count, not text in backticks or escapes.
    while (context.next < tokens.length) {
        const token = tokens[context.next++];
        if (token.type === 'html_inline') {
            context.html.scan(token.content);
        }
    }
    return context.html.protected;
}

// Require tag/attribute syntax, not just angle brackets around a comparison
// such as P(X<a | Y>b). A single bracketed variable is also common in TeX.
export function containsHtml(content: string): boolean {
    return content.includes('<') && !/^<[a-z]>$/i.test(content)
        && /<(?:[!?]|\/[a-z][\w-]*\s*>|[a-z][\w-]*(?:\s+[a-z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>)/i.test(content);
}

// Markdown can split one HTML element into several blocks at blank lines.
// Keep the context local to this parse and never pair delimiters across tags.
class HtmlContext {
    private readonly protectedTags: string[] = [];
    private until = '';
    private tag = '';
    private quote = '';

    get protected(): boolean {
        return !!(this.protectedTags.length || this.until || this.tag);
    }

    copy(): HtmlContext {
        return Object.assign(new HtmlContext(), this, { protectedTags: this.protectedTags.slice() });
    }

    scan(src: string, text?: (start: number, end: number) => void) {
        const markup = /<(!--|!\[CDATA\[|[!?]|\/?[a-z][\w-]*(?=[\s/>]|$))/gi;
        let pos = 0;
        while (pos < src.length) {
            if (this.until) {
                const end = src.indexOf(this.until, pos);
                if (end < 0) {
                    return;
                }
                pos = end + this.until.length;
                this.until = '';
            } else if (this.tag) {
                for (; pos < src.length; pos++) {
                    const char = src[pos];
                    if (this.quote) {
                        if (char === this.quote) {
                            this.quote = '';
                        }
                    } else if (char === '"' || char === "'") {
                        this.quote = char;
                    } else if (char === '>') {
                        if (this.tag === '/' + this.protectedTags.at(-1)) {
                            this.protectedTags.pop();
                        } else if (/^(code|pre|script|style|textarea)$/.test(this.tag)) {
                            this.protectedTags.push(this.tag);
                        }
                        this.tag = '';
                        pos++;
                        break;
                    }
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
                markup.lastIndex = pos;
                const match = markup.exec(src);
                if (!top && text && pos < (match?.index ?? src.length)) {
                    text(pos, match?.index ?? src.length);
                }
                if (!match) {
                    return;
                }
                pos = markup.lastIndex;
                switch (match[1]) {
                    case '!--':
                        // The closing "-->" can overlap the opener in <!--> and <!--->.
                        pos -= 2;
                        this.until = '-->';
                        break;
                    case '![CDATA[': this.until = ']]>'; break;
                    case '?': this.until = '?>'; break;
                    default: this.tag = match[1].toLowerCase();
                }
            }
        }
    }
}

export function handleMathInHtml(state: StateCore, options: MarkdownKatexOptions | undefined, matchMath: MatchMath) {
    if (!state.md.options.html || !state.src.includes('<')) {
        return;
    }
    const enabled = options?.enableMathInlineInHtml || options?.enableMathBlockInHtml;
    if (!enabled && !protectedTag.test(state.src)) {
        return;
    }
    const context = new HtmlContext();
    const candidates = options?.enableLatexDelimiters ? /\$|\\(?:\(|\[)/g : /\$/g;
    const tokens: Token[] = [];
    for (const token of state.tokens) {
        const source = context.protected && token.type === 'math_block' ? blockSource.get(token) : undefined;
        if (source !== undefined) {
            token.content = source;
            token.type = 'inline';
            token.tag = token.markup = '';
        }
        if (token.type === 'inline') {
            // Reparse the complete inline source so emphasis can span a literal
            // formula and closing HTML tags can re-enable math in the same run.
            if (source !== undefined || ((context.protected || protectedTag.test(token.content))
                && token.children?.some(child => child.type.startsWith('math_inline')))) {
                token.children = [];
                inlineContexts.set(token.children, { html: context.copy(), next: 0 });
                state.md.inline.parse(token.content, state.md, state.env, token.children);
            }
            for (const child of token.children ?? []) {
                if (child.type === 'html_inline') {
                    context.scan(child.content);
                }
            }
        }
        if (token.type !== 'html_block') {
            tokens.push(token);
            continue;
        }

        const src = token.content;
        let offset = 0;
        const pushHtml = (end: number) => {
            if (offset < end) {
                const part = new state.Token('html_block', '', 0);
                part.level = token.level;
                part.block = true;
                part.content = src.slice(offset, end);
                tokens.push(part);
            }
        };
        context.scan(src, enabled ? (start, end) => {
            const run = src.slice(start, end);
            candidates.lastIndex = 0;
            let candidate;
            while ((candidate = candidates.exec(run))) {
                const math = matchMath(run, candidate.index);
                if (!math) {
                    continue;
                }
                candidates.lastIndex = math.end;
                if (!(math.display ? options.enableMathBlockInHtml : options.enableMathInlineInHtml)) {
                    continue;
                }
                pushHtml(start + candidate.index);
                const part = new state.Token(math.display ? 'math_inline_block' : 'math_inline', 'math', 0);
                part.level = token.level;
                part.block = true;
                part.markup = math.markup;
                part.content = math.content;
                tokens.push(part);
                offset = start + math.end;
            }
        } : undefined);
        if (offset) {
            pushHtml(src.length);
        } else {
            tokens.push(token);
        }
    }
    state.tokens = tokens;
}
