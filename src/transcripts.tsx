import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowDownToLine, ArrowLeft, FileText, Trash2 } from 'lucide-react'
import { api } from './meeting'

type Archive = { id: string; title: string; fileName: string; endedAt: number }
type ArchivePage = { items: Archive[]; cursor?: string }
const date = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short' })
const credentials = (hostCode: string, cursor?: string) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hostCode, cursor }),
})

export function Transcripts({ brand }: { brand: ReactNode }) {
  const password = useRef('')
  const preview = useRef<HTMLElement>(null)
  const [code, setCode] = useState('')
  const [archivePage, setArchivePage] = useState<ArchivePage | null>(null)
  const [opened, setOpened] = useState<{ record: Archive; text: string } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  useEffect(() => {
    if (opened && window.matchMedia('(max-width: 700px)').matches) preview.current?.scrollIntoView({ block: 'start' })
  }, [opened])

  function lock(message = '') {
    password.current = ''
    setCode('')
    setOpened(null)
    setArchivePage(null)
    setConfirmDelete(false)
    setStatus('')
    setError(message)
  }

  async function list(hostCode: string, cursor?: string) {
    setPending(true)
    setError('')
    setStatus('')
    try {
      const page = await api<ArchivePage>('transcripts', credentials(hostCode, cursor))
      password.current = hostCode
      setCode('')
      setArchivePage((previous) => cursor && previous ? { ...page, items: [...previous.items, ...page.items] } : page)
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '전사록 목록을 불러오지 못했습니다.'
      if (cursor) lock(message)
      else setError(message)
    } finally { setPending(false) }
  }

  async function read(record: Archive) {
    setPending(true)
    setError('')
    setStatus('')
    setConfirmDelete(false)
    try {
      const response = await fetch('/api/transcripts/' + encodeURIComponent(record.id), credentials(password.current))
      if (!response.ok) {
        const value = await response.json().catch(() => null)
        const message = value?.error ?? '전사록을 열지 못했습니다.'
        if (response.status === 403) lock(message)
        else setError(message)
        return
      }
      setOpened({ record, text: await response.text() })
    } catch { setError('전사록을 열지 못했습니다.') }
    finally { setPending(false) }
  }

  async function remove() {
    if (!opened || pending) return
    const { id } = opened.record
    setPending(true)
    setError('')
    try {
      const response = await fetch('/api/transcripts/' + encodeURIComponent(id), {
        ...credentials(password.current), method: 'DELETE',
      })
      if (!response.ok) {
        const value = await response.json().catch(() => null)
        const message = value?.error ?? '전사록을 삭제하지 못했습니다.'
        if (response.status === 403) lock(message)
        else setError(message)
        return
      }
      setArchivePage((page) => page && { ...page, items: page.items.filter((item) => item.id !== id) })
      setOpened(null)
      setConfirmDelete(false)
      setStatus('전사록을 삭제했습니다.')
    } catch { setError('전사록을 삭제하지 못했습니다.') }
    finally { setPending(false) }
  }

  function download() {
    if (!opened) return
    const url = URL.createObjectURL(new Blob([opened.text], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = opened.record.fileName
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <div className="app">
    <header className="topbar"><div className="header-inner">{brand}<a className="button secondary small" href="/"><ArrowLeft /> 첫 화면</a></div></header>
    <main className="archive-main">
      <div className="archive-heading"><h1>전사록</h1>{archivePage && <button className="button secondary small" onClick={() => lock()} disabled={pending}>잠그기</button>}</div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {status && <p className="soft-notice" role="status">{status}</p>}
      {!archivePage ? <form className="panel archive-unlock" onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        if (!pending) void list(code)
      }}>
        <label>주최자 코드<input type="password" value={code} onChange={(event) => setCode(event.target.value)} autoComplete="off" required /></label>
        <button className="button primary" disabled={pending}>{pending ? '확인 중…' : '전사록 열기'}</button>
      </form> : <div className="archive-grid">
        <section className="panel" aria-label="전사록 목록">
          <div className="panel-heading"><h2><FileText /> 회의 목록</h2></div>
          {archivePage.items.length === 0 ? <p className="archive-empty">{archivePage.cursor ? '이 페이지에 남은 전사록이 없습니다.' : '저장된 전사록이 없습니다.'}</p> :
            <ul className="archive-list">{archivePage.items.map((record) => <li key={record.id}>
              <button disabled={pending} aria-pressed={opened?.record.id === record.id} onClick={() => void read(record)}>
                <strong>{record.title}</strong><time dateTime={new Date(record.endedAt).toISOString()}>{date.format(record.endedAt)}</time>
              </button>
            </li>)}</ul>}
          {archivePage.cursor && <button className="button secondary small archive-more" disabled={pending} onClick={() => void list(password.current, archivePage.cursor)}>더 보기</button>}
        </section>
        {opened && <section className="panel" ref={preview} aria-label="전사록 내용">
          <div className="panel-heading archive-preview-heading">
            <h2>{opened.record.title}</h2>
            <div className="archive-actions">
              <button className="button primary small" onClick={download} disabled={pending}><ArrowDownToLine /> 다운로드</button>
              <button className="button secondary danger small" onClick={() => setConfirmDelete(true)} disabled={pending || confirmDelete}><Trash2 /> 삭제</button>
            </div>
          </div>
          {confirmDelete && <div className="archive-delete" role="group" aria-label="전사록 삭제 확인">
            <p>이 전사록을 영구적으로 삭제할까요?</p>
            <div className="archive-actions">
              <button className="button secondary small" autoFocus onClick={() => setConfirmDelete(false)} disabled={pending}>취소</button>
              <button className="button danger-filled small" onClick={() => void remove()} disabled={pending}>{pending ? '삭제 중…' : '전사록 삭제'}</button>
            </div>
          </div>}
          <pre className="archive-text" dir="auto" tabIndex={0}>{opened.text}</pre>
        </section>}
      </div>}
    </main>
  </div>
}
