// 加工作区、改工作区的名字和颜色。加的时候填目录（设备上的完整路径），也可以浏览设备上的目录（FolderPicker），
// 或者从最近用过的目录里挑（先列 5 个，点“更多”全列）；
// 目录定了就不改（照桌面端，要换目录另加一个）。名字不填就用目录的最后一段。
import type { WireColor, WorkspaceView } from '@litch/core'
import { useEffect, useState } from 'react'
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { reasonOf } from '../../../../../packages/ui/src/app/errors.ts'
import { splitPath } from '../../../../../packages/ui/src/app/path-display.ts'
import { useBusy, useChannel } from '../../shell/services'
import { useT } from '../../ui/i18n'
import { Button, Field } from '../../ui/kit/controls'
import { KeyboardFormScrollView } from '../../ui/kit/KeyboardForm'
import { ModalKeyboardArea } from '../../ui/kit/ModalKeyboardArea'
import { PathPicker } from '../../ui/PathPicker'
import { useTheme } from '../../ui/theme'

/** 候选目录一开始列几个 */
const RECENT_ROOTS = 5

const COLORS: WireColor[] = ['blue', 'orange', 'green', 'brown', 'slate', 'red', 'yellow', 'violet']

const baseOf = (path: string): string => {
  const trimmed = path.trim().replace(/[\\/]+$/, '')
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1)
}

export type WorkspaceEdit = { kind: 'add' } | { kind: 'edit'; workspace: WorkspaceView }

