// 经理夹具：行首“经理：<操作> <JSON 参数>”调用 litch_manager，结果加 MANAGER_HEARD 原样回显。
// 各操作（summary、get、add、update、verify、close、reopen、answer、reply、status 等）的说明前缀来自 client-tools-manager.mts。
// manager-open、manager-answers、manager-end 事件只回固定文字，不调工具；答复附本次决策编号。
// manager-rules 尚未进入 session-tree.mts 的契约，合入后在这里补充。

export const MANAGER_HEARD = '经理结果：'
export const MANAGER_OPENED = '经理已就绪，等待开始。'
export const MANAGER_ANSWERS_HEARD = '收到答复：'
export const MANAGER_ENDED = '经理已结束，未完成事项与决策保留在只读看板。'

export const MANAGER_SPACE = {
  namespace: 'litch_manager',
  marks: {
    chat_distill: "Record what the user said in this conversation into an issue's timeline",
    chat_skip: 'Mark user messages that need no record, with a short reason',
    chat_messages: 'List recent user messages in this manager conversation',
    issue_create: 'Create an issue (X-n) for one thing the user cares about.',
    issue_get: 'Read an issue: derived state and why, summary',
    issue_comment: 'Append a manager comment after reading issue_get;',
    issue_update: 'Update an issue with the current revision and a reason:',
    issue_close: 'End an issue as done or dropped with a reason.',
    issue_reopen: 'Reopen an ended issue with a reason.',
    issue_merge: 'Merge a duplicate issue (from) into another (into).',
    issue_move: 'Change which issue owns a decision, request, report, suggestion, todo or line.',
    issue_relate: 'Add or remove related issues of a decision, request, report, suggestion, line',
    todo_add: 'A todo is your internal step inside an issue;',
    todo_update: 'Edit, finish (state done) or drop (state dropped, reason required) a todo',
    report: 'Publish a longer update, release summary or limitations as a report',
    post_get: 'Read a decision, For you request, report or suggestion as a post,',
    post_reply: 'Respond on a post by updating its original content',
    relate: 'Attach source/related evidence links to an existing issue, decision, request',
    endorse:
      'Endorse a pending suggestion from your own workline subtree so it appears by default for the user.',
    dismiss: 'Dismiss a pending suggestion from your own workline subtree as manager-ignored.',
    reply: 'Reply to pending user follow-up questions on one decision.',
    summary: 'Read the board home page: situation, every open issue',
    board_list: 'List one page of board entries by kind and status.',
    get: 'Read one decision, For you request or todo with full fields and change history.',
    add: 'Add a decision or For you request under an issue (pass issue or newIssue);',
    update: 'Patch supplied fields and record why.',
    verify: 'Record that you checked the basis and it is still valid.',
    close: 'Close an open decision as expired/withdrawn.',
    reopen: 'Reopen a decision the user ignored, making it pending again.',
    answer:
      'Record or revise an answer the user already gave in conversation, as user-conversation.',
    status: 'Replace the current situation with Markdown sections summarizing material progress,',
  },
}

/** 只识别整条事件，避免引用或事件后面的用户指令被当作事件回合吞掉。 */
export function managerEventReply(said) {
  if (said.startsWith('用户正在重置经理会话。'))
    return { text: '交接摘要：核验重置能力，待验收工作线仍在看板，下一步先读取看板。' }
  if (said.startsWith('你接手了这个经理的工作。'))
    return { text: '已接手经理，交接摘要和看板可用。' }
  const event = said
    .trim()
    .match(
      /^<litch-session-event kind="(manager-open|manager-answers|manager-end)">([\s\S]*?)<\/litch-session-event>$/,
    )
  if (!event) return null
  if (event[1] === 'manager-open') return { text: MANAGER_OPENED }
  if (event[1] === 'manager-end') return { text: MANAGER_ENDED }
  // 编号来自协议渲染的答复列表，不扫描背景文字或 JSON 里引用的旧决策。
  const ids = [...event[2].matchAll(/^- (D-\d+) /gm)].map((match) => match[1])
  return { text: `${MANAGER_ANSWERS_HEARD}${ids.join('、')}` }
}
