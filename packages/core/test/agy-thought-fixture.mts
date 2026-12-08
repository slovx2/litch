import type { Thread } from '../../protocol/src/index.mjs'

/** 模拟 ACP 回读的一轮：命令之间有两段思考，最后才有真正的回答。 */
export const agyThoughtThread = {
  id: 'agy:acp:preview',
  name: 'Antigravity · 过程说明',
  cwd: '/work/nebula',
  turns: [
    {
      id: 't',
      status: 'completed',
      startedAt: 1760000000,
      durationMs: 9000,
      items: [
        {
          id: 'u',
          type: 'userMessage',
          content: [{ type: 'text', text: '核对发布清单。' }],
        },
        ...[0, 1, 2].flatMap((index) => [
          {
            id: `cmd-${index}`,
            type: 'commandExecution',
            command: ['cat release-checklist.md', 'npm run check', 'git status --short'][index],
            cwd: '/work/nebula',
            status: 'completed',
            exitCode: 0,
          },
          ...(index < 2
            ? [
                {
                  id: `thought-${index}`,
                  type: 'reasoning',
                  summary: [
                    index === 0
                      ? '最初的清单漏了几项发布前的验证。我已对照发布文档，确认还有两项需要单独检查。\n\n接下来会运行类型检查，并核对构建产物是否齐全。'
                      : '类型检查已经通过。接下来会确认工作树里没有意外改动，再汇报检查结果。',
                  ],
                  content: [],
                },
              ]
            : []),
        ]),
        { id: 'a', type: 'agentMessage', text: '检查完成，可以准备发布。', phase: 'final_answer' },
      ],
    },
  ],
} as unknown as Thread
