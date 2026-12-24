import { type DirectoryView, joinPath } from '@litch/core'
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react'
import { useT } from '../app/appearance.ts'
import { whyNot } from '../app/errors.ts'
import { Close } from '../app/icons.tsx'
import { useServices } from '../app/services.tsx'
import { closeFile, type FileTarget, openFile, useTreeUi } from '../files/state.ts'
import { useEmbed } from './context.ts'

const FileBody = lazy(() =>
  import('../files/FileViewer.tsx').then(({ FileBody }) => ({ default: FileBody })),
)

export function Preview({ file, onClose }: { file: FileTarget; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const t = useT()
  const key = useId()
  const ui = useTreeUi(key)
  const tab = ui.tabs.find((entry) => entry.path === ui.active)
  useEffect(() => {
    dialog.current?.showModal()
    openFile(key, file.path, file)
    return () => closeFile(key, file.path)
  }, [file, key])
  return (
    <dialog ref={dialog} className="modal chat-preview" onClose={onClose} aria-label={file.path}>
      <div className="modal-head">
        <span className="ell grow">{file.path}</span>
        <button
          type="button"
          className="ibtn"
          aria-label={t('files.view.close', { name: file.path })}
          onClick={onClose}
        >
          <Close />
        </button>
      </div>
      <Suspense fallback={null}>
        {file.kind === 'directory' ? (
          <Directory file={file} key={file.path} />
        ) : tab ? (
          <FileBody
            key={tab.path}
            deviceId={file.deviceId}
            root={file.root}
            uiKey={key}
            tab={tab}
          />
        ) : null}
      </Suspense>
    </dialog>
  )
}

function Directory({ file }: { file: FileTarget }) {
  const { channel } = useServices()
  const embed = useEmbed()
  const t = useT()
  const [view, setView] = useState<DirectoryView>()
  const [error, setError] = useState<string>()
  const { deviceId, root, path } = file
  useEffect(() => {
    const controller = new AbortController()
    void channel
      .command('files.list', { deviceId, root, path }, { signal: controller.signal })
      .then(setView, (reason) => {
        if (!controller.signal.aborted) setError(whyNot(reason, t))
      })
    return () => controller.abort()
  }, [channel, deviceId, root, path, t])
  return (
    <div className="modal-body">
      {error ??
        (!view
          ? t('files.view.loading')
          : view.entries.length
            ? view.entries.map((entry) => (
                <div key={entry.name}>
                  <button
                    type="button"
                    className="mini"
                    onClick={() =>
                      embed?.openFile({
                        deviceId,
                        root,
                        workspaceId: file.workspaceId,
                        path: joinPath(path, entry.name),
                        kind: entry.kind === 'dir' ? 'directory' : 'file',
                      })
                    }
                  >
                    {entry.name}
                    {entry.kind === 'dir' ? '/' : ''}
                  </button>
                </div>
              ))
            : t('files.tree.empty'))}
    </div>
  )
}