export function WorkspaceDialog({
  deviceId,
  edit,
  onClose,
  onOpen,
}: {
  deviceId: string
  /** null：不显示 */
  edit: WorkspaceEdit | null
  onClose(): void
  /** 目录已经在某个项目里时“转到项目”：把那个项目在列表里亮出来 */
  onOpen?(workspaceId: string): void
}) {
  const theme = useTheme()
  const { c } = theme
  const t = useT()
  const channel = useChannel()
  const [busy, run] = useBusy()
  const [name, setName] = useState('')
  const [root, setRoot] = useState('')
  const [color, setColor] = useState<WireColor | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [candidates, setCandidates] = useState<string[]>([])
  const [allRoots, setAllRoots] = useState(false)
  /** 填的目录已经是哪个项目的了（理过路径再比） */
  const [taken, setTaken] = useState<{ id: string; name: string } | null>(null)
  const adding = edit?.kind === 'add'
  const path = root.trim()

  useEffect(() => {
    if (!adding || !path) {
      setTaken(null)
      return
    }
    let live = true
    channel.command('workspace.existing', { deviceId, root: path }).then(
      ({ workspace }) => live && setTaken(workspace),
      () => live && setTaken(null),
    )
    return () => {
      live = false
    }
  }, [adding, path, channel, deviceId])

  useEffect(() => {
    setFailure(null)
    if (!edit) return
    if (edit.kind === 'edit') {
      setName(edit.workspace.name)
      setRoot(edit.workspace.roots[0] ?? '')
      setColor(edit.workspace.color)
      return
    }
    setName('')
    setRoot('')
    setColor(null)
    setCandidates([])
    setAllRoots(false)
    let live = true
    channel.command('workspace.candidates', { deviceId }).then(
      ({ roots }) => live && setCandidates(roots),
      () => {},
    )
    return () => {
      live = false
    }
  }, [edit, channel, deviceId])

  const submit = () => {
    if (!edit) return
    setFailure(null)
    const work: Promise<unknown> =
      edit.kind === 'add'
        ? channel.command('workspace.create', {
            deviceId,
            name: name.trim() || baseOf(root),
            root: root.trim(),
            color,
          })
        : channel.command('workspace.update', {
            deviceId,
            workspaceId: edit.workspace.id,
            name: name.trim() || edit.workspace.name,
            color,
          })
    run(work).then(onClose, (error: unknown) =>
      setFailure(t('session.failed', { reason: reasonOf(error, t) })),
    )
  }

  const swatch = (value: WireColor | null) => {
    const on = color === value
    return (
      <Pressable
        key={value ?? 'none'}
        accessibilityRole="radio"
        accessibilityState={{ selected: on }}
        accessibilityLabel={value ?? t('workspace.color.none')}
        testID={`workspace:color:${value ?? 'none'}`}
        onPress={() => setColor(value)}
        style={[
          styles.swatch,
          {
            borderColor: on ? c.line3 : c.line1,
            borderWidth: on ? 2 : 1,
            borderRadius: theme.radius.s,
            backgroundColor: value ? c.wire[value] : c.raised,
          },
        ]}
      >
        {value ? null : <Text style={{ color: c.ink3 }}>∅</Text>}
      </Pressable>
    )
  }

  return (
    <Modal visible={edit !== null} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} />
      <ModalKeyboardArea style={styles.center}>
        <View
          style={[
            styles.dialog,
            { backgroundColor: c.raised, borderColor: c.line3, borderRadius: theme.radius.l },
          ]}
        >
          <KeyboardFormScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.body}
          >
            <Text style={[styles.title, { color: c.ink }]}>
              {t(adding ? 'workspace.add.title' : 'workspace.edit.title')}
            </Text>
            {adding ? (
              <>
                <Field
                  label={t('workspace.root')}
                  value={root}
                  onChangeText={setRoot}
                  placeholder="/home/me/project"
                  testID="workspace:root"
                  style={{ fontFamily: theme.font.mono }}
                />
                <PathPicker deviceId={deviceId} value={root} kind="directory" onPick={setRoot} />
                {taken ? (
                  <View style={styles.taken} testID="workspace:taken">
                    <Text style={[styles.takenText, { color: c.wait }]}>
                      {t('workspace.root.taken', { name: taken.name })}
                    </Text>
                    {onOpen ? (
                      <Button
                        kind="plain"
                        label={t('workspace.root.open')}
                        testID="workspace:taken:open"
                        onPress={() => {
                          onOpen(taken.id)
                          onClose()
                        }}
                      />
                    ) : null}
                  </View>
                ) : null}
                {candidates.length > 0 ? (
                  <View style={styles.candidates} accessibilityLabel={t('workspace.root.recent')}>
                    {(allRoots ? candidates : candidates.slice(0, RECENT_ROOTS)).map((path) => {
                      const { name: folder, parent } = splitPath(path)
                      const on = path === root.trim()
                      return (
                        <Pressable
                          key={path}
                          accessibilityRole="button"
                          accessibilityLabel={path}
                          accessibilityState={{ selected: on }}
                          onPress={() => setRoot(path)}
                          style={({ pressed }) => [
                            styles.candidate,
                            {
                              borderColor: on ? c.line3 : c.line1,
                              backgroundColor: pressed ? c.press : c.panel,
                              borderRadius: theme.radius.m,
                            },
                          ]}
                        >
                          <Text numberOfLines={1} style={[styles.folder, { color: c.ink }]}>
                            {folder}
                          </Text>
                          <Text
                            numberOfLines={1}
                            ellipsizeMode="middle"
                            style={[styles.parent, { color: c.ink3, fontFamily: theme.font.mono }]}
                          >
                            {parent}
                          </Text>
                        </Pressable>
                      )
                    })}
                    {!allRoots && candidates.length > RECENT_ROOTS ? (
                      <Button
                        kind="quiet"
                        label={t('workspace.root.more', { n: candidates.length - RECENT_ROOTS })}
                        testID="workspace:roots:more"
                        onPress={() => setAllRoots(true)}
                      />
                    ) : null}
                  </View>
                ) : null}
              </>
            ) : (
              <Text style={[styles.label, { color: c.ink3 }]}>{t('workspace.root.fixed')}</Text>
            )}
            <Field
              label={t('workspace.name')}
              value={name}
              onChangeText={setName}
              placeholder={adding ? baseOf(root) : undefined}
              testID="workspace:name"
            />
            <Text style={[styles.label, { color: c.ink2 }]}>{t('workspace.color')}</Text>
            <View style={styles.swatches}>{[null, ...COLORS].map(swatch)}</View>
            {failure ? <Text style={{ color: c.err }}>{failure}</Text> : null}
            <View style={styles.buttons}>
              <Button kind="plain" label={t('workspace.cancel')} onPress={onClose} />
              <Button
                label={t(adding ? 'workspace.create' : 'workspace.save')}
                testID="workspace:ok"
                busy={busy}
                disabled={adding && (!path || taken !== null)}
                onPress={submit}
              />
            </View>
          </KeyboardFormScrollView>
        </View>
      </ModalKeyboardArea>
    </Modal>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', padding: 20 },
  scrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  dialog: { borderWidth: 1, maxHeight: '90%' },
  body: { padding: 20, gap: 14 },
  title: { fontSize: 17, fontWeight: '600' },
  label: { fontSize: 13, fontWeight: '500' },
  candidates: { gap: 6 },
  browse: { flexDirection: 'row' },
  candidate: { borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6, gap: 1 },
  folder: { fontSize: 14 },
  parent: { fontSize: 11 },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  swatch: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10 },
  taken: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 },
  takenText: { fontSize: 13, flexShrink: 1 },
})
