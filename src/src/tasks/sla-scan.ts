import { defineTask } from 'nitro/task'
import { runSlaScan } from '#/lib/notifications'

export default defineTask({
  meta: {
    name: 'helpdesk:sla-scan',
    description: '每分钟扫描处于待受理/处理中的工单 SLA 预警与超时并发送机器人告警',
  },
  async run() {
    const result = await runSlaScan()
    if (result.warnings > 0 || result.breaches > 0) {
      console.log('[helpdesk] sla-scan:', JSON.stringify(result))
    }
    return { result }
  },
})
