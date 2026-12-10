// 设置页“对话”那一组：回合进行中发消息方式与 Antigravity 思考展示方式。
// 都记在界面本地、全局一份，改了当场生效。
import { useT } from '../app/appearance.ts'
import { InfoTip } from '../app/InfoTip.tsx'
import { setSendMode, useSendMode } from '../composer/send-mode.ts'
import { SEND_MODES } from '../composer/send-mode-logic.ts'
import { setAgyThoughtAsProse, useAgyThoughtAsProse } from '../transcript/thought-prose.ts'
import { Choice, Row } from './Look.tsx'

export function ChatSection() {
  const t = useT()
  const mode = useSendMode()
  const thoughtAsProse = useAgyThoughtAsProse()
  return (
    <section className="set-block">
      <div className="set-rows">
        <Row title={t('settings.chat.sendMode')} help={t('settings.chat.sendMode.note')}>
          <Choice
            name="sendMode"
            value={mode}
            options={SEND_MODES}
            label={(option) => t(`settings.chat.mode.${option}`)}
            onPick={setSendMode}
          />
        </Row>
        <div className="set-row">
          <div className="set-switch-text">
            <span className="set-name">
              <label htmlFor="set-agy-thought-prose">{t('settings.chat.agyThoughtAsProse')}</label>
              <InfoTip
                text={t('settings.chat.agyThoughtAsProse.note')}
                label={t('settings.chat.agyThoughtAsProse')}
              />
            </span>
          </div>
          <button
            id="set-agy-thought-prose"
            type="button"
            role="switch"
            className="switch"
            data-act="agy-thought-prose"
            aria-checked={thoughtAsProse}
            onClick={() => setAgyThoughtAsProse(!thoughtAsProse)}
          >
            <i />
          </button>
        </div>
      </div>
    </section>
  )
}
