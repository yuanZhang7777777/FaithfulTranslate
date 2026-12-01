import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist';
import { extractPdfBlocks, type PdfTextItem } from './pdf-layout';
import type { Segment, TranslationReply } from './types';

GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.mjs', import.meta.url).href;

const fileInput = document.querySelector<HTMLInputElement>('#pdf-file')!;
const previousButton = document.querySelector<HTMLButtonElement>('#previous')!;
const nextButton = document.querySelector<HTMLButtonElement>('#next')!;
const translateButton = document.querySelector<HTMLButtonElement>('#translate-page')!;
const pauseButton = document.querySelector<HTMLButtonElement>('#pause')!;
const pageLabel = document.querySelector<HTMLElement>('#page-label')!;
const status = document.querySelector<HTMLElement>('#reader-status')!;
const canvasContainer = document.querySelector<HTMLElement>('#pdf-canvas')!;
const blockContainer = document.querySelector<HTMLElement>('#pdf-blocks')!;

interface Row {
  segment: Segment;
  translation: HTMLElement;
  retry: HTMLButtonElement;
  complete: boolean;
}

let pdf: PDFDocumentProxy | undefined;
let loadingTask: PDFDocumentLoadingTask | undefined;
let renderTask: RenderTask | undefined;
let controller: AbortController | undefined;
let generation = 0;
let pageNumber = 1;
let fileHash = '';
let fileName = '';
let rows: Row[] = [];
let context = '';
let busy = false;

function updateButtons(): void {
  previousButton.disabled = !pdf || busy || pageNumber <= 1;
  nextButton.disabled = !pdf || busy || pageNumber >= pdf.numPages;
  translateButton.disabled = busy || !rows.some(row => !row.complete) || Boolean(controller);
  pauseButton.disabled = !controller;
  for (const row of rows) row.retry.disabled = Boolean(controller);
}

function stopTranslation(): void {
  controller?.abort();
  controller = undefined;
  for (const row of rows) {
    if (row.translation.dataset.state === 'pending') {
      row.translation.textContent = '已暂停，可继续翻译。';
      delete row.translation.dataset.state;
    }
  }
  updateButtons();
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function pageBlocks(document: PDFDocumentProxy, number: number) {
  const page = await document.getPage(number);
  const content = await page.getTextContent();
  const items = content.items.filter((item): item is PdfTextItem & (typeof content.items)[number] => 'str' in item);
  return { page, blocks: extractPdfBlocks(items, page.view[2] - page.view[0]) };
}

function addRows(segments: Segment[]): void {
  blockContainer.replaceChildren();
  rows = segments.map((segment, index) => {
    const article = document.createElement('article');
    article.className = 'pdf-block';
    const heading = document.createElement('h3');
    heading.textContent = `段落 ${index + 1}`;
    const source = document.createElement('p');
    source.className = 'pdf-source';
    source.textContent = segment.text;
    const translation = document.createElement('p');
    translation.className = 'pdf-translation';
    translation.textContent = '待翻译';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = '重试这一段';
    retry.hidden = true;
    const row: Row = { segment, translation, retry, complete: false };
    retry.addEventListener('click', () => void translateRows([row]));
    article.append(heading, source, translation, retry);
    blockContainer.append(article);
    return row;
  });
}

async function showPage(number: number): Promise<void> {
  if (!pdf) return;
  const document = pdf;
  const token = ++generation;
  stopTranslation();
  renderTask?.cancel();
  busy = true;
  rows = [];
  context = '';
  pageNumber = number;
  pageLabel.textContent = `${number} / ${document.numPages}`;
  status.textContent = '正在读取原页与相邻页上下文…';
  blockContainer.replaceChildren();
  canvasContainer.replaceChildren();
  updateButtons();
  try {
    const { page, blocks } = await pageBlocks(document, number);
    if (token !== generation) return;
    const viewport = page.getViewport({ scale: Math.min(1.5, 900 / page.getViewport({ scale: 1 }).width) });
    const canvas = window.document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `${fileName} 第 ${number} 页原始图像；提取的文本位于段落对照区`);
    renderTask = page.render({ canvas, viewport });
    await renderTask.promise;
    if (token !== generation) return;
    renderTask = undefined;
    canvasContainer.replaceChildren(canvas);
    const neighbors = await Promise.allSettled([
      number > 1 ? pageBlocks(document, number - 1) : Promise.resolve(undefined),
      number < document.numPages ? pageBlocks(document, number + 1) : Promise.resolve(undefined),
    ]);
    if (token !== generation) return;
    const previous = neighbors[0].status === 'fulfilled' ? neighbors[0].value?.blocks.map(block => block.text).join('\n').slice(-1500) : undefined;
    const next = neighbors[1].status === 'fulfilled' ? neighbors[1].value?.blocks.map(block => block.text).join('\n').slice(0, 1500) : undefined;
    context = [previous ? `前一页末尾：\n${previous}` : '', `当前页：\n${blocks.map(block => block.text).join('\n').slice(0, 2600)}`, next ? `下一页开头：\n${next}` : ''].filter(Boolean).join('\n\n');
    addRows(blocks.map((block, index) => ({ id: `${fileHash}:p${number}:b${index}`, text: block.text })));
    if (blocks.length) {
      status.textContent = `第 ${number} 页已提取 ${blocks.length} 段。请对照原页确认阅读顺序。${neighbors.some(item => item.status === 'rejected') ? '部分相邻页无法读取，本页仍可翻译。' : ''}`;
    } else {
      status.textContent = '此页没有可提取的文字，可能为扫描页或图片。需要先做 OCR；本版暂不支持扫描件翻译。';
      const note = window.document.createElement('p');
      note.textContent = '未检测到文字层。您仍可查看左侧原页。';
      blockContainer.append(note);
    }
    try {
      await chrome.storage.local.set({ [`pdf-page:${fileHash}`]: number });
    } catch {
      if (token === generation) status.textContent += ' 上次页码未能保存。';
    }
  } catch (error) {
    if (token === generation) {
      status.textContent = `本页读取失败：${message(error)}。可切换页码或重试。`;
      const retry = window.document.createElement('button');
      retry.type = 'button';
      retry.textContent = '重新读取本页';
      retry.addEventListener('click', () => void showPage(number));
      blockContainer.replaceChildren(retry);
    }
  } finally {
    if (token === generation) { busy = false; updateButtons(); }
  }
}

