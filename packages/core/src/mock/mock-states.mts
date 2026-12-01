// 预览场景 states：把平常示例里不出现的提示与异常状态凑到一起，给界面打磨和截图用。
// 只改示例数据，不改模拟核心的行为；默认示例和测试不受影响。
import type { RemoteChromeStatus } from '../../../protocol/src/remote-chrome.mjs'
import type { AppView, SidebarView } from '../model.mjs'
import { sampleHarness } from './sample-harness.mjs'

const CHROME: RemoteChromeStatus = {
  condition: 'waiting',
  enabled: false,
  hostLabel: 'dev@build-01',
  storeUrl: 'https://chromewebstore.google.com/detail/litch/sample',
  prepareCommand:
    'litch chrome prepare --device build-01 --profile ~/.config/litch/chrome-build-01',
  enableCommand: 'litch chrome enable --device build-01',
  disableCommand: 'litch chrome disable --device build-01',
}

/** 设备层：build-01 上的设备 Chrome 等待连接，Pi 启动失败（设备页直接给重启入口） */
export function applyStateDevices(app: AppView): void {
  const build = app.devices.find((device) => device.id === 'build')
  if (!build) return
  build.remoteChrome = { ...CHROME }
  build.harnesses = build.harnesses.map((harness) =>
    harness.id === 'pi'
      ? sampleHarness('pi', {
          down: {
            kind: 'startFailed',
            reason: 'harness.startFailed',
            detail: {
              'zh-CN': '进程启动后 3 秒内退出（退出码 1）：找不到 ~/.pi/agent/models.json',
              en: 'Process exited within 3 seconds (code 1): ~/.pi/agent/models.json not found',
            },
          },
        })
      : harness,
  )
}

const HOUR = 60 * 60 * 1000

/**
 * 侧栏：本机多几个不在项目里的会话，添加项目时“最近的文件夹”能列出好几个；
 * 其中一个在工作树里、一个在临时目录里，候选里会被滤掉
 */
export function addStateSessions(
  sidebar: SidebarView | undefined,
  lang: 'zh-CN' | 'en',
  now: number,
): void {
  const sample = sidebar?.sessions.find((session) => session.id === 's9')
  if (!sidebar || !sample) return
  const zh = lang === 'zh-CN'
  const loose: [id: string, cwd: string, title: string, hoursAgo: number][] = [
    ['s9a', '/Users/dev/work/blog', zh ? '博客换主题' : 'Switch the blog theme', 2],
    [
      's9b',
      '/Users/dev/.codex-harness-adapter/worktrees/blog/fix-rss-1c2d3e',
      zh ? '修 RSS 输出' : 'Fix the RSS feed',
      4,
    ],
    ['s9c', '/Users/dev/work/dotfiles', zh ? '同步 zsh 配置' : 'Sync zsh config', 7],
    ['s9d', '/tmp/scratch-1f2e', zh ? '试一下正则' : 'Try a regex', 9],
    [
      's9e',
      '/Users/dev/code/infra-scripts',
      zh ? '清理旧的部署脚本' : 'Clean up deploy scripts',
      30,
    ],
    [
      's9f',
      '/Users/dev/code/recipes-app',
      zh ? '菜谱应用的登录页' : 'Recipes app sign-in page',
      50,
    ],
  ]
  for (const [id, cwd, title, hoursAgo] of loose) {
    sidebar.sessions.push({ ...sample, id, cwd, title, updatedAt: now - hoursAgo * HOUR })
  }
}
