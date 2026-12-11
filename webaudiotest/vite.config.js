import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  base: './',
  css: {
    postcss: { plugins: [] },
  },
  plugins: [vue()],
})
