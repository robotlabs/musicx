// La coda di "Da YouTube" (solo sul Mac): scegli il video, controlli artista, titolo e cartella,
// "Aggiungi alla coda", e intanto cerchi il prossimo. I brani si scaricano uno alla volta (servizio
// sul Mac) e si caricano su pCloud anche cambiando pagina. La coda resta sul Mac: riaprendo musicx
// riparte da dove era. Più l'ultima cartella scelta a mano, che si ripropone al brano dopo.

import { storageKey } from './env'
import { applyLocalEvents } from './liveLibrary'
import type { Step } from './move'
import { createFolder, listFolder, uploadFile } from './pcloud'
import { createStore } from './store'
import { removeWish } from './wishlist'
import {
  findHelper,
  forgetJob,
  jobFile,
  jobStatus,
  lookupSong,
  matchesVideo,
  nextJobStatus,
  safeName,
  startDownload,
  type JobStatus,
  type SongInfo,
  type Video,
} from './youtube'

/** Dove va il brano: una cartella che c'è, o una nuova da creare. */
export type Destination = { kind: 'existing'; trail: Step[] } | { kind: 'new'; parent: Step[]; name: string }

export const pathText = (trail: Step[]) => trail.map((step) => step.name).join(' ▸ ')

export const destinationText = (destination: Destination) =>
  destination.kind === 'existing'
    ? pathText(destination.trail)
    : `${pathText(destination.parent)} ▸ ${destination.name} (nuova cartella)`

export const fileNameFor = (info: SongInfo) => `${safeName(`${info.artist} - ${info.title}`) || 'Da YouTube'}.mp3`

export interface Uploaded {
  fileId: number
  folderId: number
  name: string
  where: string
}

export interface QueuedSong {
  key: string
  video: Video
  info: SongInfo
  destination: Destination
  /** La voce di "Da cercare" da cui è partita: a brano caricato si toglie. */
  wish: number | null
  /**
   * Da una playlist: artista e titolo per ora vengono dal titolo del video; quelli giusti (e album e
   * copertina) si chiedono al catalogo quando tocca a lui, uno alla volta (il catalogo non vuole troppe
   * domande di fila).
   */
  lookup?: boolean
  /** Il titolo della playlist da cui viene: aiuta a riconoscere il brano nel catalogo. */
  context?: string | null
  state: 'waiting' | 'working' | 'done' | 'failed'
  /** Il lavoro nel servizio sul Mac (resta dopo un errore di caricamento: "Riprova" non riscarica). */
  job: string | null
  step: JobStatus['state'] | 'upload' | null
  progress: number
  error: string | null
  result: Uploaded | null
}

export const ytQueueStore = createStore<QueuedSong[]>([])

const queueKey = () => storageKey('ytQueue')
const folderKey = () => storageKey('ytFolder')
/** Quanti brani finiti restano in vista al massimo. */
const KEEP_DONE = 50

// fetch senza risposta (servizio spento, pagina che si chiude) dà un TypeError.
const offline = (error: unknown) => error instanceof TypeError

const message = (error: unknown) =>
  offline(error) ? 'Il servizio YouTube sul Mac non risponde.' : error instanceof Error ? error.message : 'Qualcosa è andato storto.'

// Chiudendo o ricaricando la pagina le richieste in corso si interrompono: non è un errore del brano,
// che resta "in corso" e riparte alla riapertura.
let leaving = false
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => (leaving = true))
  window.addEventListener('pageshow', () => (leaving = false))
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Se il servizio non risponde (si sta riavviando?) si riprova qualche volta prima di arrendersi. */
async function patiently<T>(task: () => Promise<T>, tries = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task()
    } catch (error) {
      if (!offline(error) || attempt >= tries) throw error
      await pause(2000)
    }
  }
}

function save() {
  try {
    localStorage.setItem(queueKey(), JSON.stringify(ytQueueStore.get()))
  } catch {
    // Senza spazio la coda vale finché la pagina resta aperta.
  }
}

function patch(key: string, changes: Partial<QueuedSong>, persist = true) {
  ytQueueStore.set((items) => items.map((item) => (item.key === key ? { ...item, ...changes } : item)))
  if (persist) save()
}

