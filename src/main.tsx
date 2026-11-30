import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowLeft, ArrowRight, Check, ChevronDown, CircleHelp, Copy, FileText, Headphones, Languages,
  Link2, LogOut, Mic, MicOff, Pencil, Plus, Presentation, QrCode, Radio, Users, Volume2, VolumeX, X,
} from 'lucide-react'
import { MeetingAudio } from './audio'
import { DocumentViewer, FileSymbol } from './document'
import { Transcripts } from './transcripts'
import { api, keyOf, languageName, receiveLanguageOptions, sessionStorageKey, spokenLanguageOptions, useMeeting, type Caption, type Mode, type Page, type Session, type SharedFile } from './meeting'
import './style.css'

type Health = { mode: Mode; hostCodeRequired: boolean; hostRemembered?: boolean }
const enterCode = (code: string) => code.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8)

function getInitialSession(): Session | null {
  try {
    const session = JSON.parse(sessionStorage.getItem(sessionStorageKey) ?? 'null') as Session | null
    const invite = enterCode(new URLSearchParams(location.search).get('join') ?? '')
    return session?.token && session.code && (!invite || invite === session.code) ? session : null
  } catch { return null }
}

function Brand() {
  return <div className="brand">
    <img className="brand-icon" src="/sitelingo-mark.png" alt="" />
    <div className="brand-copy">
      <span className="brand-name">Site<span>Lingo</span></span>
      <span className="brand-tagline" lang="en">One Meeting, Every Language.</span>
    </div>
  </div>
}

function CaptionMeta({ caption, selfId }: { caption: Caption; selfId?: string }) {
  const own = caption.speakerId === selfId
  return <div className="caption-meta"><strong>{caption.name}{own && ' (나)'}</strong><span>{caption.source ? '원문' : '번역'}</span></div>
}

function App() {
  const [audio] = useState(() => new MeetingAudio())
  const [session, setSession] = useState<Session | null>(getInitialSession)
  const [exitMessage, setExitMessage] = useState('')
  function joined(next: Session) {
    sessionStorage.setItem(sessionStorageKey, JSON.stringify(next))
    history.replaceState(null, '', location.pathname + '?join=' + next.code)
    setExitMessage('')
    setSession(next)
  }
  function exit(message?: string) {
    sessionStorage.removeItem(sessionStorageKey)
    history.replaceState(null, '', location.pathname)
    setExitMessage(message ?? '')
    setSession(null)
  }
  if (location.pathname === '/transcripts') return <Transcripts brand={<Brand />} />
  return session ? <Room key={session.token} session={session} audio={audio} onExit={exit} />
    : <Lobby onJoin={joined} exitMessage={exitMessage} audio={audio} />
}

