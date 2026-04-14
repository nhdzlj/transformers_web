import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  server: {
    headers: {
      // WebGPU + SharedArrayBuffer 需要这两个头
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
    proxy: {
      '/hls': {
        target: 'http://localhost:8888',
        changeOrigin: true,
      }
    }
  },
  optimizeDeps: {
    exclude: ['@huggingface/transformers']
  }
})