const find = (key: string) => ytQueueStore.get().find((item) => item.key === key)

/** Ancora in coda (non tolto mentre lavorava). */
const alive = (key: string) => find(key) !== undefined

let started = false

/** All'avvio, sul Mac: la coda salvata riparte (quelli a metà ricominciano). */
export function restoreYtQueue() {
  if (started) return
  started = true
  try {
    const saved = JSON.parse(localStorage.getItem(queueKey()) ?? 'null') as QueuedSong[] | null
    if (Array.isArray(saved)) {
      ytQueueStore.set(saved.map((item) => (item.state === 'working' ? { ...item, state: 'waiting', step: null, progress: 0 } : item)))
    }
  } catch {
    // Copia illeggibile: coda vuota.
  }
  void pump()
}

/** All'uscita dall'account. */
export function resetYtQueue() {
  ytQueueStore.set([])
  try {
    localStorage.removeItem(queueKey())
    localStorage.removeItem(folderKey())
  } catch {
    // Niente da togliere.
  }
}

/** Mette un brano in coda; parte subito se non c'è altro da fare. */
export function enqueue(
  video: Video,
  info: SongInfo,
  destination: Destination,
  wish: number | null = null,
  extra: Pick<QueuedSong, 'lookup' | 'context'> = {},
) {
  const item: QueuedSong = {
    ...extra,
    key: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    video,
    info: { ...info, artist: info.artist.trim(), title: info.title.trim() },
    destination,
    wish,
    state: 'waiting',
    job: null,
    step: null,
    progress: 0,
    error: null,
    result: null,
  }
  ytQueueStore.set((items) => {
    // I finiti più vecchi lasciano il posto.
    const done = items.filter((entry) => entry.state === 'done')
    const extra = new Set(done.slice(0, Math.max(0, done.length - KEEP_DONE + 1)).map((entry) => entry.key))
    return [...items.filter((entry) => !extra.has(entry.key)), item]
  })
  save()
  void pump()
  return item
}

/** Un brano non riuscito torna in attesa. */
export function retryQueued(key: string) {
  patch(key, { state: 'waiting', error: null, step: null, progress: 0 })
  void pump()
}

/** Toglie un brano dalla coda (anche a metà: il download si ferma). */
export function removeQueued(key: string) {
  const item = find(key)
  if (!item) return
  ytQueueStore.set((items) => items.filter((entry) => entry.key !== key))
  save()
  if (item.job) void forgetJob(item.job)
}

/** Toglie dalla coda quelli che non sono ancora partiti (una playlist aggiunta per sbaglio). */
export function removeWaiting() {
  ytQueueStore.set((items) => items.filter((item) => item.state !== 'waiting'))
  save()
}

/** Toglie dalla vista i brani già caricati. */
export function clearFinished() {
  ytQueueStore.set((items) => items.filter((item) => item.state !== 'done'))
  save()
}

/** I brani ancora da fare (in attesa o in corso). */
export const pendingCount = (items: QueuedSong[]) => items.filter((item) => item.state === 'waiting' || item.state === 'working').length

// --- Il lavoro ---

let running = false
let later: ReturnType<typeof setTimeout> | undefined

async function pump() {
  if (running) return
  running = true
  clearTimeout(later)
  try {
    for (;;) {
      const next = ytQueueStore.get().find((item) => item.state === 'waiting')
      if (!next) break
      // Servizio spento (il Mac si è appena acceso): la coda aspetta invece di fallire tutta.
      if (!(await findHelper())) {
        later = setTimeout(() => void pump(), 30_000)
        break
      }
      await work(next.key)
    }
  } finally {
    running = false
  }
}

/** Il lavoro già fatto nel servizio, se c'è ancora e non è fallito (dopo un errore di caricamento o un ricaricamento). */
async function reusable(job: string | null): Promise<string | null> {
  if (!job) return null
  try {
    return (await jobStatus(job)).state === 'error' ? null : job
  } catch {
    return null
  }
}

