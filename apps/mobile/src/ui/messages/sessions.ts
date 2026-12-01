// 手机端自己的文案：会话列表线：会话列表、文件浏览、设置页。键加前缀 "sessions."，中英文各一份，键必须一致（en 的类型约束保证）。
// 桌面界面已有的句子（包括核心要说的话）直接用，不在这里重抄：见 src/ui/i18n.ts。
import type { Entry } from '../../../../../packages/ui/src/i18n/types.ts'

export const zhCN = {
  'sessions.new': '新会话',
  'sessions.newHere': '在这里新建会话',
  'sessions.more': '更多',
  'sessions.childrenActive': '{count} 个子会话有动态',
  'sessions.files': '浏览文件',
  'sessions.empty': '此设备暂无会话',
  'sessions.empty.note': '点击右上角的加号新建会话。',
  'sessions.banner': '{state}：{note}',
  'sessions.move.none': '没有其他可移入的项目',
  'sessions.files.title': '文件',
  'sessions.files.up': '上一层',
  'sessions.files.line': '第 {n} 行',
  'sessions.files.notFound': '没有这一行（文件共 {n} 行）',
  'sessions.settings.lang.system': '跟随系统',
  'sessions.settings.dev': '开发者',
  'sessions.settings.boot': '启动方式',
  'sessions.settings.boot.note': '切换后核心会重新启动，已连接的设备将断开。',
  'sessions.settings.boot.stored': '正式（已保存的设备）',
  'sessions.settings.boot.mock': '模拟核心',
  'sessions.settings.boot.fixture': '测试夹具',
  'sessions.settings.mode': '当前：{mode}',
  'sessions.settings.cards.count': '{on}/{n} 已开',
  'sessions.settings.cards.allOn': '全部开启',
  'sessions.settings.cards.allOff': '全部关闭',
  'sessions.settings.cards.note':
    '“全部开启”“全部关闭”统一设置这台设备的所有 harness，之后新安装的 harness 也沿用。',
  'sessions.settings.cards.help':
    '会话里的建议任务卡片和回合收尾。设置保存在设备上，对手机发起的会话和定时任务同样生效。',
} satisfies Record<`sessions.${string}`, Entry>

export const en: Record<keyof typeof zhCN, Entry> = {
  'sessions.new': 'New session',
  'sessions.newHere': 'New session here',
  'sessions.more': 'More',
  'sessions.childrenActive': '{count} child conversations have activity',
  'sessions.files': 'Browse files',
  'sessions.empty': 'No sessions on this device',
  'sessions.empty.note': 'Tap the plus button at the top right to start one.',
  'sessions.banner': '{state}: {note}',
  'sessions.move.none': 'No other project to move to',
  'sessions.files.title': 'Files',
  'sessions.files.up': 'Up one level',
  'sessions.files.line': 'Line {n}',
  'sessions.files.notFound': 'No such line (the file has {n} lines)',
  'sessions.settings.lang.system': 'Follow system',
  'sessions.settings.dev': 'Developer',
  'sessions.settings.boot': 'Startup',
  'sessions.settings.boot.note':
    'Changing this restarts the core. Connected devices will disconnect.',
  'sessions.settings.boot.stored': 'Normal (saved devices)',
  'sessions.settings.boot.mock': 'Mock core',
  'sessions.settings.boot.fixture': 'Test fixture',
  'sessions.settings.mode': 'Current: {mode}',
  'sessions.settings.cards.count': '{on}/{n} on',
  'sessions.settings.cards.allOn': 'Turn all on',
  'sessions.settings.cards.allOff': 'Turn all off',
  'sessions.settings.cards.note':
    'Turn all on and Turn all off set every harness on this device, including ones installed later.',
  'sessions.settings.cards.help':
    'Suggested-task cards and end-of-turn wrap-ups. Saved on the device, so they also apply to sessions started from this phone and to scheduled tasks.',
}