async function openFile(file: File): Promise<void> {
  if (file.size > 100 * 1024 * 1024) {
    status.textContent = '文件超过 100 MB，请先拆分或压缩 PDF 后重试，以免浏览器内存占用过高。当前已打开的文件保留。';
    return;
  }
  const token = ++generation;
  stopTranslation();
  renderTask?.cancel();
  renderTask = undefined;
  const oldLoadingTask = loadingTask;
  loadingTask = undefined;
  pdf = undefined;
  rows = [];
  busy = true;
  updateButtons();
  blockContainer.replaceChildren();
  canvasContainer.replaceChildren();
  pageLabel.textContent = '正在打开';
  status.textContent = `正在本机读取 ${file.name}…`;
  try {
    if (oldLoadingTask) await oldLoadingTask.destroy();
    const bytes = await file.arrayBuffer();
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), value => value.toString(16).padStart(2, '0')).join('');
    if (token !== generation) return;
    const task = getDocument({
      data: bytes,
      cMapUrl: new URL('./cmaps/', import.meta.url).href,
      cMapPacked: true,
      standardFontDataUrl: new URL('./standard_fonts/', import.meta.url).href,
      wasmUrl: new URL('./wasm/', import.meta.url).href,
      useWasm: false,
    });
    loadingTask = task;
    const document = await task.promise;
    if (token !== generation) { await task.destroy(); return; }
    pdf = document;
    fileHash = hash;
    fileName = file.name;
    let savedPage = 1;
    try {
      const stored = await chrome.storage.local.get(`pdf-page:${hash}`);
      const value = stored[`pdf-page:${hash}`];
      if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= document.numPages) savedPage = value;
    } catch { /* Reading is still available without position persistence. */ }
    if (token !== generation) return;
    await showPage(savedPage);
  } catch (error) {
    if (token === generation) {
      pdf = undefined;
      status.textContent = `无法打开 PDF：${message(error)}。请确认文件有效且未加密，或重新选择文件。`;
      pageLabel.textContent = '未打开文件';
    }
  } finally {
    if (token === generation) { busy = false; updateButtons(); }
  }
}

async function translateRows(selected: Row[]): Promise<void> {
  if (controller || busy || !selected.length) return;
  const token = generation;
  const active = new AbortController();
  controller = active;
  updateButtons();
  let index = 0;
  let failures = 0;
  try {
    while (index < selected.length && !active.signal.aborted && token === generation) {
      const batch: Row[] = [];
      let length = 0;
      while (index < selected.length && batch.length < 8 && length + selected[index].segment.text.length <= 12000) {
        const row = selected[index++];
        batch.push(row);
        length += row.segment.text.length;
        row.translation.textContent = '正在翻译…';
        row.translation.dataset.state = 'pending';
        row.retry.hidden = true;
      }
      status.textContent = `正在翻译本页 ${index - batch.length + 1}–${index} / ${selected.length} 段…`;
      try {
        const reply: TranslationReply = await chrome.runtime.sendMessage({ type: 'translate', request: { segments: batch.map(row => row.segment), context, title: `${fileName} · 第 ${pageNumber} 页` } });
        if (active.signal.aborted || token !== generation) return;
        if (!reply?.ok) throw new Error(reply?.error || '翻译服务未返回有效结果');
        const translated = new Map(reply.result.segments.map(segment => [segment.id, segment.text]));
        for (const row of batch) {
          const text = translated.get(row.segment.id);
          if (!text) {
            row.translation.textContent = '此段未返回译文，可单独重试。';
            row.translation.dataset.state = 'error';
            row.retry.hidden = false;
            failures++;
          } else {
            row.translation.textContent = text;
            delete row.translation.dataset.state;
            row.complete = true;
          }
        }
      } catch (error) {
        if (active.signal.aborted || token !== generation) return;
        for (const row of batch) {
          row.translation.textContent = `翻译失败：${message(error)}`;
          row.translation.dataset.state = 'error';
          row.retry.hidden = false;
          failures++;
        }
      }
    }
    if (token === generation && !active.signal.aborted) status.textContent = failures ? `本次有 ${failures} 段翻译失败。已完成的译文保留，可逐段重试。` : '本次翻译已完成。请对照原文核对术语、数字和语义。';
  } finally {
    if (controller === active) controller = undefined;
    if (token === generation) updateButtons();
  }
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) void openFile(file);
  fileInput.value = '';
});
previousButton.addEventListener('click', () => void showPage(pageNumber - 1));
nextButton.addEventListener('click', () => void showPage(pageNumber + 1));
translateButton.addEventListener('click', () => void translateRows(rows.filter(row => !row.complete)));
pauseButton.addEventListener('click', () => { stopTranslation(); status.textContent = '已暂停后续批次。已发送的请求可能继续完成并计费；点击翻译本页可继续。'; });
window.addEventListener('pagehide', () => { generation++; stopTranslation(); renderTask?.cancel(); void loadingTask?.destroy(); });
