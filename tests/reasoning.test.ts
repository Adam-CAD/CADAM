import { strict as assert } from 'node:assert';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Streamdown } from 'streamdown';
import mermaid from 'mermaid';
import { reasoningPlugins } from '../src/components/chat/reasoningPlugins';

function renderMath(formula: string) {
  return renderToStaticMarkup(
    createElement(Streamdown, {
      mode: 'static',
      plugins: reasoningPlugins,
      children: '$$\n' + formula + '\n$$',
    }),
  );
}

test('reasoning renders math with an explicit, disabled KaTeX trust policy', () => {
  const plugin = reasoningPlugins.math.rehypePlugin;
  assert.ok(Array.isArray(plugin));
  assert.ok(Object.hasOwn(plugin[1], 'trust'));
  assert.equal(plugin[1].trust, false);
  assert.match(renderMath('a^2 + b^2'), /class="katex"/);
  // Even an ordinary HTTPS link cannot opt itself into trusted KaTeX markup.
  assert.doesNotMatch(
    renderMath('\\href{https://example.invalid/fixture}{fixture}'),
    /<a\b/,
  );
});

test('reasoning configures Mermaid for strict rendering and parses a normal diagram', async () => {
  reasoningPlugins.mermaid.getMermaid({});
  assert.equal(mermaid.mermaidAPI.getConfig().securityLevel, 'strict');
  const diagram = await mermaid.parse('flowchart TD\n  A --> B');
  assert.ok(diagram && diagram.diagramType === 'flowchart-v2');
});
