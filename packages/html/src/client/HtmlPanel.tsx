/**
 * Side panel of the HTML editor: the tweak list for `:root` custom properties
 * and the inspector of the element selected in style mode. A control reports
 * every input as a preview and the browser's `change` event as a commit.
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { hexColor, isTweakValue, type TweakVariable } from './css-vars.ts'
import type { HtmlKey, Translate } from './locales.ts'
import { mergeStyle, styleValue } from './operations.ts'

/** The selected element as the inspector shows it. */
export interface InspectedElement {
  /** Node index. */
  readonly node: number
  readonly label: string
  readonly tag: string
  /** Saved `style` attribute value. */
  readonly style: string
  /** Computed values by property name. */
  readonly computed: Readonly<Record<string, string>>
  readonly canMoveUp: boolean
  readonly canMoveDown: boolean
  /** Whether the element can be removed and repeated. */
  readonly movable: boolean
  /** Alternative text of an `<img>`; undefined for other elements. */
  readonly alt?: string
}

/** Inspector callbacks. */
export interface InspectorActions {
  /** Show a style attribute value without saving it. */
  readonly previewStyle: (node: number, style: string) => void
  /** Save a style attribute value; empty removes the attribute. */
  readonly commitStyle: (node: number, style: string) => void
  readonly move: (direction: -1 | 1) => void
  readonly duplicate: () => void
  readonly remove: () => void
  readonly replaceImage: (file: File) => void
  readonly commitAlt: (value: string) => void
}

/** Panel props. */
export interface HtmlPanelProps {
  readonly t: Translate
  /** Tweak list; undefined hides the section. */
  readonly variables?: readonly TweakVariable[]
  readonly previewVariable: (name: string, value: string) => void
  readonly commitVariable: (variable: TweakVariable, value: string) => void
  /** Inspector section; undefined hides it, `element: undefined` shows the empty state. */
  readonly inspector?: { readonly element: InspectedElement | undefined } & InspectorActions
}

interface EntryProps {
  readonly type: 'text' | 'number' | 'color' | 'range'
  readonly value: string
  readonly label: string
  readonly onPreview: (value: string) => void
  readonly onCommit: (value: string) => void
  readonly className?: string
  readonly placeholder?: string
  readonly min?: number
  readonly max?: number
  readonly step?: number
}

/**
 * An input that keeps what is typed while focused and follows `value` otherwise.
 * @param props - input type, value, callbacks and range.
 * @returns the input.
 */
function Entry({ type, value, label, onPreview, onCommit, className, placeholder, min, max, step }: EntryProps): ReactElement {
  const ref = useRef<HTMLInputElement>(null)
  const [text, setText] = useState(value)
  const commit = useRef(onCommit)
  commit.current = onCommit
  useEffect(() => {
    if (document.activeElement !== ref.current) setText(value)
  }, [value])
  useEffect(() => {
    const input = ref.current
    if (input === null) return
    const onChange = (): void => { commit.current(input.value) }
    input.addEventListener('change', onChange)
    return () => { input.removeEventListener('change', onChange) }
  }, [])
  return (
    <input
      ref={ref}
      type={type}
      className={className ?? `dsh-html-input dsh-html-input-${type}`}
      aria-label={label}
      title={label}
      value={text}
      placeholder={placeholder}
      min={min}
      max={max}
      step={step}
      onChange={(event) => {
        setText(event.currentTarget.value)
        onPreview(event.currentTarget.value)
      }}
      onBlur={() => { setText(value) }}
    />
  )
}

function pixels(value: string | undefined): string {
  const amount = Number.parseFloat(value ?? '')
  return Number.isFinite(amount) ? String(Math.round(amount * 100) / 100) : ''
}

const WEIGHTS = ['300', '400', '500', '600', '700', '800']
const ALIGNMENTS = ['left', 'center', 'right', 'justify'] as const
const SIDES = ['top', 'right', 'bottom', 'left'] as const

