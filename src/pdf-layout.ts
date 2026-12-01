export interface PdfTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL?: boolean;
}

export interface PdfBlock {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

// shortcut: horizontal one/two-column text only; add region detection for tables, rotated text and complex layouts.
export function extractPdfBlocks(items: PdfTextItem[], pageWidth: number): PdfBlock[] {
  const parts = items.filter(item => item.str.trim() && item.transform.length >= 6 && [...item.transform, item.width, item.height].every(Number.isFinite))
    .map(item => ({ text: item.str, x: item.transform[4], y: item.transform[5], width: Math.abs(item.width), height: Math.max(Math.abs(item.height), 1) }))
    .sort((a, b) => b.y - a.y || a.x - b.x);
  if (!parts.length) return [];
  const lines: PdfBlock[] = [];
  for (const part of parts) {
    let line: PdfBlock | undefined;
    for (let index = lines.length - 1; index >= 0; index--) {
      const candidate = lines[index];
      if (candidate.y - part.y > Math.max(candidate.height, part.height)) break;
      if (Math.abs(candidate.y - part.y) <= Math.min(candidate.height, part.height) * 0.35 && part.x >= candidate.x && part.x - (candidate.x + candidate.width) <= Math.max(part.height * 2, 12)) { line = candidate; break; }
    }
    if (!line) { lines.push({ ...part }); continue; }
    const gap = part.x - (line.x + line.width);
    const space = !/\s$/.test(line.text) && !/^\s/.test(part.text) && gap > part.height * 0.08;
    line.text += `${space ? ' ' : ''}${part.text}`;
    line.width = Math.max(line.width, part.x + part.width - line.x);
    line.height = Math.max(line.height, part.height);
  }
  const midpoint = pageWidth / 2;
  const left = lines.filter(line => line.x < midpoint - pageWidth * 0.025 && line.x + line.width <= midpoint + pageWidth * 0.025);
  const right = lines.filter(line => line.x >= midpoint - pageWidth * 0.025);
  const twoColumns = Number.isFinite(pageWidth) && pageWidth > 0 && left.length >= 2 && right.length >= 2 &&
    left.some(a => right.some(b => Math.abs(a.y - b.y) < Math.max(a.height, b.height) * 3));
  const ordered: PdfBlock[] = [];
  if (twoColumns) {
    const spans = lines.filter(line => !left.includes(line) && !right.includes(line)).sort((a, b) => b.y - a.y);
    let ceiling = Infinity;
    for (const span of [...spans, { y: -Infinity } as PdfBlock]) {
      ordered.push(...left.filter(line => line.y <= ceiling && line.y > span.y).sort((a, b) => b.y - a.y),
        ...right.filter(line => line.y <= ceiling && line.y > span.y).sort((a, b) => b.y - a.y));
      if (span.y !== -Infinity) ordered.push(span);
      ceiling = span.y;
    }
  } else ordered.push(...lines.sort((a, b) => b.y - a.y || a.x - b.x));
  const blocks: PdfBlock[] = [];
  for (const line of ordered) {
    line.text = line.text.trim();
    const previous = blocks.at(-1);
    const verticalGap = previous ? previous.y - line.y : Infinity;
    if (previous && Math.abs(previous.x - line.x) < line.height * 1.5 && verticalGap > 0 && verticalGap < Math.max(previous.height, line.height) * 1.75 && previous.text.length + line.text.length < 6000) {
      previous.text += `\n${line.text}`;
      previous.y = line.y;
      previous.width = Math.max(previous.width, line.width);
      previous.height = line.height;
    } else {
      for (let offset = 0; offset < line.text.length; offset += 6000) blocks.push({ ...line, text: line.text.slice(offset, offset + 6000) });
    }
  }
  return blocks;
}