function Lobby({ onJoin, exitMessage, audio }: { onJoin: (session: Session) => void; exitMessage: string; audio: MeetingAudio }) {
  const invite = enterCode(new URLSearchParams(location.search).get('join') ?? '')
  const [choice, setChoice] = useState<'join' | 'room'>(invite ? 'join' : 'room')
  const [name, setName] = useState('')
  const [title, setTitle] = useState('')
  const [code, setCode] = useState(invite)
  const [spoken, setSpoken] = useState('ko')
  const [receive, setReceive] = useState('ko')
  const [hostCode, setHostCode] = useState('')
  const [health, setHealth] = useState<Health>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    api<Health>('health').then(setHealth).catch(() => setError('회의 서버에 연결할 수 없습니다.'))
  }, [])

  async function forgetHost() {
    setPending(true)
    setError('')
    try {
      await api('host/remember', { method: 'DELETE' })
      setHealth((current) => current && { ...current, hostRemembered: false })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '저장된 인증을 지우지 못했습니다.')
    } finally { setPending(false) }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setPending(true)
    setError('')
    void audio.activate().catch(() => {})
    try {
      const session = await api<Session>(choice, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, code, spoken, receive, ...(choice === 'room' && { hostCode, title: title.trim() }) }),
      })
      onJoin(session)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '회의에 입장하지 못했습니다.')
      if (choice === 'room' && health?.hostRemembered) void api<Health>('health').then(setHealth).catch(() => {})
      setPending(false)
    }
  }

  return (
    <div className="app">
      <header className="topbar"><div className="header-inner"><Brand /><span className="server-badge">
        <i className={health ? 'status-dot connected' : 'status-dot'} /> {health ? '회의 서버 연결됨' : '회의 서버 확인 중'}
      </span></div></header>
      <main className="lobby">
        <section className="intro">
          <div className="intro-lines" aria-hidden><div /><div /><div /><div /><div /><div /><div /><div /><div /><div /><div /></div>
          <h1>다국어 회의</h1>
          <p>각자 편한 언어로 이야기하고, 같은 도면을 보며 표시를 공유하세요.</p>
          <div className="intro-features">
            <span><Languages /> 실시간 통역</span><span><FileText /> 자료 공유</span><span><Pencil /> 연필 표시</span>
          </div>
          <a className="button secondary small transcript-link" href="/transcripts"><FileText /> 전사록 <ArrowRight /></a>
        </section>
        <section className="join-card" aria-label="회의 시작">
          <div className="segmented" role="group" aria-label="회의 시작 방식">
            <button type="button" aria-pressed={choice === 'room'} onClick={() => { setChoice('room'); setError('') }}><Plus /> 회의 만들기</button>
            <button type="button" aria-pressed={choice === 'join'} onClick={() => { setChoice('join'); setError('') }}><Link2 /> 코드로 참가</button>
          </div>
          <form className="join-form" onSubmit={submit}>
            <label>표시 이름<input value={name} onChange={(event) => setName(event.target.value)} maxLength={40} placeholder="회의에서 사용할 이름" required /></label>
            {choice === 'join' && <label>참가 코드<input className="code-field" value={code} onChange={(event) => setCode(enterCode(event.target.value))}
              minLength={8} maxLength={8} autoCapitalize="characters" autoComplete="off" placeholder="8자리 참가 코드" required /></label>}
            {choice === 'room' && health?.hostCodeRequired && (health.hostRemembered ? <div className="remembered-host">
              <span><Check /> 주최자 인증 저장됨</span><button className="button small subtle" type="button" disabled={pending} onClick={() => void forgetHost()}>저장 해제</button>
            </div> : <label>주최자 코드<input type="password" value={hostCode} onChange={(event) => setHostCode(event.target.value)} autoComplete="off" required /></label>)}
            <div className="language-settings">
              <label>말할 언어<select value={spoken} onChange={(event) => setSpoken(event.target.value)}>
                {spokenLanguageOptions.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
              </select></label>
              <label>받을 언어<select value={receive} onChange={(event) => setReceive(event.target.value)}>
                {receiveLanguageOptions.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
              </select></label>
            </div>
            {choice === 'room' && <label>회의 제목<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={80}
              placeholder="예: 주간 현장회의" required /></label>}
            {(error || exitMessage) && <p className={error ? 'inline-error' : 'soft-notice'} role="status">{error || exitMessage}</p>}
            <button className="button primary wide" disabled={pending || !health}>{pending ? '연결 중…' : choice === 'room' ? '회의 만들기' : '회의 참가'} <ArrowRight /></button>
          </form>
        </section>
      </main>
    </div>
  )
}

function Room({ session, onExit, audio }: { session: Session; onExit: (message?: string) => void; audio: MeetingAudio }) {
  const meeting = useMeeting(session, audio, onExit)
  const [openPage, setOpenPage] = useState<Page | null>(null)
  const [inviting, setInviting] = useState(false)
  const [muted, setMuted] = useState(false)
  const [micSettings, setMicSettings] = useState<MediaTrackSettings | null>(null)
  const [uploading, setUploading] = useState(false)
  const [tab, setTab] = useState<'captions' | 'document' | 'people'>('captions')
  const [confirmClose, setConfirmClose] = useState(false)
  const uploadInput = useRef<HTMLInputElement>(null)
  const captionsPane = useRef<HTMLDivElement>(null)
  const followsCaptions = useRef(true)
  const previewText = useRef<HTMLParagraphElement>(null)
  const latest = useRef(meeting)
  latest.current = meeting
  const online = meeting.connection === 'online'
  const self = meeting.self
  const currentSpeaker = online ? meeting.floor : null
  const speakerName = currentSpeaker?.name ?? meeting.people.find((person) => person.id === currentSpeaker?.speakerId)?.name
  const speaking = Boolean(currentSpeaker && currentSpeaker.speakerId === self?.id)
  const starting = meeting.floorAction === 'starting'
  const stopping = meeting.floorAction === 'stopping'
  const file = meeting.files.find((item) => item.id === openPage?.fileId)
  const documentCaption = tab === 'document' ? (currentSpeaker
    ? meeting.captions.find((caption) => caption.id === currentSpeaker.id)
    : meeting.captions.at(-1)) : undefined
  const presentation = meeting.presentation
  const viewingPresentation = Boolean(openPage && presentation && keyOf(openPage) === keyOf(presentation))

  useEffect(() => { if (presentation) setOpenPage(presentation) }, [presentation])
  useLayoutEffect(() => {
    const pane = captionsPane.current
    if (tab === 'captions' && pane && followsCaptions.current) pane.scrollTop = pane.scrollHeight
  }, [tab, meeting.captions])
  useLayoutEffect(() => {
    const preview = previewText.current
    if (preview) preview.scrollTop = preview.scrollHeight
  }, [tab, documentCaption?.id, documentCaption?.text])
  useEffect(() => () => audio.close(), [audio])

  async function prepareMic() {
    try {
      const settings = await audio.prepareMic()
      setMicSettings(settings)
      return true
    } catch (reason) {
      latest.current.setNotice(reason instanceof Error && reason.name !== 'NotAllowedError'
        ? reason.message : '마이크 권한을 확인하세요. 자막과 다른 참가자의 음성은 들을 수 있습니다.')
      return false
    }
  }

  const toggleSpeaking = () => void latest.current.toggleFloor(prepareMic)

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable],button,a,[role=button],summary,dialog')) return
      event.preventDefault()
      toggleSpeaking()
    }
    const release = () => void latest.current.releaseFloor(true)
    const hidden = () => { if (document.hidden) release() }
    window.addEventListener('keydown', down)
    window.addEventListener('pagehide', release)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('pagehide', release)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [])

  async function addFile(selected?: File) {
    if (!selected) return
    if (selected.size > 20 * 1024 * 1024) {
      meeting.setNotice('파일당 20MB까지 올릴 수 있습니다.')
      return
    }
    setUploading(true)
    try {
      const newFile = await api<SharedFile>('files', {
        method: 'POST', headers: { Authorization: 'Bearer ' + session.token, 'X-File-Name': encodeURIComponent(selected.name) },
        body: selected,
      })
      setOpenPage({ fileId: newFile.id, page: 1 })
      setTab('document')
    } catch (error) {
      meeting.setNotice(error instanceof Error ? error.message : '파일을 올리지 못했습니다.')
    } finally {
      setUploading(false)
    }
  }

  function activateAudio() {
    void audio.playTest().then(() => meeting.setNotice('')).catch(() => meeting.setNotice('음성을 활성화하지 못했습니다. 다시 눌러주세요.'))
  }

  const status = online ? '연결됨' : meeting.connection === 'offline' ? '재연결 중' : '연결 중'
  const modeLabel = meeting.mode === 'mock' ? '모의 통역 모드' : meeting.mode === 'off' ? '통역 API 키 미설정' : ''
  const mySwitch = micSettings ? <span className="mic-settings">에코 제거 {micSettings.echoCancellation === true ? '켜짐' : micSettings.echoCancellation === false ? '꺼짐' : '확인 불가'} · 소음 억제 {micSettings.noiseSuppression === true ? '켜짐' : micSettings.noiseSuppression === false ? '꺼짐' : '확인 불가'}</span> : null

  return (
    <div className={'app room' + (documentCaption ? ' with-document-caption' : '')}>
      <header className="topbar">
        <div className="header-inner">
          <Brand />
          <div className="room-indicator"><span className={'status-dot ' + (online ? 'connected' : '')} /> {status} <span className="desktop-only">· {session.code}</span></div>
          <div className="top-actions">
            <button className="button secondary small" onClick={() => setInviting(true)}><QrCode /> <span>초대</span></button>
            <button className="icon-button" aria-label="나가기" title="나가기" onClick={() => self?.host ? setConfirmClose(true) : onExit()}><LogOut /></button>
          </div>
        </div>
      </header>
      <main className="room-main">
        <div className="room-heading">
          <div><h1>{meeting.title || '회의실'}</h1><p className="room-sub"><Headphones /> {self ? languageName(self.receive) + ' 수신' : '회의 정보를 불러오는 중'} <span>·</span> <Users /> {meeting.people.filter((person) => person.online).length}명 연결</p></div>
          <button className="button secondary small" onClick={activateAudio}><Volume2 /> 음성 테스트</button>
        </div>
        {online && modeLabel && <p className="mode-status" role="status"><CircleHelp /> {modeLabel}</p>}
        {meeting.title && <p className="transcript-recording"><FileText /> 이 회의의 원문 자막은 종료 후 전사록으로 저장됩니다.</p>}
        {mySwitch && <p className="room-mic-settings" role="status">{mySwitch}</p>}
        {meeting.notice && <p className="inline-error" role="alert">{meeting.notice}<button className="icon-button" aria-label="안내 닫기" onClick={() => meeting.setNotice('')}><X /></button></p>}
        <div className="room-tabs segmented" role="group" aria-label="회의 패널">
          <button aria-pressed={tab === 'captions'} onClick={() => setTab('captions')}><Languages /> 자막</button>
          <button aria-pressed={tab === 'document'} onClick={() => setTab('document')}><FileText /> 자료</button>
          <button aria-pressed={tab === 'people'} onClick={() => setTab('people')}><Users /> 참가자</button>
        </div>
        <div>
          <section className="panel captions-panel" aria-label="회의 자막" hidden={tab !== 'captions'}>
            <div className="panel-heading"><h2><Languages /> 실시간 자막</h2>{self && <span className="caption-language">{languageName(self.receive)}</span>}</div>
            <div className="captions" ref={captionsPane} role="log" aria-label="실시간 자막 목록" onScroll={({ currentTarget }) => {
              followsCaptions.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 48
            }}>
              {meeting.captions.length === 0 && <p className="empty-message">발언이 시작되면 자막이 실시간으로 표시됩니다.</p>}
              {meeting.captions.map((caption) => <article className="caption" key={caption.id} data-turn={caption.id}>
                <CaptionMeta caption={caption} selfId={self?.id} /><p dir="auto">{caption.text}</p>
              </article>)}
            </div>
            {meeting.timings.length > 0 && <details className="timings"><summary>최근 통역 지연 <ChevronDown /></summary>
              <p>서버가 첫 발화를 감지했다고 알린 시점부터의 참고값입니다.</p>
              <ul>{meeting.timings.slice(-10).map((item) => <li key={item.id}>{item.id.slice(0, 6)} · 자막 {item.firstCaption ?? '—'} ms · 음성 {item.firstAudio ?? '—'} ms</li>)}</ul>
            </details>}
          </section>
          <section className="panel document-panel" aria-label="공유 자료" hidden={tab !== 'document'}>
            <div className="panel-heading">
              <h2><FileText /> {file?.name ?? '공유 자료'}</h2>
              <button className="button small secondary" disabled={uploading || !online} onClick={() => uploadInput.current?.click()}><Plus /> {uploading ? '올리는 중…' : '자료 추가'}</button>
              <input type="file" ref={uploadInput} className="file-input" aria-label="공유 자료 올리기" accept=".pdf,.jpg,.jpeg,.png" onChange={(event) => {
                void addFile(event.target.files?.[0])
                event.target.value = ''
              }} />
            </div>
            {meeting.files.length > 0 && <div className="file-list" aria-label="공유 자료 목록">{meeting.files.map((item) => (
              <button key={item.id} className={'file-option ' + (file?.id === item.id ? 'active' : '')} onClick={() => setOpenPage({ fileId: item.id, page: 1 })} aria-pressed={file?.id === item.id}>
                <FileSymbol type={item.type} /><span title={item.name}>{item.name}</span><small>{item.uploader}</small>
              </button>))}</div>}
            {presentation && !viewingPresentation && <button className="button small subtle back-to-presentation" onClick={() => setOpenPage(presentation)}><Presentation /> 발표 페이지로 복귀</button>}
            {file && openPage && self ? <DocumentViewer
              key={file.id} file={file} token={session.token} page={openPage.page} marks={meeting.marks.get(keyOf(openPage))}
              authorId={self.id} host={self.host} online={online} onPage={(page) => setOpenPage({ fileId: file.id, page })}
              onPresent={(page) => meeting.send({ type: 'present', ...page })} send={meeting.send} />
              : <div className="empty-doc"><div className="empty-icon"><FileText /></div><h3>자료를 공유해 보세요</h3><p>PDF, JPG, PNG · 파일당 최대 20MB</p></div>}
          </section>
          <section className="panel people-panel" aria-label="참가자" hidden={tab !== 'people'}>
            <div className="panel-heading"><h2><Users /> 참가자</h2></div>
            <ul className="people">{meeting.people.map((person) => <li key={person.id}>
              <span className="avatar">{person.name.slice(0, 1)}</span><div><strong>{person.name}{person.id === self?.id ? ' (나)' : ''}</strong><small>{languageName(person.spoken)} → {languageName(person.receive)}</small></div>
              {person.host && <span className="person-role">주최자</span>}
              <span title={person.online ? '연결됨' : '오프라인'} className={'status-dot ' + (person.online ? 'connected' : '')} />
            </li>)}</ul>
          </section>
        </div>
      </main>
      <footer className="audio-dock">
        <div className="dock-inner">
          {documentCaption && <section className="document-caption" aria-label="자료 보기 중 자막">
            <CaptionMeta caption={documentCaption} selfId={self?.id} />
            <p ref={previewText} tabIndex={0} dir="auto">{documentCaption.text}</p>
          </section>}
          <div className="dock-row">
            <div className="speaker-status" role="status"><span aria-hidden="true" className={'speaker-icon ' + (currentSpeaker ? 'on' : '')}><Radio /></span><div><small className="speaker-label">현재 발언자</small><strong data-testid="current-speaker" title={speakerName}>{speakerName ? speakerName + ' 발언 중' : currentSpeaker ? '발언 중' : '발언자 없음'}</strong></div></div>
            <button className={'button primary ptt ' + (speaking ? 'on' : '')} onClick={toggleSpeaking}
              onKeyDown={(event) => { if (event.repeat && event.key === 'Enter') event.preventDefault() }}
              disabled={!online || stopping} aria-pressed={speaking}><Mic /> {stopping ? '발언 종료 중…' : starting ? '발언 준비 중 · 취소' : speaking ? '발언 종료' : '발언 시작'}</button>
            <div className="dock-actions">
              <button className="icon-button" title="마이크 확인" aria-label="마이크 확인" onClick={() => void prepareMic()}>{micSettings ? <Mic /> : <MicOff />}</button>
              <button className="icon-button" title={muted ? '음소거 해제' : '번역 음소거'} aria-label={muted ? '음소거 해제' : '번역 음소거'} onClick={() => {
                setMuted(!muted)
                audio.setMuted(!muted)
                if (muted) void audio.activate().catch(() => {})
              }}>{muted ? <VolumeX /> : <Volume2 />}</button>
            </div>
          </div>
        </div>
      </footer>
      {inviting && <Invite code={session.code} close={() => setInviting(false)} />}
      {confirmClose && <Modal close={() => setConfirmClose(false)} label="회의 나가기">
        <h2>회의 나가기</h2><p>회의를 종료하면 참가자의 연결이 끊기고 공유 자료와 표시가 지워집니다.</p>
        <div className="modal-actions">
          <button className="button secondary small" onClick={() => onExit()}>나만 나가기</button>
          <button className="button primary small" disabled={!online} onClick={() => { meeting.send({ type: 'room:close' }); setConfirmClose(false) }}>모두의 회의 종료</button>
        </div>
      </Modal>}
    </div>
  )
}

