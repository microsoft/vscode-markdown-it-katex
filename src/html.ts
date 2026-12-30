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

const containerSource = new WeakMap<Token, string>();
const literalTokens = new WeakSet<Token[]>();

export function rememberContainerSource(state: StateBlock, token: Token) {
    // Only during block parsing are the quote/list prefixes stripped by getLines.
    if (state.md.options.html && state.level > 0 && token.map) {
        containerSource.set(token, state.getLines(token.map[0], token.map[1], state.blkIndent, false).trim());
    }
}

export function isLiteral(tokens: Token[]): boolean {
    return literalTokens.has(tokens);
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
                    case '!--': this.until = '-->'; break;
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
    if (!enabled && !/<(?:code|pre|script|style|textarea)\b/i.test(state.src)) {
        return;
    }
    const context = new HtmlContext();
    const candidates = options?.enableLatexDelimiters ? /\$|\\(?:\(|\[)/g : /\$/g;
    const tokens: Token[] = [];
    let lines: string[] | undefined;
    for (const token of state.tokens) {
        if (context.protected && token.type === 'math_block' && token.map) {
            // A display's closing line may also close the protected element.
            // Recover the inline HTML tokens so subsequent math is not suppressed.
            token.content = containerSource.get(token)
                ?? (lines ??= state.src.split('\n')).slice(...token.map).join('\n').trim();
            token.type = 'inline';
            token.tag = token.markup = '';
            token.children = [];
            state.md.inline.parse(token.content, state.md, state.env, token.children);
        }
        if (token.type === 'inline' && token.children) {
            const children: Token[] = [];
            for (const child of token.children) {
                if (child.type === 'html_inline') {
                    context.scan(child.content);
                } else if (context.protected && (child.type === 'math_inline' || child.type === 'math_inline_block')) {
                    // Keep Markdown entity and escape processing inside literal HTML.
                    const close = child.markup === '\\(' ? '\\)' : child.markup === '\\[' ? '\\]' : child.markup;
                    const literal: Token[] = [];
                    literalTokens.add(literal);
                    state.md.inline.parse(child.markup + child.content + close, state.md, state.env, literal);
                    for (const part of literal) {
                        part.level += child.level;
                        children.push(part);
                    }
                    continue;
                }
                children.push(child);
            }
            token.children = children;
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
