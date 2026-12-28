import { useState } from 'react';
import { ArrowDown, ArrowUp, Code, GripVertical, Heading, Image, Link, Minus, Plus, Text, Trash2 } from 'lucide-react';
import { Button } from './ui/button';
import { InfoTip } from './ui/info-tip';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';

const tools = { Heading, Paragraph: Text, Button: Link, Image, Divider: Minus, HTML: Code };
type Kind = keyof typeof tools;
const blockHelp: Record<Kind, string> = {
  Heading: 'Use a short heading to introduce a section of the email.',
  Paragraph: 'Write body text here. Add a variable such as {{ user.first_name }} to personalize it.',
  Button: 'Enter the text readers will click and an HTTPS destination or a URL variable such as {{ preferences_url }}.',
  Image: 'Use a public HTTPS image URL. Describe the image in the alternative text for readers who have images turned off.',
  Divider: 'Separate two parts of the message with a horizontal line.',
  HTML: 'This section uses custom markup. Edit it directly here or switch to HTML to edit the whole message.',
};
type Block = { id: string; kind: Kind; text: string; url: string };
const create = (kind: Kind, text = '', url = ''): Block => ({ id: crypto.randomUUID(), kind, text, url });
const escape = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const valid = (value: string) => /^https:\/\/[^\s]+$/i.test(value) || /^\{\{\s*[\w.]+\s*\}\}$/.test(value);

function markup(block: Block) {
  const { kind, text, url } = block;
  const content = escape(text).replaceAll('\n', '<br>');
  const href = escape(valid(url) ? url : '');
  const marker = 'data-mailroom="' + kind + '"';
  switch (kind) {
    case 'Heading':
      return '<h2 ' + marker + ' style="font:600 24px/1.3 Arial,sans-serif;margin:20px 0 12px">' + content + '</h2>';
    case 'Paragraph':
      return '<p ' + marker + ' style="font:16px/1.6 Arial,sans-serif;margin:0 0 16px">' + content + '</p>';
    case 'Button':
      return (
        '<a ' +
        marker +
        ' href="' +
        href +
        '" style="display:inline-block;background:#161616;color:#fff;padding:12px 20px;text-decoration:none;font:600 15px Arial,sans-serif;margin:0 0 16px">' +
        content +
        '</a>'
      );
    case 'Image':
      return (
        '<img ' +
        marker +
        ' src="' +
        href +
        '" alt="' +
        escape(text) +
        '" width="560" style="display:block;width:100%;max-width:560px;height:auto;margin:0 0 16px">'
      );
    case 'Divider':
      return '<hr ' + marker + ' style="border:0;border-top:1px solid #ddd;margin:20px 0">';
    case 'HTML':
      return text;
  }
}