function Inspector({ element, actions, t }: { element: InspectedElement; actions: InspectorActions; t: Translate }): ReactElement {
  const [draft, setDraft] = useState(element.style)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => { setDraft(element.style) }, [element.node, element.style])

  const current = (property: string): string | undefined => styleValue(draft, property)
  // The bridge reports the radius of one corner; the shorthand has no single computed value when corners differ.
  const computed = (property: string): string | undefined => element.computed[property === 'border-radius' ? 'border-top-left-radius' : property]
  const shown = (property: string): string | undefined => current(property) ?? computed(property)
  const preview = (property: string, value: string | null): string => {
    const next = mergeStyle(draft, { [property]: value })
    setDraft(next)
    actions.previewStyle(element.node, next)
    return next
  }
  const commit = (property: string, value: string | null): void => {
    const next = mergeStyle(draft, { [property]: value })
    setDraft(next)
    if (next !== element.style) actions.commitStyle(element.node, next)
  }
  const length = (property: string, label: string, className?: string): ReactElement => (
    <Entry
      type="number"
      label={label}
      className={className}
      value={pixels(shown(property))}
      min={property.startsWith('margin') ? undefined : 0}
      onPreview={(value) => { preview(property, value === '' ? null : `${value}px`) }}
      onCommit={(value) => { commit(property, value === '' ? null : `${value}px`) }}
    />
  )
  const color = (property: string, label: string): ReactElement => (
    <span className="dsh-html-color">
      <Entry
        type="color"
        label={label}
        value={hexColor(shown(property) ?? '') ?? '#000000'}
        onPreview={(value) => { preview(property, value) }}
        onCommit={(value) => { commit(property, value) }}
      />
      <code>{current(property) ?? hexColor(element.computed[property] ?? '') ?? '—'}</code>
      {current(property) !== undefined && (
        <button type="button" className="dsh-html-link" onClick={() => { commit(property, null) }}>{t('unset')}</button>
      )}
    </span>
  )
  const size = (property: string, label: string): ReactElement => (
    <Entry
      type="text"
      label={label}
      value={current(property) ?? ''}
      placeholder={pixels(element.computed[property])}
      onPreview={(value) => { if (value === '' || isTweakValue(value)) preview(property, value === '' ? null : value) }}
      onCommit={(value) => { if (value === '' || isTweakValue(value)) commit(property, value === '' ? null : value) }}
    />
  )
  const row = (key: HtmlKey, control: ReactNode): ReactElement => (
    <label className="dsh-html-row">
      <span className="dsh-html-row-name">{t(key)}</span>
      {control}
    </label>
  )
  const sides = (key: HtmlKey, prefix: string): ReactElement => (
    <div className="dsh-html-row">
      <span className="dsh-html-row-name">{t(key)}</span>
      <span className="dsh-html-sides">
        {SIDES.map(side => <span key={side}>{length(`${prefix}-${side}`, `${t(key)} ${t(`side.${side}`)}`)}</span>)}
      </span>
    </div>
  )
  const operation = (key: HtmlKey, glyph: string, enabled: boolean, run: () => void, danger = false): ReactElement => (
    <button type="button" className="dsh-html-op" data-danger={danger || undefined} aria-label={t(key)} title={t(key)} disabled={!enabled} onClick={run}>{glyph}</button>
  )
  const align = shown('text-align') ?? ''

  return (
    <section className="dsh-html-section" data-dsh-html-inspector={element.node}>
      <header className="dsh-html-section-head">
        <code className="dsh-html-section-title" title={element.label}>{element.label}</code>
        {operation('op.up', '↑', element.canMoveUp, () => { actions.move(-1) })}
        {operation('op.down', '↓', element.canMoveDown, () => { actions.move(1) })}
        {operation('op.duplicate', '⧉', element.movable, actions.duplicate)}
        {operation('op.remove', '✕', element.movable, actions.remove, true)}
      </header>
      {element.alt !== undefined && (
        <>
          <h4 className="dsh-html-group">{t('panel.image')}</h4>
          <div className="dsh-html-row">
            <button type="button" className="dsh-html-button" onClick={() => { file.current?.click() }}>{t('image.replace')}</button>
            <input
              ref={file}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml,image/x-icon,image/bmp"
              hidden
              onChange={(event) => {
                const chosen = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (chosen !== undefined) actions.replaceImage(chosen)
              }}
            />
          </div>
          {row('image.alt', <Entry type="text" label={t('image.alt')} value={element.alt} onPreview={() => {}} onCommit={actions.commitAlt} />)}
        </>
      )}
      <h4 className="dsh-html-group">{t('panel.text')}</h4>
      {row('color', color('color', t('color')))}
      {row('fontSize', length('font-size', t('fontSize')))}
      {row('fontWeight', (
        <select
          className="dsh-html-input"
          aria-label={t('fontWeight')}
          value={shown('font-weight') ?? ''}
          onChange={(event) => { commit('font-weight', event.currentTarget.value); actions.previewStyle(element.node, mergeStyle(draft, { 'font-weight': event.currentTarget.value })) }}
        >
          {[...new Set([shown('font-weight') ?? '400', ...WEIGHTS])].sort().map(weight => <option key={weight} value={weight}>{weight}</option>)}
        </select>
      ))}
      <div className="dsh-html-row">
        <span className="dsh-html-row-name">{t('align')}</span>
        <span className="dsh-html-segments">
          {ALIGNMENTS.map(value => (
            <button
              key={value}
              type="button"
              aria-pressed={align === value || (value === 'left' && align === 'start') || (value === 'right' && align === 'end')}
              onClick={() => {
                actions.previewStyle(element.node, mergeStyle(draft, { 'text-align': value }))
                commit('text-align', value)
              }}
            >
              {t(`align.${value}`)}
            </button>
          ))}
        </span>
      </div>
      <h4 className="dsh-html-group">{t('panel.box')}</h4>
      {row('background', color('background-color', t('background')))}
      {sides('padding', 'padding')}
      {sides('margin', 'margin')}
      {row('radius', length('border-radius', t('radius')))}
      {row('width', size('width', t('width')))}
      {row('height', size('height', t('height')))}
      {element.style !== '' && (
        <button type="button" className="dsh-html-link dsh-html-reset" onClick={() => { actions.previewStyle(element.node, ''); actions.commitStyle(element.node, '') }}>{t('reset')}</button>
      )}
    </section>
  )
}

