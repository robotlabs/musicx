// "Da YouTube" (solo Mac): scrivi il titolo, scegli il video, controlla artista, titolo (dal catalogo
// di iTunes) e cartella, e il brano va in coda: si scarica in mp3 e finisce su pCloud da solo, mentre
// cerchi il prossimo (src/lib/ytQueue.ts).

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { findSong } from '../lib/duplicates'
import { folderTrail, libraryStore, normalize, searchLibrary, toQueueItem, type Library, type Track } from '../lib/library'
import type { Step } from '../lib/move'
import { wishStore, type Wish } from '../lib/wishlist'
import { playItems } from './play'
import { navigate } from '../lib/router'
import { useStore } from '../lib/store'
import {
  findHelper,
  guessFromTitle,
  homeFolder,
  lookupSong,
  matchesVideo,
  playlistIdIn,
  playlistsHere,
  playlistVideos,
  safeName,
  searchPlaylists,
  searchVideos,
  type HelperInfo,
  type Playlist,
  type SongInfo,
  type Video,
} from '../lib/youtube'
import {
  clearFinished,
  destinationText,
  enqueue,
  fileNameFor,
  lastFolder,
  pendingCount,
  rememberFolder,
  removeQueued,
  removeWaiting,
  retryQueued,
  ytQueueStore,
  type Destination,
  type QueuedSong,
} from '../lib/ytQueue'
import { Icon } from './icons'
import { WishList, useWishes } from './WishlistView'
import { chooseFolder, stepsTo } from './moveTo'
import { Notice } from './parts'
import { toast } from './sheets'
import { errorText } from './text'

const clock = (seconds: number | null) =>
  seconds === null ? '' : `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`

const folderPath = (library: Library, folderId: number) =>
  folderTrail(library, folderId)
    .map((folder) => (folder.id === library.rootId ? 'Libreria' : folder.name))
    .join(' ▸ ')