function Modal({ label, close, children }: { label: string; close: () => void; children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal() }, [])
  return <dialog ref={dialog} className="modal" aria-label={label} onCancel={close} onClick={(event) => { if (event.target === event.currentTarget) close() }}>
    <div className="modal-content"><button className="icon-button modal-close" aria-label="닫기" onClick={close}><X /></button>{children}</div>
  </dialog>
}

function Invite({ code, close }: { code: string; close: () => void }) {
  const url = new URL(location.pathname, location.origin)
  url.searchParams.set('join', code)
  const [image, setImage] = useState('')
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState(false)
  useEffect(() => {
    let active = true
    import('qrcode').then((qr) => qr.toDataURL(url.toString(), { width: 232, margin: 3, errorCorrectionLevel: 'M' }))
      .then((value) => { if (active) setImage(value) }).catch(() => {})
    return () => { active = false }
  }, [code])
  return <Modal label="회의 초대" close={close}>
    <button className="button small subtle modal-back" onClick={close}><ArrowLeft /> 회의실</button>
    <h2>회의 초대</h2>
    {image && <img className="qr" src={image} alt="회의 참가 QR 코드" />}
    <p className="invite-code" aria-label="참가 코드">{code}</p>
    <label className="invite-link">참가 링크<input value={url.toString()} readOnly onFocus={(event) => event.target.select()} /></label>
    <button className="button primary wide" onClick={() => {
      navigator.clipboard.writeText(url.toString()).then(() => {
        setCopied(true)
        setCopyError(false)
      }).catch(() => setCopyError(true))
    }}>{copied ? <Check /> : <Copy />} {copied ? '복사됨' : '참가 링크 복사'}</button>
    {copyError && <p className="inline-error">위 링크를 선택해 복사하세요.</p>}
  </Modal>
}

createRoot(document.getElementById('root')!).render(<App />)
