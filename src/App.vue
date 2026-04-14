<template>
  <div class="app">
    <header>
      <h1>🎯 WebGPU 实时人体检测</h1>
      <div class="status-bar">
        <span :class="['badge', statusClass]">{{ statusText }}</span>
        <span class="fps" v-if="fps > 0">渲染 {{ fps }} FPS</span>
        <span class="fps infer" v-if="inferFps > 0">推理 {{ inferFps }} FPS · {{ inferMs }} ms</span>
        <span class="count" v-if="personCount >= 0">👤 {{ personCount }} 人</span>
      </div>
    </header>

    <div class="video-wrapper">
      <!-- 隐藏的 video 用于解码 HLS -->
      <video ref="videoEl" class="hidden-video" autoplay muted playsinline crossorigin="anonymous" />
      <!-- canvas 用于显示画面 + 检测框 -->
      <canvas ref="canvasEl" class="display-canvas" />
      <div class="overlay-hint" v-if="status === 'idle'">
        点击「开始检测」加载模型并连接视频流
      </div>
    </div>

    <div class="controls">
      <select v-model="selectedModel" :disabled="status !== 'idle'" class="model-select">
        <option v-for="m in MODELS" :key="m.id" :value="m.id">{{ m.label }}</option>
      </select>
      <button @click="start" :disabled="status !== 'idle'" class="btn btn-primary">
        ▶ 开始检测
      </button>
      <button @click="stop" :disabled="status === 'idle'" class="btn btn-danger">
        ■ 停止
      </button>
      <label class="threshold-label">
        置信度阈值: {{ threshold.toFixed(2) }}
        <input type="range" min="0.1" max="0.95" step="0.05" v-model.number="threshold" />
      </label>
    </div>

    <div class="log-panel">
      <p v-for="(msg, i) in logs" :key="i" :class="msg.type">{{ msg.text }}</p>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onUnmounted } from 'vue'
import { pipeline } from '@huggingface/transformers'

// ── 配置 ──────────────────────────────────────────────
const HLS_URL = '/hls/stream.m3u8'   // 由 server/rtsp-proxy.js 提供
const PERSON_LABEL = 'person'

// 可选模型（均为公开访问）
const MODELS = [
  { id: 'onnx-community/rfdetr_base-ONNX',  label: 'RF-DETR Base（推荐，精度高）' },
  { id: 'onnx-community/rfdetr_small-ONNX', label: 'RF-DETR Small（较快）' },
  { id: 'onnx-community/yolov10n',           label: 'YOLOv10n（最快，轻量）' },
]
const selectedModel = ref(MODELS[0].id)

// ── 响应式状态 ─────────────────────────────────────────
const videoEl = ref(null)
const canvasEl = ref(null)
const status = ref('idle')   // idle | loading | running | error
const fps = ref(0)
const inferFps = ref(0)   // 推理帧率
const inferMs = ref(0)    // 单次推理耗时
const personCount = ref(-1)
const threshold = ref(0.5)
const logs = ref([])

let detector = null
let rafId = null
let hls = null
let lastTime = performance.now()
let frameCount = 0
let inferFrameCount = 0
let inferLastTime = performance.now()
let isInferring = false
let lastDetections = []

// ── 计算属性 ───────────────────────────────────────────
const statusText = computed(() => ({
  idle: '待机',
  loading: '加载模型中…',
  running: '检测中',
  error: '错误'
}[status.value]))

const statusClass = computed(() => ({
  idle: 'badge-gray',
  loading: 'badge-yellow',
  running: 'badge-green',
  error: 'badge-red'
}[status.value]))

// ── 日志 ──────────────────────────────────────────────
function log(text, type = 'info') {
  logs.value.unshift({ text: `[${new Date().toLocaleTimeString()}] ${text}`, type })
  if (logs.value.length > 50) logs.value.pop()
}

// ── 加载 HLS 视频流 ────────────────────────────────────
async function loadVideo() {
  const video = videoEl.value
  // 优先用原生 HLS（Safari），否则动态加载 hls.js
  if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = HLS_URL
    await video.play()
    log('使用原生 HLS 播放')
  } else {
    const HlsLib = (await import('https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.esm.js')).default
    if (!HlsLib.isSupported()) throw new Error('当前浏览器不支持 HLS')
    hls = new HlsLib({ lowLatencyMode: true })
    hls.loadSource(HLS_URL)
    hls.attachMedia(video)
    await new Promise((resolve, reject) => {
      hls.on(HlsLib.Events.MANIFEST_PARSED, resolve)
      hls.on(HlsLib.Events.ERROR, (_, d) => { if (d.fatal) reject(new Error(d.details)) })
    })
    await video.play()
    log('使用 hls.js 播放')
  }
}

// ── 主流程 ────────────────────────────────────────────
async function start() {
  status.value = 'loading'
  logs.value = []
  try {
    log(`正在加载模型: ${selectedModel.value}`)
    detector = await pipeline('object-detection', selectedModel.value, {
      device: 'webgpu',
      progress_callback: (p) => {
        if (p.status === 'progress') {
          log(`下载模型: ${p.file} ${Math.round(p.progress ?? 0)}%`)
        }
      }
    })
    log('模型加载完成 ✓')

    log('正在连接视频流…')
    await loadVideo()
    log('视频流连接成功 ✓')

    status.value = 'running'
    requestAnimationFrame(processFrame)
  } catch (e) {
    status.value = 'error'
    log(`错误: ${e.message}`, 'error')
    console.error(e)
  }
}

function stop() {
  if (rafId) cancelAnimationFrame(rafId)
  rafId = null
  if (hls) { hls.destroy(); hls = null }
  if (videoEl.value) { videoEl.value.src = '' }
  detector = null
  isInferring = false
  lastDetections = []
  inferFps.value = 0
  inferMs.value = 0
  status.value = 'idle'
  fps.value = 0
  personCount.value = -1
  log('已停止')
}

