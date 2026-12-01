export interface Cue {
  id: string;
  start: number;
  end: number;
  text: string;
}

function plainText(text: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '', rlm: '' };
  return text.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|lrm|rlm);/gi, (match, name: string) => {
      if (!name.startsWith('#')) return entities[name.toLowerCase()] ?? match;
      const value = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : '';
    }).trim();
}

function parseTime(value: string, vtt: boolean): number {
  const match = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)[.,](\d{3})$/.exec(value);
  if (!match || (!vtt && match[1] === undefined) || (vtt && value.includes(','))) {
    throw new Error(`无效字幕时间：${value}`);
  }
  const time = Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000;
  if (!Number.isFinite(time) || !Number.isSafeInteger(Math.round(time * 1000))) throw new Error('字幕时间超出范围');
  return time;
}

export function parseSubtitles(input: string, format?: string): Cue[] {
  const source = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  const kind = format?.toLowerCase().replace(/^\./, '') ?? (/^WEBVTT(?:\s|$)/.test(source) ? 'vtt' : 'srt');
  if (kind !== 'srt' && kind !== 'vtt') throw new Error('仅支持 SRT 或 WebVTT 字幕');
  if (!source) throw new Error('字幕文件为空');
  const vtt = kind === 'vtt';
  if (vtt && !/^WEBVTT(?:[ \t]|\n|$)/.test(source)) throw new Error('WebVTT 缺少 WEBVTT 文件头');
  const blocks = source.split(/\n(?:[ \t]*\n)+/);
  if (vtt) blocks.shift();
  const cues: Cue[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    if (vtt && /^(?:NOTE(?:[ \t]|$)|STYLE$|REGION$)/.test(lines[0])) continue;
    const timingIndex = lines[0].includes('-->') ? 0 : 1;
    if (!vtt && timingIndex === 1 && !/^\d+$/.test(lines[0].trim())) throw new Error('SRT 段落编号无效');
    const timing = /^(\S+)\s+-->\s+(\S+)(?:[ \t]+(.*))?$/.exec(lines[timingIndex] ?? '');
    if (!timing || (!vtt && timing[3])) throw new Error(`第 ${cues.length + 1} 段缺少有效时间轴`);
    const start = parseTime(timing[1], vtt);
    const end = parseTime(timing[2], vtt);
    if (end <= start) throw new Error(`第 ${cues.length + 1} 段结束时间必须晚于开始时间`);
    const text = plainText(lines.slice(timingIndex + 1).join('\n'));
    if (!text) throw new Error(`第 ${cues.length + 1} 段字幕没有文本`);
    cues.push({ id: `cue-${cues.length + 1}`, start, end, text });
  }
  if (!cues.length) throw new Error('未找到字幕段落');
  return cues;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0 || !Number.isSafeInteger(Math.round(seconds * 1000))) throw new Error('无效字幕时间');
  const milliseconds = Math.round(seconds * 1000);
  return `${String(Math.floor(milliseconds / 3600000)).padStart(2, '0')}:${String(Math.floor(milliseconds / 60000) % 60).padStart(2, '0')}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, '0')},${String(milliseconds % 1000).padStart(3, '0')}`;
}

export function serializeSubtitles(cues: Cue[], translations: ReadonlyMap<string, string> = new Map()): string {
  if (!cues.length) throw new Error('没有可导出的字幕');
  return cues.map((cue, index) => {
    if (cue.end <= cue.start) throw new Error('字幕结束时间必须晚于开始时间');
    const source = plainText(cue.text);
    const translated = plainText(translations.get(cue.id) ?? '');
    if (!source) throw new Error('字幕文本为空');
    return `${index + 1}\n${formatTime(cue.start)} --> ${formatTime(cue.end)}\n${source}${translated && translated !== source ? `\n${translated}` : ''}`;
  }).join('\n\n') + '\n';
}
