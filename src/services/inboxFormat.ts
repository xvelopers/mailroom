// The only markup produced is from these formatting controls. Never interpret pasted HTML.
export function formattedMail(text: string) {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const inline = (line: string) => line
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/_([^_\n]+)_/g, '<em>$1</em>')
    .replace(/~~([^~\n]+)~~/g, '<s>$1</s>');
  return '<div style="white-space:pre-wrap;overflow-wrap:anywhere">' +
    escaped.replace(/\r\n?/g, '\n').split('\n').map(line => inline(line.replace(/^- /, '• '))).join('<br>') + '</div>';
}
