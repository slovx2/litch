import {
  type DeviceView,
  keys,
  managerAttentionCount,
  type SessionChildren,
  type SessionSummary,
} from '@litch/core'
import { useEffect, useRef, useState } from 'react'
import type { ManagerView } from '../../../core/src/model-manager.mts'
import type { Selection } from '../app/App.tsx'
import { type ManagersRoute, requestManagers } from '../app/actions.ts'
import { useT } from '../app/appearance.ts'
import { downHarness, wireStyle } from '../app/device.ts'
import { Close, Plus } from '../app/icons.tsx'
import { unreadInScope } from '../app/read.ts'
import { useKey, useServices } from '../app/services.tsx'
import { canMentionSession } from '../composer/drafts.ts'
import {
  executeManagerRowAction,
  renameManager,
  useCanMentionSession,
} from '../sidebar/manager-row-actions.ts'
import { RowMenu, type RowMenuHandle } from '../sidebar/RowMenu.tsx'
import { buildRowActions, contextMenuPoint } from '../sidebar/row-actions.ts'
import { managerActivityText } from './activity-text.ts'
import { ManagerForm } from './ManagerForm.tsx'
import { ManagerSpawnPage } from './ManagerSpawnPage.tsx'

function ManagerListRow({
  manager,
  device,
  onOpen,
}: {
  manager: ManagerView
  device: DeviceView | undefined
  onOpen(selection: Selection): void
}) {
  const t = useT()
  const { channel, replica } = useServices()
  const summary = useKey<SessionSummary>(keys.summary(manager.deviceId, manager.threadId))
  const kids = useKey<SessionChildren>(keys.children(manager.deviceId))
  const unread = useKey<string[]>(keys.catalogUnread(manager.deviceId)) ?? []
  const schedulable = useKey<boolean | null>(keys.tasksAvailable(manager.deviceId)) === true
  const menu = useRef<RowMenuHandle>(null)
  const field = useRef<HTMLInputElement>(null)
  const settled = useRef(true)
  const [naming, setNaming] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const editing = naming !== null
  useEffect(() => {
    if (!editing) return
    field.current?.focus()
    field.current?.select()
  }, [editing])
  const hasUnread = unreadInScope(unread, kids ?? {}, manager.threadId).length > 0
  const down = downHarness(device, manager.harness)
  const canQuote = useCanMentionSession(true, manager.deviceId, manager.threadId)
  const buildActions = (quoteAllowed: boolean) =>
    buildRowActions({
      role: 'manager',
      surface: 'manager-list',
      device,
      summary,
      manager,
      down: Boolean(down),
      can: null,
      hasUnread,
      schedulable,
      canQuote: quoteAllowed,
      t,
    })
  const actions = buildActions(canQuote)
  const resolveActions = () => buildActions(canMentionSession(manager.deviceId, manager.threadId))
  const commitRename = (commit: boolean) => {
    if (settled.current) return
    settled.current = true
    const next = (naming ?? '').trim()
    setNaming(null)
    if (!commit || !next) return
    setFailure(null)
    void renameManager({ channel, manager, t, onError: setFailure }, next)
  }
  const act = (id: string) => {
    setFailure(null)
    executeManagerRowAction(id, {
      channel,
      replica,
      manager,
      t,
      onStartRename: () => {
        settled.current = false
        setNaming(manager.name || t('manager.manager'))
      },
      onError: setFailure,
    })
  }
  return (
    <div className="mg-list-entry">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 右键出的菜单和行尾“更多”按钮是同一份，键盘走那个按钮 */}
      <div
        className="mg-list-row"
        data-manager-row={manager.id}
        onContextMenu={(event) => {
          if (
            naming !== null ||
            resolveActions().length === 0 ||
            (event.target as Element).closest('.pick-pop')
          )
            return
          event.preventDefault()
          const point = contextMenuPoint(event, event.currentTarget.getBoundingClientRect())
          menu.current?.openAt(point.x, point.y)
        }}
      >
        {naming !== null ? (
          <div className="mg-list-open editing">
            <input
              ref={field}
              className="ss-name"
              value={naming}
              aria-label={t('session.nameLabel')}
              onChange={(event) => setNaming(event.target.value)}
              onBlur={() => commitRename(true)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter') commitRename(true)
                else if (event.key === 'Escape') commitRename(false)
              }}
            />
          </div>
        ) : (
          <button
            type="button"
            className="mg-list-open"
            onClick={() =>
              onOpen({
                deviceId: manager.deviceId,
                sessionId: manager.threadId,
                managerId: manager.id,
              })
            }
          >
            <span className="grow">
              <b>{manager.name || t('manager.manager')}</b>
              <span className="dim">{manager.rules}</span>
              {manager.latestActivity ? (
                <small className="dim">{managerActivityText(manager.latestActivity.text, t)}</small>
              ) : null}
            </span>
            {manager.status === 'active' ? (
              <span className="dim">{t('manager.linesCount', { n: manager.runningLines })}</span>
            ) : manager.status === 'ending' ? (
              <span className="dim">{t('manager.ending')}</span>
            ) : null}
            {managerAttentionCount(manager) ? (
              <span
                className="pill wait"
                title={t('manager.pendingDetail', {
                  decisions: manager.pendingDecisions,
                  requests: manager.pendingRequests ?? 0,
                  suggestions: manager.pendingSuggestions ?? 0,
                })}
              >
                {t('manager.pending', {
                  n: managerAttentionCount(manager),
                })}
              </span>
            ) : null}
          </button>
        )}
        {naming === null && actions.length > 0 ? (
          <RowMenu
            handle={menu}
            label={t('session.menu')}
            actions={actions}
            resolveActions={resolveActions}
            onAction={act}
            className="row-more mg-list-more"
          />
        ) : null}
      </div>
      {failure ? <div className="row-err">{failure}</div> : null}
    </div>
  )
}

