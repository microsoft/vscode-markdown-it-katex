/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import MarkdownIt from 'markdown-it';
import mk, { type MarkdownKatexOptions } from '@vscode/markdown-it-katex';
import cjs = require('@vscode/markdown-it-katex');

const md = new MarkdownIt();
const options: MarkdownKatexOptions = { enableFencedBlocks: true, enableLatexDelimiters: true };
md.use(mk, options);
md.use(cjs, options);
md.use(cjs.default, options);
