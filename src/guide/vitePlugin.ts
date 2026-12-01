/**
 * Renders docs/guide.md into guide.html at dev and build time, so the hosted site's /guide.html and
 * the guide on GitHub are the same text. Headings get GitHub-style ids so the guide's own links work,
 * and links to other repo files point at GitHub.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Marked } from 'marked';
import type { Plugin } from 'vite';

const REPO = 'https://github.com/sosayessicaSE/manual-design/blob/main/';
const slug = (s: string) => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-');

export function renderGuide(md: string): string {
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth, text }) {
        const inner = this.parser.parseInline(tokens);
        return `<h${depth} id="${slug(text)}">${inner}</h${depth}>\n`;
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        let h = href;
        if (!/^(https?:|mailto:|#)/.test(h)) h = REPO + (h.startsWith('../') ? h.slice(3) : 'docs/' + h);
        const ext = /^https?:/.test(h) && !h.startsWith('https://manual-design');
        return `<a href="${h}"${title ? ` title="${title}"` : ''}${ext ? ' target="_blank" rel="noopener"' : ''}>${inner}</a>`;
      },
    },
  });
  return marked.parse(md, { async: false }) as string;
}

export function guidePage(): Plugin {
  const file = resolve(__dirname, '../../docs/guide.md');
  return {
    name: 'manual-design-guide',
    configureServer(server) { server.watcher.add(file); server.watcher.on('change', f => { if (f === file) server.ws.send({ type: 'full-reload' }); }); },
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        if (!ctx.filename.endsWith('guide.html')) return html;
        return html.replace('<!--guide-->', renderGuide(readFileSync(file, 'utf8')));
      },
    },
  };
}
