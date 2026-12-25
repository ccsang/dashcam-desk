---
trigger: model_decision
description: 涉及音视频剪辑导出（GoCut / FFmpeg）、案件视频转码压缩（lib/export）、精简版 FFmpeg 构建、OCR 图像帧管道或 Blender 3D 资源处理时加载本硬件加速与产物校验规范
---

# 媒体与 3D 资源管线：硬件加速与产物校验规范

## 1. 音视频处理与硬件编码路由

- **成品剪辑优先 GoCut CLI**：本地宣传片、打码交付视频、字幕包装、变速与混音优先使用 `gocut` CLI（`.gocut` 工程）原生硬件加速导出，禁止手写复杂软编滤镜链替代。
- **FFmpeg 强制 VideoToolbox 硬编**：在 macOS 上直接调用 `ffmpeg` 或维护 `lib/export/upload-video.ts` 时，优先启用全硬件链路：
  - 解码与缩放：`-hwaccel videotoolbox -hwaccel_output_format videotoolbox_vld` + `scale_vt`；
  - 编码输出：`h264_videotoolbox` 或 `hevc_videotoolbox`（车牌取证场景开启 `-spatial_aq 1 -prio_speed 1` 保护边缘细节），仅在异常码流或极窄码率预算下允许受控回退；
  - **严禁暴力软编**：禁止对高分视频叠加多路 `-loop 1` 静态图 + `alphamerge` + `lanczos` + 无限制全核 `libx264` 软编打满多核 CPU（确需软件滤镜时须限制 `-threads` 并降低进程优先级）。
- **4K 图像管道显式格式声明**：通过 `pipe:0` 传输高分辨率/高熵帧（如 `lib/export/exact-frame.ts`、`upload-quality.ts`）时，必须按魔数显式指定 `-f image2pipe -c:v mjpeg`（或 `png`/`webp`），防止裸流探测窗口得分不足报错。
- **源盘只读与 CoW 边界**：仅在确认 APFS/CoW 支持时使用 `cp -c` 克隆快路径；非 APFS/非 CoW 外接卷必须回退独立顺序流拷贝与哈希校验，严禁 `link()` 硬链接或 `chmod` 修改原片。

## 2. Blender 3D 资源管线规范

- 场景检查与自动化优先通过 `magpie` 的 `blender-lab__*` 工具执行；落盘前必跑 `get_blendfile_summary_missing_files` 确认无丢失贴图或外部库断链。
- macOS 批量/后台渲染强制启用 Apple Silicon **Metal GPU** 后端（Cycles Metal 或 EEVEE），禁止默认全核 CPU 高采样阻塞宿主机器。

## 3. 产物强制校验（Artifact Verification）

- **音视频产物验收**：任何导出/转码产物交付前，必须用 `ffprobe`（或 `gocut` 校验命令）核对容器封装、编码器、分辨率、帧率、时长、音轨状态与文件大小预算，并抽取关键帧（首/中/尾或车牌关键帧）目视检查无黑场、绿屏、花屏或裁切错位；案件导出管线须通过 `upload-quality.ts` 画质阈值校验。
- **内置精简版 FFmpeg 变更验收**：修改 `scripts/build-minimal-ffmpeg.sh` 后，必须运行 `node scripts/verify-minimal-ffmpeg.mjs <ffmpeg-path>` 验证硬编解码器与 >5MB 4K 管道解码全绿。
- **3D 渲染与导出验收**：通过 `render_viewport_to_path` / 渲染输出图用 `read_file` 检视法线、材质贴图、光照与相机构图无穿模或粉紫缺失材质。
