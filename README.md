# FaithfulTranslate · 忠实翻译

[![CI](https://github.com/yuanZhang7777777/FaithfulTranslate/actions/workflows/ci.yml/badge.svg)](https://github.com/yuanZhang7777777/FaithfulTranslate/actions/workflows/ci.yml)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6.svg)](https://www.typescriptlang.org/)
[![Chrome MV3](https://img.shields.io/badge/Manifest-V3-4285F4.svg)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

**BYOK（自带 API Key）的浏览器双语阅读扩展（Chrome / Edge Manifest V3）**：用自己的 OpenAI 兼容模型接口阅读 **网页、本地 PDF 和视频双语字幕**。纯端侧运行，不需要自建后台、会员账号或云端中转服务。

---

## 核心特性

- **统一翻译核心 + 严格契约校验**：网页、PDF、字幕共享相邻上下文、个人术语表（如 `agent = 智能体`）、严格段落 ID 对齐与 IndexedDB SHA-256 缓存；自动拒绝缺项、重复 ID、未知 ID 与截断输出。
- **最小权限与密钥隔离**：仅声明 `activeTab`、`scripting`、`storage`，API 域名权限在保存配置时按需申请；密钥存入 `chrome.storage.local` 并限制仅可信扩展上下文（`TRUSTED_CONTEXTS`）访问，网页内容脚本无法读取密钥或清除缓存。
- **零外部后台 & 严格 CSP**：内置本地打包 PDF.js（`useWasm: false` + JS 解码回退），无远端脚本加载，PDF 原文件绝不上传。
- **三种阅读模式**：

| 模式 | 核心能力 | 当前边界 |
| :--- | :--- | :--- |
| **网页双语** | `IntersectionObserver` 视口优先调度 + `MutationObserver` 动态失效；可逆渲染保留原链接与事件监听 | 跳过代码块/表单/编辑区；不含跨域 iframe 与 Shadow DOM |
| **本地 PDF** | 左侧原页渲染、右侧双语对照；单/双栏启发式重排、按内容 SHA-256 记住阅读页码、单段重试 | 支持带文字层 PDF（≤ 100 MiB），不含 OCR 与加密文档 |
| **双语字幕** | 读取页面原生 `TextTrack` 或导入 SRT / WebVTT，按播放进度预取并导出保留毫秒时间轴的双语 SRT | 不含语音识别；跨域或原生全屏播放器可能无法叠加 |

---

## 系统架构

```mermaid
flowchart LR
  Popup["扩展弹窗 Popup"] --> Web["网页内容脚本<br/>content.ts"]
  Popup --> PDF["本地 PDF 阅读器<br/>reader.ts + pdf-layout.ts"]
  Popup --> Sub["字幕解析与叠加<br/>subtitles.ts"]
  Web --> BG["后台调度与校验核心<br/>background.ts + core.ts"]
  PDF --> BG
  Sub --> BG
  Settings["可信设置页<br/>options.ts"] --> Store["本机配置与密钥<br/>chrome.storage.local"]
  Store --> BG
  BG <--> Cache[("IndexedDB 译文缓存<br/>SHA-256 指纹 · 最多 500 批")]
  BG --> API["用户配置的 OpenAI 兼容 API"]
```

详细数据流、并发队列（并发 2 / 排队 20 / 429 & 5xx 有限重试）和存储设计见 [docs/architecture.md](docs/architecture.md)，自动化与回归测试记录见 [docs/verification.md](docs/verification.md)。

---

## 安装与首次配置

1. 构建扩展或解压发布包：
   ```bash
   npm ci
   npm run build
   ```
2. 在 Chrome / Edge 打开 `chrome://extensions`（或 `edge://extensions`），开启 **开发者模式**，点击 **加载已解压的扩展程序**，选择 `dist/` 目录。
3. 打开扩展 **设置**，填入完整 OpenAI 兼容 **Chat Completions URL**（例如 `https://your-provider.example/v1/chat/completions` 或本地 `http://localhost:11434/v1/chat/completions`）、模型 ID、API Key、目标语言及可选术语表。
4. 点击 **保存并授权接口**，完成主机授权后即可点击 **测试连接**。

---

## 开发与验证

要求：Node 22+、npm 10+（Python 3.12 仅用于发布包白名单打包）。

```bash
npm ci
npm run check               # TypeScript 严格类型检查
npm test                    # 25 项核心单元测试（Node 内置 test runner）
npm run build               # esbuild 打包 MV3 扩展至 dist/
npx playwright install chromium
npm run test:e2e            # Chromium / Edge 端到端测试（本地模拟 API）
node scripts/content-regression.mjs
python -X utf8 scripts/package.py
```

---

## 常见问题

| 现象 | 排查方式 |
| :--- | :--- |
| 鉴权失败 | 检查完整接口路径（不自动补 `/v1`）、API Key 与模型权限 |
| 未授权接口 | 在设置页重新点击“保存并授权接口”（更换 URL 后需重新授权） |
| 模型返回段落错误 | 该批不会写入缓存，可重试或更换 JSON 遵循度更高的模型 |
| PDF 无可提取文本 | 可能是扫描版 PDF，请先经 OCR 处理后导入带文字层文件 |
| 限流或超时 | 暂停其他阅读任务后按需重试 |

---

## License

MIT License © 2026 Arvin Liu
