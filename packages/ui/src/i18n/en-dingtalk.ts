import type { zhCNDingTalk } from './zh-CN-dingtalk.ts'

export const enDingTalk: Record<keyof typeof zhCNDingTalk, string> = {
  'dingtalk.title': 'DingTalk',
  'dingtalk.settings': 'Robot settings',
  'dingtalk.credentials': 'App credentials',
  'dingtalk.field.appKey': 'AppKey',
  'dingtalk.field.appSecret': 'AppSecret',
  'dingtalk.field.robotCode': 'RobotCode',
  'dingtalk.field.corpId': 'Organization ID',
  'dingtalk.field.ownerPrincipalId': 'Your employee userId',
  'dingtalk.allowOthers':
    'Allow other bound members and approved groups to use my personal assistant',
  'dingtalk.manager': 'Receiving manager',
  'dingtalk.credentialsNote':
    'Changing the app, organization, or manager requires binding members and approving groups again.',
  'dingtalk.enable': 'Enable',
  'dingtalk.disable': 'Disable',
  'dingtalk.save': 'Save',
  'dingtalk.remove': 'Revoke',
  'dingtalk.members': 'Bound members',
  'dingtalk.userId': 'Employee userId',
  'dingtalk.name': 'Display name',
  'dingtalk.bind': 'Bind member',
  'dingtalk.groups': 'Approved internal groups',
  'dingtalk.groupId': 'Internal conversation ID',
  'dingtalk.addGroup': 'Approve internal group',
  'dingtalk.internalOnly':
    'Approve only internal groups in this organization. The robot receives explicit mentions from bound members.',
  'dingtalk.mode': 'Reply policy',
  'dingtalk.mode.approval': 'Require approval',
  'dingtalk.mode.free': 'Allow direct replies',
  'dingtalk.coverage': 'Coverage and outages',
  'dingtalk.noHistory':
    'Receives bound direct messages and mentions in approved internal groups. Messages missed during outages are not recovered.',
  'dingtalk.openGap': 'Ongoing',
  'dingtalk.limited': 'Wake limit reached; messages are queued',
  'dingtalk.pendingCheck': 'Sends to verify: {n}',
  'dingtalk.failed':
    'Could not load or save DingTalk settings. Check the device connection, fields, and administrator permissions.',
  'dingtalk.status.disabled': 'Disabled',
  'dingtalk.status.connecting': 'Connecting',
  'dingtalk.status.online': 'Connected',
  'dingtalk.status.offline': 'Disconnected',
  'dingtalk.status.authentication': 'Authentication failed',
  'dingtalk.status.rateLimited': 'Connection rate limited',
  'manager.event.dingtalk': 'DingTalk messages',
  'feishu.review.decidedBy.dingtalk': 'in DingTalk',
}