/** Brani che hai già: si sentono con un clic, e c'è la strada per la loro cartella. */
function OwnedTracks({ library, tracks }: { library: Library; tracks: Track[] }) {
  const play = (index: number) => playItems(tracks.map((track) => toQueueItem(library, track)), index)
  return (
    <ul className="rows">
      {tracks.map((track, index) => (
        <li className="row" key={track.id}>
          <button type="button" className="row-main" onClick={() => play(index)}>
            <span className="row-icon">
              <Icon name="play" size={16} />
            </span>
            <span className="row-text">
              <span className="row-title">{track.title ?? track.name}</span>
              <span className="row-sub">
                {track.artist ? `${track.artist} · ` : ''}
                {folderPath(library, track.parent)}
              </span>
            </span>
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={`Vai alla cartella di ${track.title ?? track.name}`}
            title="Vai alla cartella"
            onClick={() => navigate({ name: 'folder', id: track.parent })}
          >
            <Icon name="folder" />
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Dove ha già quell'album o quell'artista, o una cartella nuova col suo nome. */
function destinationFor(library: Library, artist: string, album?: string | null): Destination {
  const home = homeFolder(library, artist, album)
  if (home !== null) return { kind: 'existing', trail: stepsTo(library, home.id) }
  return { kind: 'new', parent: stepsTo(library, library.rootId), name: safeName(artist) || 'Da YouTube' }
}

/** Da dove si parte: l'ultima cartella scelta a mano (se c'è ancora), se no quella dell'artista. */
function firstDestination(library: Library, artist: string): { destination: Destination; remembered: boolean } {
  const last = lastFolder()
  if (last !== null && library.folders.has(last)) return { destination: { kind: 'existing', trail: stepsTo(library, last) }, remembered: true }
  return { destination: destinationFor(library, artist), remembered: false }
}

const lastStep = (destination: Destination) => (destination.kind === 'existing' ? destination.trail[destination.trail.length - 1].id : null)

function Prepare(props: { video: Video; query: string; library: Library; wish: number | null; onBack: () => void; onAdded: (item: QueuedSong) => void }) {
  const { video, query, library, onBack } = props
  const guess = useMemo(() => guessFromTitle(video.title, video.channel, library), [video, library])
  const [info, setInfo] = useState<SongInfo>({ artist: guess.artist, title: guess.title })
  const [matches, setMatches] = useState<SongInfo[] | null>(null)
  const [picked, setPicked] = useState<number | null>(null)
  const [first] = useState(() => firstDestination(library, guess.artist))
  const [destination, setDestination] = useState<Destination>(first.destination)
  // Scelta a mano (anche l'ultima volta): cambiando artista la cartella resta quella.
  const [chosenByHand, setChosenByHand] = useState(first.remembered)

  // Il catalogo: una voce che è proprio il brano del video riempie i campi; se nessuna lo è, si
  // lasciano quelli presi dal titolo e si sceglie a mano.
  useEffect(() => {
    let current = true
    lookupSong(`${guess.artist} ${guess.title}`.trim() || query)
      .catch(() => lookupSong(query))
      .then((results) => {
        if (!current) return
        const sure = results.filter((match) => matchesVideo(match, video))
        const sorted = [...sure, ...results.filter((match) => !sure.includes(match))]
        setMatches(sorted)
        if (sure.length) choose(sorted[0], 0)
      })
      .catch(() => current && setMatches([]))
    return () => void (current = false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video])

  function choose(match: SongInfo, index: number | null) {
    setPicked(index)
    setInfo(match)
    if (!chosenByHand) setDestination(destinationFor(library, match.artist, match.album))
  }

  const set = (field: keyof SongInfo, value: string) => {
    setPicked(null)
    setInfo((current) => ({ ...current, [field]: field === 'track' ? Number.parseInt(value, 10) || null : value }))
    if (chosenByHand) return
    if (field === 'artist') setDestination(destinationFor(library, value, info.album))
    if (field === 'album') setDestination(destinationFor(library, info.artist, value))
  }

  async function pickFolder() {
    const start = destination.kind === 'existing' ? destination.trail : destination.parent
    const trail = await chooseFolder('Dove lo metto?', { start, current: null, confirm: 'Scegli' })
    if (!trail) return
    // Si ripropone al prossimo brano.
    rememberFolder(trail[trail.length - 1].id)
    setChosenByHand(true)
    setDestination({ kind: 'existing', trail })
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!info.artist.trim() || !info.title.trim()) return
    props.onAdded(enqueue(video, info, destination, props.wish))
  }

  // Ce l'hai già? Stesso artista e titolo nella libreria. O è già in coda?
  const owned = useMemo(() => findSong(library, info.artist, info.title), [library, info.artist, info.title])
  const queued = useStore(ytQueueStore, (items) =>
    items.some((item) => item.video.id === video.id && (item.state === 'waiting' || item.state === 'working')),
  )
  // L'album o l'artista hanno già una cartella ma il brano va altrove (l'ultima scelta): un clic e va lì.
  const home = useMemo(() => homeFolder(library, info.artist, info.album), [library, info.artist, info.album])
  const suggest = home !== null && home.id !== lastStep(destination) ? home : null
  const unsure = matches !== null && matches.length > 0 && !matches.some((match) => matchesVideo(match, video))
  const remembered = first.remembered && lastStep(destination) === lastStep(first.destination)

  return (
    <form className="yt-panel" onSubmit={submit}>
      <div className="yt-video">
        <img src={video.thumbnail} alt="" width="160" height="90" />
        <div>
          <strong>{video.title}</strong>
          <p className="dim">
            {video.channel}
            {video.duration ? ` · ${clock(video.duration)}` : ''}
          </p>
        </div>
      </div>

      {matches === null && <p className="dim">Cerco titolo e copertina giusti…</p>}
      {matches && matches.length > 0 && (
        <div className="yt-matches" role="list" aria-label="Dal catalogo">
          {matches.slice(0, 5).map((match, index) => (
            <button
              type="button"
              key={`${match.artist}-${match.title}-${index}`}
              className={`yt-match${picked === index ? ' on' : ''}`}
              onClick={() => choose(match, index)}
            >
              {match.cover ? <img src={match.cover.replace('600x600bb', '100x100bb')} alt="" width="44" height="44" /> : <Icon name="music" />}
              <span>
                <strong>{match.title}</strong>
                <span className="dim">
                  {match.artist}
                  {match.album ? ` · ${match.album}` : ''}
                  {match.year ? ` (${match.year})` : ''}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
      {unsure && <p className="dim">Nessuno di questi sembra il brano del video: sceglilo tu, o scrivi artista e titolo.</p>}

      <div className="yt-fields">
        <label className="field">
          <span>Artista</span>
          <input value={info.artist} onChange={(event) => set('artist', event.target.value)} />
        </label>
        <label className="field">
          <span>Titolo</span>
          <input value={info.title} onChange={(event) => set('title', event.target.value)} />
        </label>
        <label className="field">
          <span>Album</span>
          <input value={info.album ?? ''} onChange={(event) => set('album', event.target.value)} />
        </label>
        <label className="field yt-small">
          <span>Traccia</span>
          <input value={info.track ?? ''} inputMode="numeric" onChange={(event) => set('track', event.target.value)} />
        </label>
        <label className="field yt-small">
          <span>Anno</span>
          <input value={info.year ?? ''} inputMode="numeric" onChange={(event) => set('year', event.target.value)} />
        </label>
      </div>

      {owned.length > 0 && (
        <div className="yt-owned" role="note">
          <strong>
            <Icon name="check" size={16} /> Ce l'hai già
          </strong>
          <OwnedTracks library={library} tracks={owned} />
        </div>
      )}
      {queued && (
        <p className="yt-queued" role="note">
          <Icon name="download" size={16} /> Questo video è già in coda.
        </p>
      )}

      <div className="yt-where">
        <Icon name="folder" size={18} />
        <span>
          <span>{destinationText(destination)}</span>
          <span className="dim">
            {fileNameFor(info)}
            {remembered ? ' · la cartella che hai scelto l’ultima volta' : ''}
          </span>
        </span>
        <button type="button" className="pill small" onClick={() => void pickFolder()}>
          Cambia…
        </button>
      </div>
      {suggest !== null && (
        <p className="yt-suggest dim">
          {suggest.why === 'album' ? 'Altri brani di questo album sono in:' : `${info.artist.trim()} ha già una cartella:`}{' '}
          <button type="button" className="pill small" onClick={() => setDestination({ kind: 'existing', trail: stepsTo(library, suggest.id) })}>
            <Icon name="folder" size={14} /> {folderPath(library, suggest.id)}
          </button>
        </p>
      )}

      <div className="head-actions">
        <button className="pill primary" type="submit" disabled={!info.artist.trim() || !info.title.trim()}>
          <Icon name="download" size={16} /> {owned.length || queued ? 'Aggiungi lo stesso alla coda' : 'Aggiungi alla coda'}
        </button>
        <button className="pill" type="button" onClick={onBack}>
          Indietro
        </button>
      </div>
    </form>
  )
}

/** Ce l'hai già? Se l'artista viene dal canale ("Original Soundtrack") e non dal titolo, basta il titolo. */
function ownedFor(library: Library, video: Video, guess: { artist: string; title: string }): Track[] {
  const found = findSong(library, guess.artist, guess.title)
  if (found.length || normalize(video.title).includes(normalize(guess.artist))) return found
  return findSong(library, '', guess.title)
}

/** Il nome per una cartella nuova: "DUNE Complete Collection - Official Soundtrack Playlist | …" → "DUNE Complete Collection". */
const folderNameFor = (title: string) =>
  safeName(
    title
      .split(/\s*[|｜]\s*/)[0]
      .replace(/\s*[-–—]?\s*\b(?:official\s+)?(?:soundtrack\s+)?playlist\s*$/i, '')
      .trim(),
  ) || 'Playlist'

interface PickRow {
  video: Video
  guess: { artist: string; title: string }
  owned: Track[]
}

/**
 * Una playlist: tutti i video con la spunta (tranne quelli che hai già o già in coda), una cartella per
 * tutti, e in coda. Titolo, album e copertina giusti li cerca la coda quando tocca a ciascuno.
 */
function PlaylistPick(props: { playlist: Playlist; library: Library; onBack: () => void; onAdded: (count: number) => void }) {
  const { playlist, library, onBack } = props
  const [title, setTitle] = useState(playlist.title)
  const [channel, setChannel] = useState(playlist.channel)
  const [rows, setRows] = useState<PickRow[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  // Dove: l'ultima cartella scelta (se c'è ancora), dentro la quale si può fare una cartella nuova.
  const [remembered] = useState(() => {
    const last = lastFolder()
    return last !== null && library.folders.has(last) ? last : null
  })
  const [base, setBase] = useState<Step[]>(() => stepsTo(library, remembered ?? library.rootId))
  const [makeNew, setMakeNew] = useState(remembered === null)
  const [newName, setNewName] = useState(() => (playlist.title ? folderNameFor(playlist.title) : ''))
  const queued = useStore(ytQueueStore, (items) =>
    items
      .filter((item) => item.state === 'waiting' || item.state === 'working')
      .map((item) => item.video.id)
      .join(','),
  )
  const inQueue = useMemo(() => new Set(queued.split(',')), [queued])

  useEffect(() => {
    let current = true
    playlistVideos(playlist.id)
      .then((found) => {
        if (!current) return
        const seen = new Set<string>()
        const list = found.videos
          .filter((video) => !seen.has(video.id) && seen.add(video.id))
          .map((video) => {
            const guess = guessFromTitle(video.title, video.channel, library)
            return { video, guess, owned: ownedFor(library, video, guess) }
          })
        setTitle(found.title || playlist.title)
        setChannel(found.channel || playlist.channel)
        setNewName((name) => name || folderNameFor(found.title))
        setRows(list)
        setChosen(new Set(list.filter((row) => !row.owned.length && !inQueue.has(row.video.id)).map((row) => row.video.id)))
      })
      .catch((error) => current && setProblem(errorText(error)))
    return () => void (current = false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlist.id])

  const name = safeName(newName)
  const destination: Destination = makeNew ? { kind: 'new', parent: base, name } : { kind: 'existing', trail: base }

  function toggle(id: string) {
    setChosen((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  async function pickFolder() {
    const trail = await chooseFolder(makeNew ? 'Dove faccio la cartella nuova?' : 'Dove li metto?', { start: base, current: null, confirm: 'Scegli' })
    if (!trail) return
    rememberFolder(trail[trail.length - 1].id)
    setBase(trail)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const picked = (rows ?? []).filter((row) => chosen.has(row.video.id))
    if (!picked.length || (makeNew && !name)) return
    for (const row of picked) enqueue(row.video, row.guess, destination, null, { lookup: true, context: title })
    props.onAdded(picked.length)
  }

  const count = chosen.size
  return (
    <form className="yt-panel" onSubmit={submit}>
      <div className="yt-video">
        {(playlist.thumbnail ?? rows?.[0]?.video.thumbnail) && <img src={playlist.thumbnail ?? rows![0].video.thumbnail} alt="" width="160" height="90" />}
        <div>
          <strong>{title || 'Playlist'}</strong>
          <p className="dim">
            {[channel, rows ? `${rows.length} video` : null].filter(Boolean).join(' · ')}
          </p>
        </div>
      </div>
      {problem && <p className="login-notice">{problem}</p>}
      {!rows && !problem && <p className="dim">Leggo la playlist…</p>}
      {rows && rows.length === 0 && <p className="dim">Questa playlist non ha video che si possono scaricare.</p>}
      {rows && rows.length > 0 && (
        <>
          <div className="yt-pick-head">
            <span>
              {count} di {rows.length} scelti
            </span>
            <button type="button" className="pill small" onClick={() => setChosen(new Set(rows.map((row) => row.video.id)))}>
              Seleziona tutti
            </button>
            <button type="button" className="pill small" onClick={() => setChosen(new Set())}>
              Nessuno
            </button>
          </div>
          <ul className="rows yt-pick">
            {rows.map((row) => (
              <li className="row" key={row.video.id}>
                <label className="row-main">
                  <input type="checkbox" checked={chosen.has(row.video.id)} onChange={() => toggle(row.video.id)} />
                  <img className="yt-thumb" src={row.video.thumbnail} alt="" width="64" height="36" loading="lazy" />
                  <span className="row-text">
                    <span className="row-title">{row.video.title}</span>
                    <span className="row-sub">
                      {[
                        row.video.duration ? clock(row.video.duration) : null,
                        inQueue.has(row.video.id) ? 'già in coda' : null,
                        row.owned.length ? `ce l'hai già in ${folderPath(library, row.owned[0].parent)}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <p className="dim">Titolo, artista, album e copertina giusti li cerco nel catalogo quando tocca a ciascuno.</p>

          <div className="yt-where">
            <Icon name="folder" size={18} />
            <span>
              <span>{destinationText(destination)}</span>
              <span className="dim">
                Tutti nella stessa cartella
                {remembered !== null && base[base.length - 1].id === remembered
                  ? makeNew
                    ? ', dentro quella che hai scelto l’ultima volta'
                    : ': quella che hai scelto l’ultima volta'
                  : ''}
              </span>
            </span>
            <button type="button" className="pill small" onClick={() => void pickFolder()}>
              Cambia…
            </button>
          </div>
          <div className="yt-newfolder">
            <label>
              <input type="checkbox" checked={makeNew} onChange={(event) => setMakeNew(event.target.checked)} /> In una cartella nuova:
            </label>
            <input value={newName} aria-label="Nome della cartella nuova" disabled={!makeNew} onChange={(event) => setNewName(event.target.value)} />
          </div>

          <div className="head-actions">
            <button className="pill primary" type="submit" disabled={!count || (makeNew && !name)}>
              <Icon name="download" size={16} /> {count === 1 ? 'Aggiungi 1 brano alla coda' : `Aggiungi ${count} brani alla coda`}
            </button>
            <button className="pill" type="button" onClick={onBack}>
              Indietro
            </button>
          </div>
        </>
      )}
      {(!rows || rows.length === 0) && (
        <div className="head-actions">
          <button className="pill" type="button" onClick={onBack}>
            Indietro
          </button>
        </div>
      )}
    </form>
  )
}

const stepText = (item: QueuedSong) => {
  switch (item.state) {
    case 'waiting':
      return `In attesa · ${destinationText(item.destination)}`
    case 'failed':
      return item.error ?? 'Non riuscito.'
    case 'done':
      return `Caricato in ${item.result?.where ?? destinationText(item.destination)}`
  }
  switch (item.step) {
    case 'download':
      return `Scarico da YouTube… ${Math.round(item.progress)}%`
    case 'convert':
      return 'Converto in mp3…'
    case 'tag':
      return 'Scrivo titolo, artista e copertina…'
    case 'upload':
      return 'Carico su pCloud…'
    default:
      return 'Comincio…'
  }
}

function playDone(item: QueuedSong) {
  const library = libraryStore.get().library
  const track = item.result && library?.tracks.get(item.result.fileId)
  if (library && track) playItems([toQueueItem(library, track)])
  else toast('Non è ancora nella libreria: riprova tra un attimo.')
}

/** La coda dei download: va da sola, anche cambiando pagina. */
function QueuePanel() {
  const items = useStore(ytQueueStore)
  if (!items.length) return null
  const pending = pendingCount(items)
  const done = items.filter((item) => item.state === 'done').length
  const failed = items.filter((item) => item.state === 'failed').length
  const waiting = items.filter((item) => item.state === 'waiting').length
  const summary = [pending && `${pending} da scaricare`, failed && `${failed} non riusciti`, done && `${done} caricati`].filter(Boolean).join(' · ')
  return (
    <section className="yt-queue" aria-label="Coda dei download">
      <div className="yt-queue-head">
        <h2>Coda</h2>
        <span className="dim">{summary}</span>
        {waiting > 1 && (
          <button className="pill small" onClick={removeWaiting}>
            Togli quelli in attesa
          </button>
        )}
        {done > 0 && (
          <button className="pill small" onClick={clearFinished}>
            Togli i caricati
          </button>
        )}
      </div>
      {pending > 0 && <p className="dim">Va da sola, anche se cambi pagina: basta lasciare musicx aperto.</p>}
      <ul className="rows">
        {items.map((item) => (
          <li className={`row yt-queue-row ${item.state}`} key={item.key}>
            <div className="row-main">
              <img className="yt-thumb" src={item.video.thumbnail} alt="" width="64" height="36" loading="lazy" />
              <span className="row-text">
                <span className="row-title">{item.lookup ? item.video.title : `${item.info.artist} - ${item.info.title}`}</span>
                <span className="row-sub">{stepText(item)}</span>
                {item.state === 'working' && (
                  <progress max={100} value={item.step === 'download' ? item.progress : item.step === 'queued' ? 0 : 100} />
                )}
              </span>
            </div>
            {item.state === 'done' && item.result && (
              <>
                <button className="icon-button" aria-label={`Riproduci ${item.info.title}`} title="Riproduci" onClick={() => playDone(item)}>
                  <Icon name="play" />
                </button>
                <button
                  className="icon-button"
                  aria-label={`Vai alla cartella di ${item.info.title}`}
                  title="Vai alla cartella"
                  onClick={() => navigate({ name: 'folder', id: item.result!.folderId })}
                >
                  <Icon name="folder" />
                </button>
              </>
            )}
            {item.state === 'failed' && (
              <button className="icon-button" aria-label={`Riprova ${item.info.title}`} title="Riprova" onClick={() => retryQueued(item.key)}>
                <Icon name="refresh" />
              </button>
            )}
            <button
              className="icon-button"
              aria-label={`Togli ${item.info.title} dalla coda`}
              title={item.state === 'working' ? 'Ferma e togli dalla coda' : 'Togli dalla coda'}
              onClick={() => removeQueued(item.key)}
            >
              <Icon name="close" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Quanti brani sono ancora da scaricare, accanto a "Da YouTube" (o "!" se qualcuno non è riuscito). */
export function YtQueueCount() {
  const pending = useStore(ytQueueStore, pendingCount)
  const failed = useStore(ytQueueStore, (items) => items.some((item) => item.state === 'failed'))
  if (!pending && !failed) return null
  return (
    <span className={`nav-count${failed ? ' warn' : ''}`} aria-label={pending ? `${pending} da scaricare` : 'Un download non è riuscito'}>
      {pending || '!'}
    </span>
  )
}

/** Le canzoni scritte (anche dal telefono) in "Da cercare": un clic e parte la ricerca. */
function WishSection({ onPick }: { onPick: (wish: Wish) => void }) {
  const count = useStore(wishStore, (state) => state.items.length)
  // Quelle già in coda: si vede, così non si cercano due volte.
  const waiting = useStore(ytQueueStore, (items) =>
    items
      .filter((item) => item.wish !== null && item.state !== 'done')
      .map((item) => item.wish)
      .join(','),
  )
  const queued = useMemo(() => new Set(waiting ? waiting.split(',').map(Number) : []), [waiting])
  if (!count) return null
  return (
    <section className="wish-section">
      <h2>Da cercare</h2>
      <p className="dim">Scritte dal telefono o da qui: un clic e la cerco su YouTube. Scaricata, si toglie dalla lista.</p>
      <WishList onPick={onPick} queued={queued} />
    </section>
  )
}

export function YouTubeView() {
  const library = useStore(libraryStore, (state) => state.library)
  const [helper, setHelper] = useState<HelperInfo | null | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Video[] | null>(null)
  const [owned, setOwned] = useState<Track[]>([])
  const [searching, setSearching] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [video, setVideo] = useState<Video | null>(null)
  // Le playlist trovate (null: le sto cercando), quale lista si vede, e quella aperta.
  const [playlists, setPlaylists] = useState<Playlist[] | null>(null)
  const [tab, setTab] = useState<'songs' | 'playlists'>('songs')
  const [list, setList] = useState<Playlist | null>(null)
  const latest = useRef(0)
  const lists = helper ? playlistsHere(helper) : false

  useEffect(() => {
    void findHelper().then(setHelper)
  }, [])

  // La voce di "Da cercare" da cui è partita la ricerca: a download finito si toglie dalla lista.
  const [wish, setWish] = useState<Wish | null>(null)
  useWishes()

  function pickWish(picked: Wish) {
    setWish(picked)
    setQuery(picked.text)
    void runSearch(picked.text)
  }

  async function search(event: FormEvent) {
    event.preventDefault()
    await runSearch(query.trim())
  }

  async function runSearch(text: string) {
    if (!text) return
    setVideo(null)
    setList(null)
    // Il link di una playlist incollato: si apre e basta.
    const linked = lists ? playlistIdIn(text) : null
    if (linked) return setList({ id: linked, title: '', channel: '', thumbnail: null })
    const id = ++latest.current
    setSearching(true)
    setProblem(null)
    // Prima la libreria: se c'è già, si vede subito senza aspettare YouTube.
    setOwned(library ? searchLibrary(library, text, 5).tracks : [])
    // Le playlist intanto, senza far aspettare i brani.
    setPlaylists(null)
    if (lists) {
      searchPlaylists(text)
        .then((found) => id === latest.current && setPlaylists(found))
        .catch(() => id === latest.current && setPlaylists([]))
    }
    try {
      const found = await searchVideos(text)
      if (id === latest.current) setResults(found)
    } catch (error) {
      if (id === latest.current) setProblem(errorText(error))
    } finally {
      if (id === latest.current) setSearching(false)
    }
  }

  if (helper === undefined) return <Notice loading title="Cerco il servizio YouTube sul Mac…" />
  if (helper === null) {
    return (
      <Notice
        title="Il servizio YouTube non è acceso"
        body="Sul Mac scarica e converte i brani un piccolo servizio di musicx. Si installa una volta, dal Terminale nella cartella di musicx: ./helper/install.sh (servono yt-dlp e ffmpeg: brew install yt-dlp ffmpeg)."
        action={{ label: 'Riprova', run: () => void findHelper().then(setHelper) }}
      />
    )
  }
  if (!library) return <Notice loading title="Leggo la libreria…" />

  return (
    <>
      <header className="view-head">
        <h1>Da YouTube</h1>
        <p className="dim">
          Cerca, scegli il video e la cartella, aggiungi alla coda: si scarica da solo in mp3, con titolo e copertina giusti, mentre cerchi il
          prossimo.
        </p>
      </header>
      {video ? (
        <Prepare
          key={video.id}
          video={video}
          query={query}
          library={library}
          wish={wish?.id ?? null}
          onBack={() => setVideo(null)}
          onAdded={(item) => {
            toast(`In coda: ${item.info.artist} - ${item.info.title}`)
            setWish(null)
            setVideo(null)
          }}
        />
      ) : list ? (
        <PlaylistPick
          key={list.id}
          playlist={list}
          library={library}
          onBack={() => setList(null)}
          onAdded={(count) => {
            toast(count === 1 ? 'In coda: 1 brano' : `In coda: ${count} brani`)
            setList(null)
          }}
        />
      ) : (
        <>
          <form className="yt-search" onSubmit={(event) => void search(event)}>
            <input
              type="search"
              value={query}
              placeholder={lists ? 'Titolo della canzone, dell’album o link di una playlist' : 'Titolo della canzone (e artista)'}
              aria-label="Cerca su YouTube"
              autoFocus
              onChange={(event) => setQuery(event.target.value)}
            />
            <button className="pill primary" type="submit" disabled={searching || !query.trim()}>
              <Icon name="search" size={16} /> Cerca
            </button>
          </form>
          <QueuePanel />
          {!results && !searching && <WishSection onPick={pickWish} />}
          {owned.length > 0 && (
            <section className="yt-owned">
              <strong>
                <Icon name="check" size={16} /> Ce l'hai già
              </strong>
              <OwnedTracks library={library} tracks={owned} />
            </section>
          )}
          {searching && <Notice loading title="Cerco su YouTube…" />}
          {problem && <p className="login-notice">{problem}</p>}
          {!searching && results && lists && (
            <div className="chips yt-tabs" role="group" aria-label="Cosa mostrare">
              <button type="button" className={`chip${tab === 'songs' ? ' on' : ''}`} aria-pressed={tab === 'songs'} onClick={() => setTab('songs')}>
                Brani · {results.length}
              </button>
              <button
                type="button"
                className={`chip${tab === 'playlists' ? ' on' : ''}`}
                aria-pressed={tab === 'playlists'}
                onClick={() => setTab('playlists')}
              >
                Playlist · {playlists === null ? '…' : playlists.length}
              </button>
            </div>
          )}
          {!searching && results && lists && tab === 'playlists' && (
            <>
              {playlists === null && <Notice loading title="Cerco le playlist…" />}
              {playlists && playlists.length === 0 && <Notice title="Nessuna playlist" body="Prova con altre parole, o incolla il link di una playlist." />}
              {playlists && playlists.length > 0 && (
                <ul className="rows yt-results">
                  {playlists.map((found) => (
                    <li className="row" key={found.id}>
                      <button className="row-main" onClick={() => setList(found)}>
                        {found.thumbnail ? (
                          <img className="yt-thumb" src={found.thumbnail} alt="" width="96" height="54" loading="lazy" />
                        ) : (
                          <span className="yt-thumb" />
                        )}
                        <span className="row-text">
                          <span className="row-title">{found.title}</span>
                          <span className="row-sub">{found.channel ? `Playlist · ${found.channel}` : 'Playlist'}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          {!searching && results && results.length === 0 && (!lists || tab === 'songs') && (
            <Notice title="Niente trovato" body="Prova con altre parole." />
          )}
          {!searching && results && results.length > 0 && (!lists || tab === 'songs') && (
            <ul className="rows yt-results">
              {results.map((result) => (
                <li className="row" key={result.id}>
                  <button className="row-main" onClick={() => setVideo(result)}>
                    <img className="yt-thumb" src={result.thumbnail} alt="" width="96" height="54" loading="lazy" />
                    <span className="row-text">
                      <span className="row-title">{result.title}</span>
                      <span className="row-sub">
                        {result.channel}
                        {result.duration ? ` · ${clock(result.duration)}` : ''}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  )
}
