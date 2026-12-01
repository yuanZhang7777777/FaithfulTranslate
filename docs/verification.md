# 0.1.0 验证记录

环境：Node 22，npm 10，Python 3.12。

## 已验证

- `npm run check`：TypeScript 严格类型检查通过。
- `npm test`：25 项单元测试通过，覆盖请求/设置校验、ID 对齐、截断拒绝、重试、并发队列、缓存指纹、消息权限、PDF 排序、SRT/VTT 时间与 Unicode 分段。
- `npm run build`：产生可加载 MV3 扩展，本地 PDF worker / 字体 / CMap / 解码 fallback 完整打包。
- `npm run test:e2e`：在隔离 Chromium / Edge 资料、临时扩展副本与本地模拟 API 下通过端到端验证，无浏览器脚本错误。
- `node scripts/content-regression.mjs`：六项内容脚本回归通过，覆盖暂停后旧请求失败、原文清空、字幕更正与旧响应、隐藏源文/上下文、可见性属性切换，以及同文 DOM 重建/译文被移除后的恢复。

E2E 覆盖设置界面与自定义 URL/模型、网页四块翻译与链接保留、动态段落/列表变化、恢复原文、原生字幕、SRT 导入/导出毫秒、双页 PDF 渲染/翻译/页码恢复/缓存复用。内容脚本尝试读取 settings/key 或清除缓存均被拒绝。测试副本只增加本机 fixture 访问权限，发布 manifest 保持 `activeTab` 与可选 API 主机权限。

## 验证边界

- 自动化测试使用本地模拟模型 API，未调用付费接口，也不代表特定线上模型的语义质量打分；人工质量参考样例见 [quality-cases.json](quality-cases.json)。
- PDF 测试覆盖基础单/双栏带文字层 PDF，不含扫描件 OCR 或加密文档支持。
- 权限测试预授予本机 fixture 主机；实际安装后仍由用户在设置页按需授权目标 API 主机。

## 打包与完整性校验

`python -X utf8 scripts/package.py` 按明确文件白名单生成发布 ZIP，并断言目录内容、发布 manifest、ZIP CRC 与逐文件回读字节一致，完整性摘要输出至 `deliverables/package.json`。
