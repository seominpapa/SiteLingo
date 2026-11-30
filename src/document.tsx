import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { ArrowDownToLine, ChevronLeft, ChevronRight, Expand, File, Minus, Pencil, Plus, Presentation, RotateCcw, Trash2 } from 'lucide-react'
import type { Marks, Page, Point, SharedFile } from './meeting'

type Props = {
  file: SharedFile
  token: string
  page: number
  marks?: Marks
  authorId: string
  host: boolean
  online: boolean
  onPage: (next: number) => void
  onPresent: (page: Page) => void
  send: (message: object) => boolean
}

type ImageResource = { type: 'image'; url: string; width: number; height: number }
type PdfResource = { type: 'pdf'; pdf: import('pdfjs-dist').PDFDocumentProxy }
type Draft = { pointerId: number; id: string; points: Point[]; sent: number }

const penColors = ['#0070D5', '#BE4E04', '#087250', '#7C3AED', '#9E174C']

function penColor(id: string) {
  return penColors[Array.from(id).reduce((sum, character) => sum + character.charCodeAt(0), 0) % penColors.length]
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('이미지를 열 수 없습니다.'))
    image.src = url
  })
}

export function DocumentViewer({ file, token, page, marks, authorId, host, online, onPage, onPresent, send }: Props) {
  const [resource, setResource] = useState<ImageResource | PdfResource | null>(null)
  const [message, setMessage] = useState('')
  const [zoom, setZoom] = useState(1)
  const [ink, setInk] = useState(false)
  const [base, setBase] = useState({ width: 1, height: 1 })
  const [fitWidth, setFitWidth] = useState(620)
  const [renderedPage, setRenderedPage] = useState(0)
  const [local, setLocal] = useState<{ id: string; points: Point[] } | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const area = useRef<HTMLDivElement>(null)
  const draft = useRef<Draft | null>(null)
  const sendRef = useRef(send)
  sendRef.current = send
  const zoomedWidth = Math.max(1, Math.round(fitWidth * zoom))
  const zoomedHeight = Math.max(1, Math.round(zoomedWidth * base.height / base.width))
  const pages = resource?.type === 'pdf' ? resource.pdf.numPages : 1
  const generation = marks?.generation ?? 0
  const hasOwnStroke = marks?.strokes.some((stroke) => stroke.authorId === authorId && stroke.complete)
  const isLoaded = resource?.type === 'image' || !!resource && renderedPage === page

  useEffect(() => {
    const element = area.current
    if (!element) return
    const observer = new ResizeObserver(() => setFitWidth(Math.max(1, Math.min(900, element.clientWidth - 32))))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    let objectUrl: string | undefined
    let task: import('pdfjs-dist').PDFDocumentLoadingTask | undefined
    setResource(null)
    setMessage('')
    setZoom(1)
    setRenderedPage(0)
    async function load() {
      try {
        const response = await fetch('/api/files/' + file.id, { headers: { Authorization: 'Bearer ' + token }, signal: controller.signal })
        if (!response.ok) throw new Error('공유 자료를 열 수 없습니다.')
        if (file.type === 'application/pdf') {
          const [{ getDocument, GlobalWorkerOptions }, { default: worker }] = await Promise.all([
            import('pdfjs-dist/build/pdf.mjs'), import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
          ])
          if (controller.signal.aborted) return
          GlobalWorkerOptions.workerSrc = worker
          task = getDocument({ data: await response.arrayBuffer(), wasmUrl: '/pdf/wasm/', cMapUrl: '/pdf/cmaps/', standardFontDataUrl: '/pdf/standard_fonts/', iccUrl: '/pdf/iccs/' })
          const pdf = await task.promise
          if (!controller.signal.aborted) setResource({ type: 'pdf', pdf })
        } else {
          objectUrl = URL.createObjectURL(await response.blob())
          if (controller.signal.aborted) return URL.revokeObjectURL(objectUrl)
          const image = await loadImage(objectUrl)
          if (controller.signal.aborted) return
          setBase({ width: image.naturalWidth, height: image.naturalHeight })
          setResource({ type: 'image', url: objectUrl, width: image.naturalWidth, height: image.naturalHeight })
        }
      } catch (error) {
        if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : '자료를 열 수 없습니다.')
      }
    }
    void load()
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      void task?.destroy().catch(() => {})
    }
  }, [file.id, file.type, token])

  useEffect(() => {
    if (resource?.type !== 'pdf') return
    let active = true
    let render: import('pdfjs-dist').RenderTask | undefined
    setRenderedPage(0)
    setMessage('')
    if (page < 1 || page > resource.pdf.numPages) {
      setMessage('이 PDF에 해당 페이지가 없습니다.')
      return
    }
    async function paint() {
      if (resource?.type !== 'pdf') return
      try {
        const view = await resource.pdf.getPage(page)
        const element = canvas.current
        if (!active || !element) return
        const plain = view.getViewport({ scale: 1 })
        setBase({ width: plain.width, height: plain.height })
        const density = Math.min(window.devicePixelRatio || 1, 2)
        const viewport = view.getViewport({ scale: Math.min(zoomedWidth * density / plain.width, Math.sqrt(5_000_000 / (plain.width * plain.height))) })
        element.width = Math.ceil(viewport.width)
        element.height = Math.ceil(viewport.height)
        const context = element.getContext('2d')
        if (!context) throw new Error('PDF를 표시할 수 없습니다.')
        render = view.render({ canvas: element, canvasContext: context, viewport })
        await render.promise
        if (active) setRenderedPage(page)
      } catch (error) {
        if (active) setMessage(error instanceof Error ? error.message : 'PDF를 표시할 수 없습니다.')
      }
    }
    void paint()
    return () => { active = false; render?.cancel() }
  }, [resource, page, zoomedWidth])

  useEffect(() => {
    setLocal(null)
    return () => {
      const previous = draft.current
      if (!previous) return
      draft.current = null
      sendRef.current({ type: 'stroke:end', fileId: file.id, page, id: previous.id, cancel: true })
    }
  }, [file.id, page, generation, online, ink])

  function point(event: PointerEvent<SVGSVGElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect()
    const clamp = (num: number) => Math.round(Math.max(0, Math.min(1, num)) * 1e5) / 1e5
    return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)]
  }

  function begin(event: PointerEvent<SVGSVGElement>) {
    if (!ink || !online || !isLoaded || event.button !== 0 || draft.current) return
    event.preventDefault()
    const start = point(event)
    const id = crypto.randomUUID()
    if (!send({ type: 'stroke:begin', fileId: file.id, page, id, generation, point: start })) return
    event.currentTarget.setPointerCapture(event.pointerId)
    draft.current = { id, pointerId: event.pointerId, points: [start], sent: 1 }
    setLocal({ id, points: [start] })
  }

  function move(event: PointerEvent<SVGSVGElement>) {
    const item = draft.current
    if (!item || item.pointerId !== event.pointerId || item.points.length >= 600) return
    const next = point(event)
    const last = item.points.at(-1)!
    if (Math.hypot(next[0] - last[0], next[1] - last[1]) < 0.0015) return
    item.points.push(next)
    setLocal({ id: item.id, points: item.points.slice() })
    if (item.points.length - item.sent >= 2) flush(item)
  }

  function flush(item: Draft) {
    const points = item.points.slice(item.sent, item.sent + 32)
    if (points.length && send({ type: 'stroke:more', fileId: file.id, page, id: item.id, points })) item.sent += points.length
  }

  function end(event: PointerEvent<SVGSVGElement>, cancel = false) {
    const item = draft.current
    if (!item || item.pointerId !== event.pointerId) return
    if (!cancel) flush(item)
    send({ type: 'stroke:end', fileId: file.id, page, id: item.id, cancel })
    draft.current = null
    setLocal(null)
  }

  function draw(points: Point[], color: string, id: string) {
    const coordinates = points.map(([x, y]) => x * 1000 + ',' + y * 1000).join(' ')
    if (points.length === 1) {
      const [x, y] = points[0]
      return <line key={id} data-stroke={id} x1={x * 1000} y1={y * 1000} x2={x * 1000 + 0.1} y2={y * 1000 + 0.1} stroke={color} />
    }
    return <polyline key={id} data-stroke={id} points={coordinates} stroke={color} />
  }

  return (
    <>
      <div className="document-toolbar">
        <div className="toolset">
          <button className="icon-button" title="이전 페이지" aria-label="이전 페이지" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft /></button>
          <span aria-label="현재 페이지" className="page-index">{page} / {pages}</span>
          <button className="icon-button" title="다음 페이지" aria-label="다음 페이지" disabled={page >= pages} onClick={() => onPage(page + 1)}><ChevronRight /></button>
        </div>
        <div className="toolset">
          <button className="icon-button" title="축소" aria-label="축소" disabled={zoom <= 0.75} onClick={() => setZoom((value) => Math.max(0.75, value - 0.25))}><Minus /></button>
          <span className="page-index">{Math.round(zoom * 100)}%</span>
          <button className="icon-button" title="확대" aria-label="확대" disabled={zoom >= 3} onClick={() => setZoom((value) => Math.min(3, value + 0.25))}><Plus /></button>
          <button className="icon-button desktop-only" title="화면 너비에 맞춤" aria-label="화면 너비에 맞춤" onClick={() => setZoom(1)}><Expand /></button>
        </div>
        <div className="toolset document-actions">
          <button className={'button small ' + (ink ? 'selected' : 'secondary')} aria-pressed={ink} disabled={!isLoaded} onClick={() => setInk(!ink)}><Pencil /> 연필</button>
          <button className="icon-button" title="내 마지막 선 취소" aria-label="내 마지막 선 취소" disabled={!online || !hasOwnStroke} onClick={() => send({ type: 'stroke:undo', fileId: file.id, page })}><RotateCcw /></button>
          {host && <button className="icon-button" title="현재 페이지의 표시 전체 지우기" aria-label="현재 페이지의 표시 전체 지우기" disabled={!online || !marks?.strokes.length} onClick={() => send({ type: 'stroke:clear', fileId: file.id, page })}><Trash2 /></button>}
          {host && <button className="button small secondary present" disabled={!isLoaded || !online} onClick={() => onPresent({ fileId: file.id, page })}><Presentation /> 전체에 표시</button>}
        </div>
      </div>
      <div className="document-scroll" ref={area}>
        {message && <p className="inline-error" role="alert">{message}</p>}
        {!resource && !message && <p className="empty-message">자료를 여는 중…</p>}
        {resource && <div className="sheet" style={{ width: zoomedWidth, height: zoomedHeight }}>
          {resource.type === 'pdf' ? <canvas ref={canvas} aria-label="PDF 도면" /> : <img src={resource.url} draggable={false} alt={file.name} />}
          <svg className={'ink-layer ' + (ink ? 'pen-on' : '')} viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-label="도면 연필 표시" data-page={page}
            onPointerDown={begin} onPointerMove={move} onPointerUp={(event) => end(event)} onPointerCancel={(event) => end(event, true)}
            onLostPointerCapture={(event) => end(event, true)} onContextMenu={(event) => ink && event.preventDefault()}>
            {marks?.strokes.filter((stroke) => stroke.id !== local?.id).map((stroke) => draw(stroke.points, penColor(stroke.authorId), stroke.id))}
            {local && draw(local.points, penColor(authorId), local.id)}
          </svg>
        </div>}
      </div>
    </>
  )
}

export function FileSymbol({ type }: { type: string }) {
  if (type === 'application/pdf') return <File aria-hidden />
  return <ArrowDownToLine aria-hidden />
}
