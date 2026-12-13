import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { playwright } from '@vitest/browser-playwright'
import { readFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'

const freeLoopbackPort = () => new Promise<number>((resolve, reject) => {
  const server = createServer().once('error', reject)
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address() as AddressInfo
    server.close(() => resolve(port))
  })
})

const executablePath = process.env.AI_NOVEL_VITEST_CHROMIUM
const browserLocale = process.env.AI_NOVEL_VITEST_LOCALE || 'zh-CN'
const browserApiPort = Number(process.env.AI_NOVEL_VITEST_BROWSER_API_PORT || 0) || await freeLoopbackPort()
const packageJson = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

export default defineConfig({
  plugins: [tailwindcss(), react()],
  optimizeDeps: {
    include: ['zustand/middleware'],
  },
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
  test: {
    include: ['src/**/*.browser.tsx'],
    setupFiles: ['test/setup-locale.ts', 'test/setup-paper-ink.ts', 'test/setup-stage-styles.ts'],
    browser: {
      enabled: true,
      api: { host: '127.0.0.1', port: browserApiPort },
      provider: playwright({ ...(executablePath ? { launchOptions: { executablePath } } : {}), contextOptions: { locale: browserLocale } }),
      instances: [{ browser: 'chromium' }],
      headless: true,
      fileParallelism: false,
    },
  },
})