// ── 逐帧渲染（不等推理，流畅显示画面）────────────────
function processFrame() {
  const video = videoEl.value
  const canvas = canvasEl.value
  if (!video || !canvas || video.readyState < 2) {
    rafId = requestAnimationFrame(processFrame)
    return
  }

  // 同步 canvas 尺寸
  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
    canvas.width = video.videoWidth || 640
    canvas.height = video.videoHeight || 480
  }

  const ctx = canvas.getContext('2d')
  // 每帧都画视频，保证画面流畅
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
  // 叠加上一次推理结果的框（推理完成前复用旧结果）
  drawBoxes(ctx, lastDetections, canvas.width, canvas.height)

  // 推理未完成时跳过，避免堆积
  if (!isInferring && detector) {
    isInferring = true
    // 把当前帧截图传给推理，不阻塞渲染循环
    const snapshot = document.createElement('canvas')
    snapshot.width = canvas.width
    snapshot.height = canvas.height
    snapshot.getContext('2d').drawImage(video, 0, 0, snapshot.width, snapshot.height)

    const t0 = performance.now()
    detector(snapshot, { threshold: threshold.value })
      .then(results => {
        const cost = Math.round(performance.now() - t0)
        inferMs.value = cost
        inferFrameCount++
        const now = performance.now()
        if (now - inferLastTime >= 1000) {
          inferFps.value = Math.round(inferFrameCount * 1000 / (now - inferLastTime))
          inferFrameCount = 0
          inferLastTime = now
        }
        lastDetections = results.filter(r => r.label === PERSON_LABEL)
        personCount.value = lastDetections.length
      })
      .catch(e => console.warn('推理错误:', e))
      .finally(() => { isInferring = false })
  }

  // FPS 计算
  frameCount++
  const now = performance.now()
  if (now - lastTime >= 1000) {
    fps.value = Math.round(frameCount * 1000 / (now - lastTime))
    frameCount = 0
    lastTime = now
  }

  if (status.value === 'running') {
    rafId = requestAnimationFrame(processFrame)
  }
}

// ── 绘制检测框 ────────────────────────────────────────
function drawBoxes(ctx, detections, w, h) {
  detections.forEach(({ score, box }) => {
    const { xmin, ymin, xmax, ymax } = box
    const bw = xmax - xmin
    const bh = ymax - ymin

    // 框
    ctx.strokeStyle = '#00ff88'
    ctx.lineWidth = 2
    ctx.strokeRect(xmin, ymin, bw, bh)

    // 标签背景
    const label = `人 ${Math.round(score * 100)}%`
    ctx.font = 'bold 14px sans-serif'
    const tw = ctx.measureText(label).width
    ctx.fillStyle = 'rgba(0,255,136,0.85)'
    ctx.fillRect(xmin, ymin - 22, tw + 8, 22)

    // 标签文字
    ctx.fillStyle = '#000'
    ctx.fillText(label, xmin + 4, ymin - 5)
  })
}

onUnmounted(stop)
</script>

<style scoped>
* { box-sizing: border-box; margin: 0; padding: 0; }

.app {
  min-height: 100vh;
  background: #0d1117;
  color: #e6edf3;
  font-family: 'Segoe UI', sans-serif;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 20px;
  gap: 16px;
}

header {
  text-align: center;
}

h1 {
  font-size: 1.6rem;
  margin-bottom: 8px;
}

.status-bar {
  display: flex;
  gap: 12px;
  justify-content: center;
  align-items: center;
}

.badge {
  padding: 3px 10px;
  border-radius: 12px;
  font-size: 0.8rem;
  font-weight: 600;
}
.badge-gray   { background: #30363d; color: #8b949e; }
.badge-yellow { background: #d29922; color: #000; }
.badge-green  { background: #238636; color: #fff; }
.badge-red    { background: #da3633; color: #fff; }

.fps { font-size: 0.9rem; color: #8b949e; }
.fps.infer { color: #58a6ff; }

.video-wrapper {
  position: relative;
  width: 100%;
  max-width: 900px;
  background: #161b22;
  border: 1px solid #30363d;
  border-radius: 8px;
  overflow: hidden;
  min-height: 300px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.hidden-video {
  display: none;
}

.display-canvas {
  width: 100%;
  height: auto;
  display: block;
}

.overlay-hint {
  position: absolute;
  color: #8b949e;
  font-size: 1rem;
}

.controls {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
  justify-content: center;
}

.model-select {
  padding: 7px 12px;
  background: #21262d;
  color: #e6edf3;
  border: 1px solid #30363d;
  border-radius: 6px;
  font-size: 0.85rem;
  cursor: pointer;
}
.model-select:disabled { opacity: 0.4; }

.btn {
  padding: 8px 20px;
  border: none;
  border-radius: 6px;
  font-size: 0.95rem;
  cursor: pointer;
  font-weight: 600;
  transition: opacity 0.2s;
}
.btn:disabled { opacity: 0.4; cursor: not-allowed; }
.btn-primary { background: #238636; color: #fff; }
.btn-danger  { background: #da3633; color: #fff; }

.threshold-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.85rem;
  color: #8b949e;
}
.threshold-label input { width: 120px; }

.log-panel {
  width: 100%;
  max-width: 900px;
  background: #161b22;
  border: 1px solid #30363d;
  border-radius: 8px;
  padding: 10px 14px;
  max-height: 160px;
  overflow-y: auto;
  font-size: 0.78rem;
  font-family: monospace;
}

.log-panel p { padding: 2px 0; color: #8b949e; }
.log-panel p.error { color: #f85149; }
</style>