async function work(key: string) {
  const item = find(key)
  if (!item) return
  patch(key, { state: 'working', step: 'queued', progress: 0, error: null })
  let job: string | null = null
  let info = item.info
  try {
    if (item.lookup) {
      info = await fromCatalog(item)
      if (!alive(key)) return
      patch(key, { info, lookup: false })
    }
    job = await reusable(item.job)
    if (!job) {
      job = await startDownload(item.video.id, info)
      if (!alive(key)) return void forgetJob(job)
      patch(key, { job })
    }
    let status: JobStatus
    let stamp = -1
    for (;;) {
      const id = job
      status = await patiently(() => nextJobStatus(id, stamp))
      if (!alive(key)) return
      stamp = status.stamp ?? stamp + 1
      if (status.state === 'ready' || status.state === 'error') break
      patch(key, { step: status.state, progress: status.progress }, false)
    }
    if (status.state === 'error') {
      void forgetJob(job)
      job = null
      throw new Error(status.error ?? 'Download non riuscito.')
    }
    patch(key, { step: 'upload', progress: 100 }, false)
    const result = await upload(job, info, item.destination)
    if (!alive(key)) return
    patch(key, { state: 'done', step: null, job: null, result })
    void forgetJob(job)
    if (item.wish !== null) void removeWish(item.wish).catch(() => {})
  } catch (error) {
    if (leaving) return
    if (alive(key)) patch(key, { state: 'failed', step: null, job, error: message(error) })
  }
}

/**
 * Artista, titolo, album e copertina dal catalogo, se una voce è proprio il brano del video (prima con
 * artista e titolo, poi col titolo solo). Se no restano quelli presi dal titolo del video.
 */
async function fromCatalog(item: QueuedSong): Promise<SongInfo> {
  const queries = [...new Set([`${item.info.artist} ${item.info.title}`.trim(), item.info.title.trim()])].filter(Boolean)
  for (const query of queries) {
    try {
      const sure = (await lookupSong(query)).find((match) => matchesVideo(match, item.video, item.context ?? ''))
      if (sure) return { ...sure, artist: sure.artist.trim(), title: sure.title.trim() }
    } catch {
      // Catalogo che non risponde: si va avanti con quelli del titolo.
    }
  }
  return item.info
}

/** Carica il file pronto su pCloud (creando la cartella se serve) e lo mette nell'indice. */
async function upload(job: string, info: SongInfo, destination: Destination): Promise<Uploaded> {
  const data = await jobFile(job)
  let folderId: number
  let where: string
  if (destination.kind === 'new') {
    const parentId = destination.parent[destination.parent.length - 1].id
    // Se c'è già (un altro brano dello stesso artista in coda l'ha appena creata) si usa quella.
    const made = await createFolder(parentId, destination.name)
    folderId = made.folderid!
    where = pathText([...destination.parent, { id: folderId, name: destination.name }])
    applyLocalEvents([{ event: 'createfolder', diffid: 0, metadata: { ...made, parentfolderid: made.parentfolderid ?? parentId } }])
  } else {
    folderId = destination.trail[destination.trail.length - 1].id
    where = pathText(destination.trail)
  }
  // Un file con lo stesso nome lo sostituirebbe: si aggiunge un numero.
  const taken = new Set(((await listFolder(folderId)).contents ?? []).map((entry) => entry.name.toLocaleLowerCase('it')))
  const base = fileNameFor(info).replace(/\.mp3$/, '')
  let name = `${base}.mp3`
  for (let n = 2; taken.has(name.toLocaleLowerCase('it')); n++) name = `${base} (${n}).mp3`
  const meta = await uploadFile(folderId, name, data)
  applyLocalEvents([{ event: 'createfile', diffid: 0, metadata: { ...meta, parentfolderid: meta.parentfolderid ?? folderId } }])
  return { fileId: meta.fileid!, folderId, name, where }
}

// --- L'ultima cartella scelta ---

/** La cartella scelta a mano l'ultima volta (con "Cambia…"), se c'è. */
export function lastFolder(): number | null {
  try {
    const value = Number(localStorage.getItem(folderKey()))
    return Number.isInteger(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

export function rememberFolder(id: number) {
  try {
    localStorage.setItem(folderKey(), String(id))
  } catch {
    // Senza spazio non la ricorda.
  }
}
