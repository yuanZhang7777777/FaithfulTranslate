import { splitText } from './text';
import { parseSubtitles, serializeSubtitles, type Cue } from './subtitles';
import type { TranslateRequest, TranslationReply } from './types';

declare global { interface Window { __faithfulTranslate?: boolean } }
if (!window.__faithfulTranslate) {
  window.__faithfulTranslate = true;
  initialize();
}

function initialize() {
  const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,td,th,figcaption,dt,dd,div';
  const EXCLUDED = 'script,style,noscript,textarea,input,select,button,nav,footer,header,form,pre,svg,canvas,[hidden],[contenteditable]:not([contenteditable="false"]),[aria-hidden="true"],.notranslate,[translate="no"],[data-ft-owned]';
  interface Block { source: string; output?: HTMLElement; state: 'waiting' | 'working' | 'done' | 'failed' }
  const blocks = new Map<HTMLElement, Block>();
  const visible = new Set<HTMLElement>();
  let active = false, epoch = 0, working = false, videoEpoch = 0, videoTimer: ReturnType<typeof setInterval> | undefined;
  let video: HTMLVideoElement | undefined, cues: Cue[] = [], nativeTrack: TextTrack | undefined, previousTrackMode: TextTrackMode | undefined;
  let videoSignature = '', videoWorking = false;
  const translations = new Map<string, string>();
  let host: HTMLDivElement | undefined, pageStatus: HTMLSpanElement, subtitleStatus: HTMLSpanElement;
  let overlayHost: HTMLDivElement | undefined, originalLine: HTMLDivElement, translatedLine: HTMLDivElement;

  function toolbar() {
    if (host?.isConnected) return;
    host = document.createElement('div'); host.dataset.ftOwned = 'toolbar';
    host.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:2147483647';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = ':host{all:initial}aside{font:13px/1.5 system-ui,sans-serif;background:#fffefa;color:#24382f;border:1px solid #cad7cb;border-radius:12px;box-shadow:0 4px 20px #0002;padding:12px;width:270px}strong{font-size:12px}span{display:block;margin:6px 0;overflow-wrap:anywhere}button{font:12px system-ui;border:1px solid #cad7cb;background:#edf2eb;border-radius:5px;padding:5px 9px;margin-right:5px;cursor:pointer}button:focus-visible{outline:2px solid #245c47}';
    const box = document.createElement('aside'); box.setAttribute('aria-label', 'FaithfulTranslate 阅读控制');
    const name = document.createElement('strong'); name.textContent = 'FT · FaithfulTranslate';
    pageStatus = document.createElement('span'); pageStatus.setAttribute('role', 'status');
    subtitleStatus = document.createElement('span'); subtitleStatus.setAttribute('role', 'status');
    const pause = document.createElement('button'); pause.textContent = '暂停 / 继续'; pause.onclick = () => { active ? pausePage() : startPage(); };
    const restore = document.createElement('button'); restore.textContent = '恢复原文'; restore.onclick = restorePage;
    const close = document.createElement('button'); close.textContent = '关闭'; close.onclick = () => { restorePage(); stopVideo(); host?.remove(); };
    box.append(name, pageStatus, subtitleStatus, pause, restore, close); shadow.append(style, box); document.documentElement.append(host);
  }
  function report(message: string) { toolbar(); pageStatus.textContent = message; }
  function readText(element: HTMLElement): string {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, { acceptNode: node => {
      const parent = node.parentElement;
      if (!parent || parent.closest(EXCLUDED) || getComputedStyle(parent).visibility !== 'visible') return NodeFilter.FILTER_REJECT;
      for (let ancestor: HTMLElement | null = parent; ancestor; ancestor = ancestor.parentElement) {
        if (getComputedStyle(ancestor).display === 'none') return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    } });
    const parts: string[] = []; let node: Node | null;
    while ((node = walker.nextNode())) parts.push(node.textContent ?? '');
    return parts.join('').replace(/\s+/g, ' ').trim();
  }
  function eligible(element: HTMLElement) {
    if (element.closest(EXCLUDED) || !element.getClientRects().length) return false;
    // Use leaf semantic blocks so parent/child paragraphs are not charged twice.
    // shortcut: mixed parent text around child blocks is skipped; extend extraction when real-page samples require it.
    if ([...element.querySelectorAll(BLOCKS)].some(child => !child.closest(EXCLUDED))) return false;
    return readText(element).length >= 3;
  }
  const intersection = new IntersectionObserver(entries => {
    for (const entry of entries) entry.isIntersecting ? visible.add(entry.target as HTMLElement) : visible.delete(entry.target as HTMLElement);
    void pump();
  }, { rootMargin: '600px 0px' });
  function scan(root: ParentNode) {
    const candidates = [...root.querySelectorAll<HTMLElement>(BLOCKS)];
    if (root instanceof HTMLElement && root.matches(BLOCKS)) candidates.unshift(root);
    for (const element of candidates) {
      if (!eligible(element)) continue;
      const source = readText(element); const old = blocks.get(element);
      if (!old) {
        blocks.set(element, { source, state: 'waiting' }); intersection.observe(element);
        const rect = element.getBoundingClientRect(); if (rect.bottom >= -200 && rect.top < innerHeight + 600) visible.add(element);
      } else if (old.source !== source || (old.output && !old.output.isConnected)) {
        old.output?.remove(); blocks.set(element, { source, state: 'waiting' });
      }
    }
    for (const [element, block] of blocks) if (!element.isConnected || !eligible(element)) { block.output?.remove(); blocks.delete(element); visible.delete(element); intersection.unobserve(element); }
    void pump();
  }
  let mutationTimer: ReturnType<typeof setTimeout> | undefined;
  const mutation = new MutationObserver(records => {
    if (!active || records.every(record =>
      (record.target instanceof Element && record.target.closest('[data-ft-owned]')) ||
      (record.type === 'childList' && !record.removedNodes.length && [...record.addedNodes].every(node => node instanceof Element && node.hasAttribute('data-ft-owned')))
    )) return;
    clearTimeout(mutationTimer);
    mutationTimer = setTimeout(() => scan(document), 350);
  });
  async function request(request: TranslateRequest) {
    const response = await chrome.runtime.sendMessage({ type: 'translate', request }) as TranslationReply;
    if (!response?.ok) throw new Error(response?.error ?? '翻译中断，请暂停后继续重试。');
    return response.result;
  }
  async function pump() {
    if (!active || working) return;
    working = true;
    const currentEpoch = epoch;
    try {
      while (active && currentEpoch === epoch) {
        const entry = [...visible].filter(element => blocks.get(element)?.state === 'waiting').sort((a, b) => Math.abs(a.getBoundingClientRect().top) - Math.abs(b.getBoundingClientRect().top))[0];
        if (!entry) break;
        const block = blocks.get(entry)!; block.state = 'working';
        const source = block.source;
        try {
          const chunks = splitText(source); const translated: string[] = [];
          const neighbor = (direction: 'previousElementSibling' | 'nextElementSibling') => {
            let sibling = entry[direction];
            while (sibling?.hasAttribute('data-ft-owned')) sibling = sibling[direction];
            const text = sibling instanceof HTMLElement ? readText(sibling) : '';
            return direction === 'previousElementSibling' ? text.slice(-1900) : text.slice(0, 1900);
          };
          const context = [neighbor('previousElementSibling'), neighbor('nextElementSibling')].join('\n');
          for (let i = 0; i < chunks.length; i++) {
            if (!active || epoch !== currentEpoch) break;
            const result = await request({ segments: [{ id: `paragraph-${i}`, text: chunks[i] }], context, title: document.title.slice(0, 300) });
            translated.push(result.segments[0].text);
          }
          if (!active || epoch !== currentEpoch || !entry.isConnected || readText(entry) !== source || blocks.get(entry) !== block) {
            if (blocks.get(entry) === block) block.state = 'waiting';
            continue;
          }
          const output = document.createElement('div'); output.dataset.ftOwned = 'translation';
          output.style.cssText = 'display:block!important;font:inherit!important;font-weight:400!important;line-height:1.7!important;color:inherit!important;border-inline-start:2px solid #8eb7a0!important;padding:4px 10px!important;margin:7px 0 12px!important;white-space:pre-wrap!important;overflow-wrap:anywhere!important';
          output.textContent = translated.join('\n');
          output.setAttribute('aria-label', '译文');
          if (entry.matches('td,th,li')) entry.append(output); else entry.after(output);
          block.output?.remove(); block.output = output; block.state = 'done';
          report(`已翻译 ${[...blocks.values()].filter(item => item.state === 'done').length} 段 · 滚动继续`);
        } catch (error) {
          if (blocks.get(entry) === block) block.state = 'waiting';
          if (epoch !== currentEpoch) continue;
          active = false;
          report(`${(error as Error).message} · 点“继续”重试`);
          break;
        }
      }
    } finally { working = false; if (active && epoch !== currentEpoch) void pump(); }
  }
  function startPage() {
    active = true; epoch++; report('优先翻译阅读区域…');
    mutation.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'style', 'class', 'aria-hidden', 'translate', 'contenteditable'] });
    scan(document);
  }
  function pausePage() { active = false; epoch++; mutation.disconnect(); report('已暂停。已发送的请求可能继续完成并计费。'); }
  function restorePage() {
    active = false; epoch++; mutation.disconnect(); intersection.disconnect(); clearTimeout(mutationTimer);
    for (const block of blocks.values()) block.output?.remove(); blocks.clear(); visible.clear();
    if (host?.isConnected) pageStatus.textContent = '已恢复原文。';
  }
  function attachOverlay() {
    overlayHost = document.createElement('div'); overlayHost.dataset.ftOwned = 'subtitles';
    overlayHost.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;display:none';
    const shadow = overlayHost.attachShadow({ mode: 'open' });
    const style = document.createElement('style'); style.textContent = 'div{font:18px/1.4 system-ui,sans-serif;text-align:center;color:white;white-space:pre-line;overflow-wrap:anywhere;text-shadow:0 1px 3px #000;background:#000b;padding:3px 10px;margin:2px auto;border-radius:4px;width:fit-content;max-width:100%}';
    originalLine = document.createElement('div'); translatedLine = document.createElement('div');
    shadow.append(style, originalLine, translatedLine); document.documentElement.append(overlayHost);
  }
  function captureNativeCues() {
    if (!nativeTrack?.cues) return;
    const previous = new Map(cues.map(cue => [cue.id, cue.text]));
    const incoming = Array.from(nativeTrack.cues).filter((cue): cue is VTTCue => 'text' in cue);
    cues = incoming.map((cue, i) => ({ id: `native-${i}-${cue.startTime}-${cue.endTime}`, start: cue.startTime, end: cue.endTime, text: cue.text.replace(/<[^>]*>/g, '') }));
    const current = new Map(cues.map(cue => [cue.id, cue.text]));
    for (const id of translations.keys()) if (!current.has(id) || current.get(id) !== previous.get(id)) translations.delete(id);
  }
  async function translateUpcoming(current: number, version: number) {
    if (videoWorking || version !== videoEpoch) return;
    const upcoming = cues.filter(cue => cue.end >= current && cue.start <= current + 60 && !translations.has(cue.id)).slice(0, 6);
    if (!upcoming.length) return;
    videoWorking = true;
    try {
      const chunks = upcoming.filter(cue => cue.text.length <= 4500);
      let batch = chunks; while (batch.reduce((sum, cue) => sum + cue.text.length, 0) > 10000) batch = batch.slice(0, -1);
      if (!batch.length) throw new Error('字幕单条过长，请分段后导入。');
      const firstIndex = cues.indexOf(batch[0]);
      const context = cues.slice(Math.max(0, firstIndex - 3), firstIndex + batch.length + 3).map(cue => cue.text).join('\n').slice(0, 4000);
      const result = await request({ segments: batch.map(cue => ({ id: cue.id, text: cue.text })), context, title: document.title.slice(0, 300) });
      if (version !== videoEpoch) return;
      if (nativeTrack) captureNativeCues();
      const current = new Map(cues.map(cue => [cue.id, cue.text]));
      for (const segment of result.segments) {
        const source = batch.find(cue => cue.id === segment.id);
        if (source && current.get(segment.id) === source.text) translations.set(segment.id, segment.text);
      }
      subtitleStatus.textContent = `字幕已翻译 ${translations.size} / ${cues.length} 条 · 按播放位置预取`;
    } catch (error) {
      if (version === videoEpoch) { clearInterval(videoTimer); subtitleStatus.textContent = `${(error as Error).message} · 重新读取或导入字幕可重试`; }
    } finally { if (version === videoEpoch) videoWorking = false; }
  }
  function updateVideo() {
    if (!video?.isConnected || `${location.href}|${video.currentSrc}` !== videoSignature) { stopVideo(); return; }
    if (nativeTrack) captureNativeCues();
    const rect = video.getBoundingClientRect();
    if (overlayHost) {
      overlayHost.style.left = `${Math.max(0, rect.left + rect.width * .08)}px`;
      overlayHost.style.top = `${Math.min(innerHeight - 100, rect.bottom - 115)}px`;
      overlayHost.style.width = `${rect.width * .84}px`;
      const currentCues = cues.filter(cue => cue.start <= video!.currentTime && cue.end > video!.currentTime);
      overlayHost.style.display = currentCues.length && rect.bottom > 0 && rect.top < innerHeight ? 'block' : 'none';
      originalLine.textContent = currentCues.map(cue => cue.text).join('\n');
      translatedLine.textContent = currentCues.map(cue => translations.get(cue.id) ?? '正在翻译…').join('\n');
      const parent = document.fullscreenElement ?? document.documentElement;
      if (parent !== overlayHost.parentElement && !(parent instanceof HTMLVideoElement)) parent.append(overlayHost);
    }
    void translateUpcoming(video.currentTime, videoEpoch);
  }
  function stopVideo() {
    videoEpoch++; clearInterval(videoTimer); videoTimer = undefined; videoWorking = false;
    if (nativeTrack && previousTrackMode) nativeTrack.mode = previousTrackMode;
    nativeTrack = undefined; previousTrackMode = undefined; video = undefined;
    overlayHost?.remove(); overlayHost = undefined;
    if (host?.isConnected) subtitleStatus.textContent = '字幕已暂停，可导出已完成部分。';
  }
  function startVideo(imported?: Cue[]) {
    stopVideo();
    video = [...document.querySelectorAll('video')].sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
    if (!video) throw new Error('当前页面没有可访问的视频。嵌入式跨域播放器暂需在原网站打开。');
    cues = imported ?? []; translations.clear();
    if (!imported) {
      nativeTrack = Array.from(video.textTracks).find(track => ['subtitles', 'captions'].includes(track.kind));
      if (!nativeTrack) { video = undefined; throw new Error('该播放器没有开放原生字幕轨道。请导入 SRT / VTT；当前不承诺自动获取此网站字幕。'); }
      previousTrackMode = nativeTrack.mode; nativeTrack.mode = 'hidden'; captureNativeCues();
    }
    toolbar(); attachOverlay(); subtitleStatus.textContent = cues.length ? `找到 ${cues.length} 条字幕，正在预取…` : '等待字幕轨道加载；无字幕时请导入 SRT / VTT。';
    videoSignature = `${location.href}|${video.currentSrc}`;
    videoTimer = setInterval(updateVideo, 300); updateVideo();
  }
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || typeof message?.type !== 'string' || !message.type.startsWith('FT_')) return;
    try {
      switch (message.type) {
        case 'FT_PAGE_TOGGLE': active ? pausePage() : startPage(); break;
        case 'FT_PAGE_RESTORE': restorePage(); break;
        case 'FT_SUBTITLES_NATIVE': startVideo(); break;
        case 'FT_SUBTITLES_IMPORT':
          if (typeof message.text !== 'string' || message.text.length > 2_000_000) throw new Error('字幕文件过大或无效。');
          startVideo(parseSubtitles(message.text, message.format)); break;
        case 'FT_SUBTITLES_STOP': stopVideo(); break;
        case 'FT_SUBTITLES_EXPORT':
          if (!cues.length) throw new Error('尚未加载字幕。');
          sendResponse({ ok: true, text: serializeSubtitles(cues, translations), message: `导出 ${translations.size}/${cues.length} 条译文，未完成部分保留原文。` }); return;
        default: throw new Error('不支持的操作。');
      }
      sendResponse({ ok: true });
    } catch (error) { sendResponse({ ok: false, error: (error as Error).message }); }
  });
  window.addEventListener('pagehide', () => { restorePage(); stopVideo(); host?.remove(); });
}
