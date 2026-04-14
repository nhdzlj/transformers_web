/**
 * RTSP → HLS 转流代理
 * 依赖: npm install express fluent-ffmpeg
 * 运行: node server/rtsp-proxy.js
 * 需要系统已安装 ffmpeg
 */
const express = require('express')
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')

const app = express()
const PORT = 8888
const HLS_DIR = path.join(__dirname, 'hls')
const RTSP_URL = 'rtsp://admin:admin123@192.168.3.254:554/cam/realmonitor?channel=1&subtype=0'

// 允许跨域
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*')
  res.header('Cross-Origin-Resource-Policy', 'cross-origin')
  next()
})

// 提供 HLS 文件
app.use('/hls', express.static(HLS_DIR))

// 确保输出目录存在
if (!fs.existsSync(HLS_DIR)) fs.mkdirSync(HLS_DIR, { recursive: true })

// 启动 ffmpeg 转流
function startFFmpeg() {
  console.log('Starting ffmpeg RTSP → HLS...')
  const ffmpeg = spawn('ffmpeg', [
    '-rtsp_transport', 'tcp',
    '-i', RTSP_URL,
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-tune', 'zerolatency',
    '-c:a', 'aac',
    '-f', 'hls',
    '-hls_time', '1',
    '-hls_list_size', '3',
    '-hls_flags', 'delete_segments+append_list',
    path.join(HLS_DIR, 'stream.m3u8')
  ])

  ffmpeg.stderr.on('data', (d) => process.stdout.write(d))
  ffmpeg.on('close', (code) => {
    console.log(`ffmpeg exited (${code}), restarting in 3s...`)
    setTimeout(startFFmpeg, 3000)
  })
}

startFFmpeg()
app.listen(PORT, () => console.log(`HLS proxy running at http://localhost:${PORT}/hls/stream.m3u8`))
