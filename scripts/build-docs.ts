import { readFileSync, readdirSync } from 'node:fs';
import { posix } from 'node:path';
import MarkdownIt from 'markdown-it';
import type { Plugin } from 'vite';
import { docs, type DocsEntry, type SearchSection } from '../src/dashboard/docs-catalog';

const repository = 'https://github.com/xvelopers/mailroom/blob/main/';
const md = new MarkdownIt({ html: false });
const escape = md.utils.escapeHtml;
md.renderer.rules.image = (tokens, i) => escape(tokens[i].content);
md.renderer.rules.fence = (tokens, i) => {
  const block = tokens[i];
  const id = 'snippet-' + i;
  return '<div class="docs-code"><div><span>' + escape(block.info.trim() || 'Example') + '</span>' +
    '<button type="button" data-copy="' + id + '">Copy</button></div>' +
    '<pre tabindex="0"><code id="' + id + '">' + escape(block.content) + '</code></pre></div>';
};
md.renderer.rules.table_open = () => '<div class="docs-table" tabindex="0"><table>';
md.renderer.rules.table_close = () => '</table></div>';

export function dashboardDocs(): Plugin {
  return {
    name: 'dashboard-docs',
    buildStart() {
      const index: SearchSection[] = [];
      const anchors = new Set<string>();
      const references = new Map<string, string>();
      for (const file of readdirSync('docs')) {
        if (file.endsWith('.md') && !docs.some(doc => doc.file === 'docs/' + file)) {
          this.error('Add docs/' + file + ' to docs-catalog.ts');
        }
      }
      for (const page of docs) {
        this.addWatchFile(page.file);
        const tokens = md.parse(readFileSync(page.file, 'utf8'), {});
        const entry: DocsEntry = { title: page.label, headings: [], html: '' };
        let section: SearchSection = { page: page.id, id: '', title: page.label, text: '' };
        index.push(section);
        for (const [i, token] of tokens.entries()) {
          if (token.type === 'heading_open') {
            const text = tokens[i + 1].content.replace(/[\x60*]/g, '');
            const level = Number(token.tag.slice(1));
            const slug = text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
            let id = slug;
            for (let j = 1; anchors.has(page.id + '#' + id); j++) id = slug + '-' + j;
            anchors.add(page.id + '#' + id);
            if (level === 1) {
              entry.title = text;
              // The page header is rendered by the dashboard.
              for (const t of tokens.slice(i, i + 3)) t.hidden = true;
              tokens[i + 1].children = [];
            } else {
              token.attrSet('id', id);
              entry.headings.push({ id, text, level });
              section = { page: page.id, id, title: text, text: '' };
              index.push(section);
            }
          }
          if (token.type !== 'inline') continue;
          for (const child of token.children ?? []) {
            if (child.type === 'text' || child.type === 'code_inline') section.text += child.content + ' ';
            if (child.type !== 'link_open') continue;
            const href = String(child.attrGet('href'));
            if (/^https?:\/\//.test(href)) {
              child.attrSet('target', '_blank');
              child.attrSet('rel', 'noopener noreferrer');
            } else if (href !== '/llms.txt') {
              const [path, hash] = href.split('#');
              const file = path ? posix.join(posix.dirname(page.file), path) : page.file;
              const target = docs.find(d => d.file === file);
              if (!target && file.endsWith('.md')) this.error('Unknown documentation link ' + href);
              if (target && hash) references.set(target.id + '#' + hash, page.file);
              child.attrSet('href', (target ? (path ? target.id : '') : repository + file) + (hash ? '#' + hash : ''));
            }
          }
        }
        entry.html = md.renderer.render(tokens, md.options, {});
        this.emitFile({ type: 'asset', fileName: 'assets/guides/' + page.id + '.json', source: JSON.stringify(entry) });
      }
      for (const [link, file] of references) if (!anchors.has(link)) this.error('Broken section link in ' + file + ': ' + link);
      this.emitFile({ type: 'asset', fileName: 'assets/guides/search.json', source: JSON.stringify(index) });
    },
  };
}