export function ManagersPage({
  initial,
  onRoute,
  managers,
  devices,
  available,
  onBack,
  onClose,
  onOpen,
}: {
  initial: ManagersRoute
  onRoute(route: ManagersRoute): void
  managers: ManagerView[]
  devices: DeviceView[]
  available: DeviceView[]
  onBack(): void
  onClose(): void
  onOpen(selection: Selection): void
}) {
  const t = useT()
  const route = initial
  const setRoute = onRoute
  if (route.view === 'spawn') {
    const target = managers.find(
      (entry) => entry.deviceId === route.deviceId && entry.id === route.managerId,
    )
    const targetDevice = devices.find((entry) => entry.id === route.deviceId)
    return (
      <ManagerSpawnPage
        key={`${route.deviceId}:${route.managerId}:${route.sessionId}`}
        deviceId={route.deviceId}
        managerId={route.managerId}
        sessionId={route.sessionId}
        manager={target}
        device={targetDevice}
        onBack={onBack}
        onClose={onClose}
        onSpawned={onOpen}
      />
    )
  }
  const row = (manager: ManagerView) => (
    <ManagerListRow
      key={manager.id}
      manager={manager}
      device={devices.find((entry) => entry.id === manager.deviceId)}
      onOpen={onOpen}
    />
  )
  return (
    <div className="arch-page" data-manager="list">
      <header className="arch-head">
        <div>
          <h1>{t(route.view === 'new' ? 'manager.new' : 'manager.all')}</h1>
        </div>
        {route.view === 'list' ? (
          <button type="button" className="btn" onClick={() => requestManagers({ view: 'new' })}>
            <Plus />
            {t('manager.new')}
          </button>
        ) : null}
        <button
          type="button"
          className="ibtn"
          aria-label={t('manager.close')}
          title={t('manager.close')}
          onClick={onClose}
        >
          <Close />
        </button>
      </header>
      <div className="arch-body">
        {route.view === 'new' ? (
          available.length ? (
            <ManagerForm
              devices={available}
              initial={route}
              onCancel={() => setRoute({ view: 'list' })}
              onCreated={onOpen}
            />
          ) : (
            <div className="mng-wrap">
              <p>{t('manager.noDevice')}</p>
              <button type="button" className="btn" onClick={() => setRoute({ view: 'list' })}>
                {t('manager.cancel')}
              </button>
            </div>
          )
        ) : (
          <div className="mng-wrap mg-list">
            {devices.map((device) => {
              const list = managers.filter(
                (manager) => manager.deviceId === device.id && manager.status !== 'ended',
              )
              return list.length ? (
                <section className="mng-sec" key={device.id}>
                  <h2 style={wireStyle(device.wire)}>
                    <i className="wire-sq" /> {t.text(device.name)}
                  </h2>
                  {list.map(row)}
                </section>
              ) : null
            })}
            {managers.some((manager) => manager.status === 'ended') ? (
              <section className="mng-sec">
                <h2>{t('manager.ended')}</h2>
                {devices.map((device) => {
                  const list = managers.filter(
                    (manager) => manager.deviceId === device.id && manager.status === 'ended',
                  )
                  return list.length ? (
                    <section key={device.id}>
                      <h3 style={wireStyle(device.wire)}>
                        <i className="wire-sq" /> {t.text(device.name)}
                      </h3>
                      {list.map(row)}
                    </section>
                  ) : null
                })}
              </section>
            ) : null}
            {!managers.length ? <p className="mg-empty">{t('manager.empty')}</p> : null}
          </div>
        )}
      </div>
    </div>
  )
}
