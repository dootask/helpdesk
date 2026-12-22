import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

// 插件挂载在主程序的 /apps/helpdesk 前缀下，资源 URL 与路由都要带这个 base。
// 与 router.tsx 的 basepath、0.1.0/nginx.conf、0.1.0/config.yml 保持四处一致。
const config = defineConfig({
  base: '/apps/helpdesk/',
  resolve: { tsconfigPaths: true },
  plugins: [
    nitro({
      // 显式保持 Nitro 静态资源根路径为 '/'，对齐 0.1.0/nginx.conf 中
      // `/apps/helpdesk/assets/ -> http://helpdesk:3000/assets/` 的剥前缀转发。
      baseURL: '/',
      rollupConfig: { external: [/^@sentry\//] },
      experimental: { tasks: true },
      tasks: {
        'helpdesk:sla-scan': {
          handler: fileURLToPath(
            new URL('./src/tasks/sla-scan.ts', import.meta.url),
          ),
          description: '每分钟扫描工单 SLA 预警与超时并发送机器人告警',
        },
      },
      scheduledTasks: {
        '* * * * *': ['helpdesk:sla-scan'],
      },
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
})

export default config