// Only revive markup generated here. Preserve arbitrary or hand-edited HTML byte for byte.
function parse(html: string): Block[] {
  const blocks: Block[] = [];
  let raw = '';
  for (const line of html.split('\n')) {
    if (line.match(/^<(h2|a|img|p|hr) data-mailroom="/)) {
      const t = document.createElement('template');
      t.innerHTML = line;
      const el = t.content.firstElementChild;
      const kind = el?.getAttribute('data-mailroom') as Kind;
      if (el && Object.hasOwn(tools, kind) && kind !== 'HTML') {
        el.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
        const block = create(
          kind,
          el.getAttribute('alt') ?? el.textContent ?? '',
          el.getAttribute('href') || el.getAttribute('src') || '',
        );
        if (markup(block) === line) {
          if (raw) blocks.push(create('HTML', raw.slice(0, -1)));
          raw = '';
          blocks.push(block);
          continue;
        }
      }
    }
    raw += line + '\n';
  }
  if (raw && (raw.length > 1 || blocks.length)) blocks.push(create('HTML', raw.slice(0, -1)));
  return blocks;
}

export function EmailBuilder({ source }: { source: HTMLTextAreaElement }) {
  const [blocks, set] = useState(() => parse(source.value));
  const [visual, show] = useState(() => !blocks.some((b) => b.kind === 'HTML'));
  const [drag, dragging] = useState(-1);
  const [removed, remember] = useState<{ block: Block; index: number }>();
  const write = (next: Block[]) => {
    set(next);
    source.value = next.map(markup).join('\n');
    source.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const reorder = (from: number, to: number) => {
    if (from < 0 || to < 0 || from >= blocks.length || to >= blocks.length) return;
    const next = [...blocks];
    next.splice(to, 0, ...next.splice(from, 1));
    write(next);
  };
  function mode(value: boolean) {
    if (value) set(parse(source.value));
    remember(undefined);
    show(value);
  }
  return (
    <section aria-label="Email builder" className="space-y-3">
      <div className="flex items-center gap-1">
        {['Visual', 'HTML'].map((name, i) => (
          <Button
            key={name}
            type="button"
            size="sm"
            aria-pressed={visual === !i}
            variant={visual === !i ? 'secondary' : 'ghost'}
            onClick={() => mode(!i)}
          >
            {name}
          </Button>
        ))}
        <InfoTip label="Email editor" text="Add and reorder blocks in Visual, or edit the source in HTML. Custom markup stays together in an HTML block." />
        {visual && <span className="ml-auto text-xs text-muted-foreground">{blocks.length} {blocks.length === 1 ? 'block' : 'blocks'}</span>}
      </div>
      {visual && (
        <div data-visual-editor className="divide-y border-y">
          {blocks.map((b, index) => {
            const Icon = tools[b.kind];
            const update = (patch: Partial<Block>) =>
              write(blocks.map((current) => (current === b ? { ...b, ...patch } : current)));
            const name = b.kind === 'Image' ? 'Alternative text' : b.kind === 'Button' ? 'Button text' : b.kind;
            return (
              <div
                key={b.id}
                className="space-y-2 py-3"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  reorder(drag, index);
                  dragging(-1);
                }}
              >
                <div className="flex items-center gap-2 text-xs font-medium">
                  <span
                    draggable
                    onDragStart={() => dragging(index)}
                    onDragEnd={() => dragging(-1)}
                    className="cursor-grab p-1 text-muted-foreground"
                  >
                    <GripVertical className="size-4" />
                  </span>
                  <Icon className="size-4" />
                  {b.kind}
                  <InfoTip label={b.kind} text={blockHelp[b.kind]} />
                  <div className="ml-auto flex gap-1">
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Move block up"
                      disabled={!index}
                      onClick={() => reorder(index, index - 1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Move block down"
                      disabled={index === blocks.length - 1}
                      onClick={() => reorder(index, index + 1)}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Remove block"
                      onClick={() => {
                        remember({ block: b, index });
                        write(blocks.filter((item) => item !== b));
                      }}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
                {b.kind === 'Paragraph' || b.kind === 'HTML' ? (
                  <Textarea
                    aria-label={name}
                    rows={b.kind === 'HTML' ? 7 : 3}
                    placeholder={name}
                    value={b.text}
                    onChange={(e) => update({ text: e.target.value })}
                  />
                ) : (
                  b.kind !== 'Divider' && (
                    <Input
                      aria-label={name}
                      placeholder={name}
                      value={b.text}
                      required={b.kind !== 'Image'}
                      onChange={(e) => update({ text: e.target.value })}
                    />
                  )
                )}
                {(b.kind === 'Button' || b.kind === 'Image') && (
                  <Input
                    aria-label={b.kind + ' URL'}
                    placeholder="https://…"
                    required
                    value={b.url}
                    ref={(input) => {
                      input?.setCustomValidity(valid(b.url) ? '' : 'Use an HTTPS URL or a template variable.');
                    }}
                    onChange={(e) => update({ url: e.target.value })}
                  />
                )}
              </div>
            );
          })}
          <div className="flex flex-wrap gap-1 py-3">
            {(Object.keys(tools) as Kind[]).map((kind) => (
              <Button
                type="button"
                key={kind}
                variant="outline"
                size="sm"
                onClick={() => write([...blocks, create(kind)])}
              >
                <Plus />
                {kind}
              </Button>
            ))}
            {removed && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  const next = [...blocks];
                  next.splice(removed.index, 0, removed.block);
                  write(next);
                  remember(undefined);
                }}
              >
                Undo removal
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
