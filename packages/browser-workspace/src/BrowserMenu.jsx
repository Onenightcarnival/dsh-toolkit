import { useState } from 'react'
import {
  IconAgentPresetOutlineRegular,
  IconClockOutlineRegular,
  IconCopyOutlineRegular,
  IconDownloadOutlineRegular,
  IconListPenOutlineRegular,
  IconSearchOutlineRegular,
  IconSettingsOutlineRegular,
  IconChevronRightOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'

export const sizes = {
  phone: [390, 844],
  tablet: [768, 1024],
  desktop: [1280, 800],
}
export const levels = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500]

export function BrowserMenu({ t, disabled, agent, copied, zoom, changeZoom, device, setDevice, run }) {
  const [expanded, setExpanded] = useState(false)
  const item = (name, icon, shortcut, unavailable = disabled) => (
    <button type="button" aria-label={t(name)} disabled={unavailable} onClick={() => run(name)}>
      {icon || <span className="dsh-bw-indent" />}
      {t(name)}
      {shortcut && <kbd aria-hidden="true">{shortcut}</kbd>}
    </button>
  )
  return (
    <>
      {item('find', <IconSearchOutlineRegular size={15} />, 'Ctrl F')}
      {item('print', null, 'Ctrl P')}
      <div className="dsh-bw-zoom" role="group" aria-label={t('zoom')}>
        <span>{t('zoom')}</span>
        <button
          disabled={disabled || !!device || zoom === levels[0]}
          aria-label={t('zoomOut')}
          onClick={() => changeZoom(-1)}
        >
          −
        </button>
        <button
          disabled={disabled || !!device}
          title={t('resetZoom')}
          aria-label={t('resetZoom')}
          onClick={() => changeZoom(0)}
        >
          {zoom}%
        </button>
        <button
          disabled={disabled || !!device || zoom === levels.at(-1)}
          aria-label={t('zoomIn')}
          onClick={() => changeZoom(1)}
        >
          +
        </button>
      </div>
      <hr />
      <button
        className="dsh-bw-device-button"
        disabled={disabled}
        aria-expanded={expanded}
        aria-label={t('devices')}
        onClick={() => setExpanded(!expanded)}
      >
        <span className="dsh-bw-indent" />
        {t('devices')}
        <IconChevronRightOutlineRegular size={14} />
      </button>
      {expanded && (
        <div className="dsh-bw-devices">
          <button aria-pressed={!device} onClick={() => setDevice(null)}>
            {t('auto')}
          </button>
          {Object.entries(sizes).map(([name, [width, height]]) => (
            <button key={name} aria-pressed={device?.name === name} onClick={() => setDevice({ name, width, height })}>
              {t(name)}{' '}
              <kbd>
                {width} × {height}
              </kbd>
            </button>
          ))}
          {device && (
            <button onClick={() => setDevice({ ...device, width: device.height, height: device.width })}>
              {t('rotate')}
            </button>
          )}
        </div>
      )}
      {item('screenshot')}
      <hr />
      {item('downloads', <IconDownloadOutlineRegular size={15} />)}
      {item('history', <IconClockOutlineRegular size={15} />)}
      {item('settings', <IconSettingsOutlineRegular size={15} />)}
      <hr />
      {item('newTab')}
      {item('nextTab', null, 'Ctrl Tab')}
      <hr />
      {item(agent ? 'shared' : 'agent', <IconAgentPresetOutlineRegular size={15} />, null, disabled)}
      {item('paste', <IconListPenOutlineRegular size={15} />)}
      {item('localCopy', <IconCopyOutlineRegular size={15} />, null, !copied)}
    </>
  )
}
