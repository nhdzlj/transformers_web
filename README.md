# WebGPU 实时人体检测

基于 `@huggingface/transformers` + `rt-detr-m` 模型，通过 WebGPU 加速对 RTSP 摄像头视频流进行实时人体检测。

## 架构

```
RTSP摄像头 → ffmpeg → HLS(.m3u8) → 浏览器video → Canvas → WebGPU推理 → 绘制检测框
```

## 前置要求

- Node.js 18+
- 系统已安装 [ffmpeg](https://ffmpeg.org/download.html) 并加入 PATH
- 支持 WebGPU 的浏览器（Chrome 113+ / Edge 113+）

## 启动步骤

### 1. 安装前端依赖
```bash
npm install
```

### 2. 安装后端依赖
```bash
cd server
npm install
cd ..
```

### 3. 启动 RTSP 转流代理（新终端）
```bash
node server/rtsp-proxy.js
```
> 会在 `http://localhost:8888/hls/stream.m3u8` 提供 HLS 流

### 4. 启动前端开发服务器（新终端）
```bash
npm run dev
```

### 5. 打开浏览器
访问 `http://localhost:5173`，点击「开始检测」

## 说明

- 首次运行会从 HuggingFace 下载模型（约 150MB），之后会缓存在浏览器 IndexedDB 中
- 置信度阈值可实时调节，过滤低置信度的检测结果
- 检测框颜色为绿色，标签显示「人 xx%」
- 如果摄像头 IP/账号密码有变化，修改 `server/rtsp-proxy.js` 中的 `RTSP_URL`
