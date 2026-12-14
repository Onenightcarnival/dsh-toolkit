/** File differences of one change record, read on demand. */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { EvolveApi, FileDiff } from './api.ts'
import { hunks, lineDiff } from './diff.ts'
import type { Translate } from './locales.ts'

export interface DiffProps {
  readonly record: string
  readonly t: Translate
  readonly api: Pick<EvolveApi, 'diff'>
}

const SIGN = { same: ' ', added: '+', removed: '-' } as const
const CHANGE_TONES = { added: 'success', removed: 'danger', modified: 'neutral' } as const

function FileBody({ file, t }: { file: FileDiff; t: Translate }): ReactElement {
  if (file.before === undefined && file.after === undefined) return <p className="dsh-evolve-sub">{t('diff.opaque')}</p>
  const groups = hunks(lineDiff(file.before ?? '', file.after ?? ''))
  return (
    <div className="dsh-evolve-hunks">
      {groups.map((group, index) => (
        <pre key={index} className="dsh-evolve-hunk">
          {group.map((line, row) => <span key={row} data-line={line.type}>{`${SIGN[line.type]} ${line.text}\n`}</span>)}
        </pre>
      ))}
    </div>
  )
}

export function Diff({ record, t, api }: DiffProps): ReactElement {
  const [files, setFiles] = useState<FileDiff[]>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let active = true
    setFiles(undefined)
    setError(undefined)
    api.diff(record).then(
      (result) => { if (active) setFiles(result.files) },
      (reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)) },
    )
    return () => { active = false }
  }, [api, record])

  if (error !== undefined) return <p className="dsh-evolve-error">{t('load.failed', { detail: error })}</p>
  if (files === undefined) return <p className="dsh-evolve-sub">{t('loading')}</p>
  if (files.length === 0) return <p className="dsh-evolve-sub">{t('diff.same')}</p>
  return (
    <div className="dsh-evolve-diff">
      {files.map((file, index) => (
        <details key={file.path} className="dsh-evolve-file" open={index < 3}>
          <summary>
            <span className="dsh-evolve-path">{file.path}</span>
            <Tag tone={CHANGE_TONES[file.change]}>{t(`diff.${file.change}`)}</Tag>
          </summary>
          <FileBody file={file} t={t} />
        </details>
      ))}
    </div>
  )
}