/** Slider range of a numeric tweak: from zero (or the negative value) to a multiple of the value. */
function range(variable: TweakVariable): { min: number; max: number; step: number } {
  const amount = variable.amount ?? 0
  const fine = variable.unit === 'rem' || variable.unit === 'em' || variable.unit === 's' || !Number.isInteger(amount) || (variable.unit === undefined && Math.abs(amount) < 2)
  const floor = variable.unit === undefined ? 1 : variable.unit === 'px' ? 64 : variable.unit === '%' ? 100 : fine ? 4 : 48
  return { min: amount < 0 ? amount * 3 : 0, max: Math.max(floor, Math.abs(amount) * 3), step: fine ? 0.05 : 1 }
}

function Tweak({ variable, previewVariable, commitVariable }: Pick<HtmlPanelProps, 'previewVariable' | 'commitVariable'> & { variable: TweakVariable }): ReactElement {
  const [value, setValue] = useState(variable.value)
  useEffect(() => { setValue(variable.value) }, [variable.value])
  const preview = (next: string): void => {
    if (!isTweakValue(next)) return
    setValue(next)
    previewVariable(variable.name, next)
  }
  const commit = (next: string): void => {
    if (isTweakValue(next) && next !== variable.value) commitVariable(variable, next)
    else setValue(variable.value)
  }
  const unit = variable.unit ?? ''
  const amount = (text: string): string => String(Number.parseFloat(text) || 0)
  return (
    <div className="dsh-html-row" data-dsh-html-tweak={variable.name}>
      <code className="dsh-html-row-name" title={variable.name}>{variable.name.slice(2)}</code>
      {variable.kind === 'color' && (
        <span className="dsh-html-color">
          <Entry type="color" label={variable.name} value={hexColor(value) ?? '#000000'} onPreview={preview} onCommit={commit} />
          <code>{value}</code>
        </span>
      )}
      {(variable.kind === 'length' || variable.kind === 'number') && (
        <span className="dsh-html-slider">
          <Entry type="range" label={variable.name} value={amount(value)} {...range(variable)} onPreview={(next) => { preview(next + unit) }} onCommit={(next) => { commit(next + unit) }} />
          <Entry type="number" label={variable.name} value={amount(value)} step={range(variable).step} onPreview={(next) => { if (next !== '') preview(next + unit) }} onCommit={(next) => { commit(next === '' ? variable.value : next + unit) }} />
          {unit !== '' && <span className="dsh-html-unit">{unit}</span>}
        </span>
      )}
      {variable.kind === 'text' && <Entry type="text" label={variable.name} value={value} onPreview={preview} onCommit={commit} />}
    </div>
  )
}

/**
 * Render the tweak list and the inspector.
 * @param props - copy, sections and callbacks.
 * @returns the panel, or null when both sections are hidden.
 */
export function HtmlPanel({ t, variables, previewVariable, commitVariable, inspector }: HtmlPanelProps): ReactNode {
  if (variables === undefined && inspector === undefined) return null
  return (
    <aside className="dsh-html-panel" aria-label={t('tweaks')}>
      {inspector !== undefined && (inspector.element === undefined
        ? <p className="dsh-html-empty">{t('panel.none')}</p>
        : <Inspector element={inspector.element} actions={inspector} t={t} />)}
      {variables !== undefined && (
        <section className="dsh-html-section" data-dsh-html-tweaks="">
          <header className="dsh-html-section-head"><span className="dsh-html-section-title">{t('tweaks')}</span></header>
          {variables.length === 0
            ? <p className="dsh-html-empty">{t('tweaks.none')}</p>
            : variables.map(variable => <Tweak key={variable.name} variable={variable} previewVariable={previewVariable} commitVariable={commitVariable} />)}
        </section>
      )}
    </aside>
  )
}
