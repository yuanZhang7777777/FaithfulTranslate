# 原型架构

0.1.0，2026-10-12。一个 MV3 扩展，原生 TypeScript 和浏览器界面，esbuild 构建。唯一产品依赖是本地打包的 PDF.js；没有外部后台或远端脚本加载。

## 内容进入同一翻译核心

```mermaid
flowchart LR
  Popup[扩展菜单] --> Web[网页内容脚本]
  Popup --> PDF[本地 PDF 阅读页]
  Popup --> Sub[视频轨道 / SRT / VTT]
  Web --> BG[后台校验与翻译核心]
  PDF --> BG
  Sub --> BG
  Settings[可信设置页] --> Store[本机配置与密钥]
  Store --> BG
  BG <--> Cache[IndexedDB 译文缓存]
  BG --> API[用户指定的模型 API]
```

- `src/content.ts`：点击后注入当前主页面。叶级语义块配合 TreeWalker 读取原文；IntersectionObserver 调度阅读区，MutationObserver 检查内容变化；用自有标记隔离译文节点。源文本、节点身份和任务版本阻止过期结果。字幕使用独立时间轴、轨道与叠加层，不走网页扫描。
- `src/reader.ts`、`src/pdf-layout.ts`：本机 PDF.js 工作线程解析；只渲染当前原页，提取本页段落及相邻页上下文。按内容 SHA-256 保存页码；分页/换文件后旧结果失效。基础双栏排序是启发式，复杂表格和旋转文本需对照原页。
- `src/subtitles.ts`：解析 SRT/WebVTT 与输出双语 SRT。条目保留独立时间区间、毫秒与重叠，不按文本内容去重。
- `src/background.ts`、`src/core.ts`：只接受自身扩展消息，区分内容脚本与可信扩展页面；校验输入、主机权限、输出 ID 和长度。页面不能读取密钥，也不能请求清除缓存。
- `src/options.ts`、`src/store.ts`：设置保存前验证 URL/字段，在用户操作中请求 API 主机权限；存储访问级别为 `TRUSTED_CONTEXTS`。接口错误不会回显服务商原始响应或密钥。

## API 与执行边界

内部消息为 `{type: 'translate', request: {segments: [{id, text}], context, title?}}`；成功返回 `{ok: true, result: {segments, cached}}`，失败返回 `{ok: false, error}`。每批 1–8 段，每段最多 6000 字符，总原文 12000 字符；上下文最多 6000 字符。

外部请求是已配置 URL 的 POST：`{model, stream:false, messages:[{role:'system',content:...},{role:'user',content:JSON.stringify({...})}]}`，可选 Bearer key。读取 `choices[0].message.content` 内的严格 JSON `{segments:[{id,text}]}`，不依赖服务商专用 JSON 模式。拒绝截断、拒绝响应、重复/缺失/未知 ID；乱序会按输入恢复。仅验证结构，不能自动证明语义忠实。

全后台最多并发 2、排队 20；每次任务出队后有 25 秒超时。仅 429/5xx 在短退避允许时最多重试一次；鉴权、网络错误和超时不盲目重试。调用不跟随重定向，不携带网站 cookie。即使超时或客户端暂停，服务商仍可能已处理请求；有限重试也可能再次计费。

页面/PDF 暂停使用版本或 AbortController 阻止后续批次和旧结果提交，**不会撤回已发送的后台消息**。不做后台常驻长任务：worker 被浏览器回收时当前任务可能报错，可重试；已验证成功的缓存持久保留。

## 存储

| 位置 | 内容 | 生命周期 |
| --- | --- | --- |
| `chrome.storage.local.settings` | endpoint、model、apiKey、targetLanguage、glossary | 本机持久保存，仅可信扩展环境可访问 |
| `chrome.storage.local['pdf-page:<SHA256>']` | 文件上次页码 | 同内容文件重新选择后恢复 |
| IndexedDB `faithful-translate-cache/translations` | SHA-256 key、已验证 segments、createdAt | 最多 500 批，按创建时间淘汰，可手动清除 |

缓存指纹包括 prompt 版本、endpoint、model、目标语言、术语、标题、上下文及原文/ID，不包含 key。缓存损坏或存储失败不会丢弃已取得的译文。设置更改不会立即重绘已显示的译文，需要恢复后重译、重开 PDF 页或重新开始字幕。

## 原型取舍

三类阅读均有可运行的纵向流程。优先验证可逆渲染、上下文、接口与数据边界，保持零外部后台依赖。叶级网页提取可能遗漏父容器中未归入子段落的直接文本，防抖全页扫描尚未做超长页压力验证。OCR、完整站点字幕适配、复杂 PDF 重排导出、逐句独立解释、术语自动抽取和语义质量自动打分均未实现。后续优先根据真实失败样本修正，不预建重型框架或站点适配层。

兼容下限固定 Chromium 154；现代 PDF.js 依赖的内建 API 不由 esbuild 补齐。若要降低最低版本，需要成对切换 PDF.js 主脚本/worker 并实测，不能只改 manifest。PDF.js、字体、CMap、JS 图像解码 fallback 和相应许可随扩展打包，`useWasm:false`；无需放宽 CSP 允许远端代码或 wasm 执行。
