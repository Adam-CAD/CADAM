import { cjk } from '@streamdown/cjk';
import { code } from '@streamdown/code';
import { math, type MathPlugin } from '@streamdown/math';
import { createMermaidPlugin } from '@streamdown/mermaid';
import rehypeKatex from 'rehype-katex';

// Streamdown applies the math renderer after its Markdown sanitization step.
// Set an own trust policy on the options actually passed to KaTeX.
const reasoningMath: MathPlugin = {
  ...math,
  rehypePlugin: [
    rehypeKatex,
    { trust: false, errorColor: 'var(--color-muted-foreground)' },
  ],
};

export const reasoningPlugins = {
  cjk,
  code,
  math: reasoningMath,
  mermaid: createMermaidPlugin({ config: { securityLevel: 'strict' } }),
};
