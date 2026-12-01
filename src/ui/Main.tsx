import { Fragment, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { MUSIC_ROOT } from '../config'
import { initAudioStore } from '../lib/audioStore'
import { clearAuth } from '../lib/auth'
import { forgetSavedMusic } from '../lib/cleanup'
import { initDownloads } from '../lib/downloads'
import { startLiveLibrary, stopLiveLibrary } from '../lib/liveLibrary'
import { clearLibrary, initLibrary, libraryStore, refreshLibrary } from '../lib/library'
import { isOpen, loadOpenGroups, openGroupsStore, setGroupOpen, toggleGroup } from '../lib/openGroups'
import { ANDROID_APP_URL, isAndroidBrowser } from '../lib/native'
import { accountEmail, endSession } from '../lib/pcloud'
import { initPlayer, playerStore, resetPlayer, toggle } from '../lib/player'
import { runImportJob } from './importPlaylist'
import { startBackButton } from './back'
import { StarredView } from './StarredView'
import { WishlistView } from './WishlistView'
import { TagsView, TagView } from './TagsView'
import { loadTags, resetTags, restoreTags } from '../lib/tags'
import { resetStarred, restoreStarred } from '../lib/starred'
import { groupPlaylists, playlistsStore, refreshPlaylists, resetPlaylists, restorePlaylists, type Playlist } from '../lib/playlists'
import { navigate, routeHref, routeStore, type Route } from '../lib/router'
import { useStore } from '../lib/store'
import { FolderView } from './FolderView'
import { Icon, type IconName } from './icons'
import { PlayerBar } from './PlayerBar'
import { PlaylistsView } from './PlaylistsView'
import { PlaylistView } from './PlaylistView'
import { QueueView } from './QueueView'
import { SearchView } from './SearchView'
import { StorageView } from './StorageView'
import { DuplicatesView } from './DuplicatesView'
import { YouTubeView, YtQueueCount } from './YouTubeView'
import { youtubeHere } from '../lib/youtube'
import { pendingCount, resetYtQueue, restoreYtQueue, ytQueueStore } from '../lib/ytQueue'
import { offersDownloads } from './downloadActions'
import { addTracksTo } from './actions'
import { dragPlaylist, useDropTargets } from './drag'
import { DropZones } from './DropZones'
import { moveToGroup, newGroupFlow, openGroupMenu, openPlaylistMenu } from './playlistActions'
import { isTyping } from './selection'
import { confirmAction, createPlaylistFlow, openMenu, SheetHost, sheetOpen, toast } from './sheets'
import { tracksLabel } from './text'

async function logout() {
  const sure = await confirmAction('Uscire da pCloud?', 'Su questo dispositivo dovrai accedere di nuovo. Musica e playlist restano su pCloud.', 'Esci')
  if (!sure) return
  stopLiveLibrary()
  resetPlayer()
  resetPlaylists()
  resetStarred()
  resetTags()
  resetYtQueue()
  await forgetSavedMusic()
  await clearLibrary()
  await endSession()
  clearAuth()
}

async function refresh() {
  toast('Aggiorno la libreria…')
  await Promise.all([refreshLibrary(), refreshPlaylists(), loadTags()])
  const { library, error } = libraryStore.get()
  toast(error ?? `Libreria aggiornata: ${tracksLabel(library?.tracks.size ?? 0)}.`)
}

/** Email dell'account, letta una volta all'avvio per mostrarla nel menu. */
let account: string | null = null

function openAppMenu() {
  const { library } = libraryStore.get()
  const updated = library ? new Date(library.builtAt).toLocaleString('it', { dateStyle: 'short', timeStyle: 'short' }) : null
  const details = [account, `cartella ${MUSIC_ROOT}`, updated && `aggiornata ${updated}`].filter(Boolean).join(' · ')
  openMenu(
    'musicx',
    [
      { label: 'Aggiorna la libreria da pCloud', icon: 'refresh', onSelect: () => void refresh() },
      ...(offersDownloads()
        ? [{ label: 'Download e spazio', icon: 'storage' as const, onSelect: () => navigate({ name: 'storage' }) }]
        : []),
      { label: 'Trova doppioni', icon: 'duplicates', onSelect: () => navigate({ name: 'duplicates' }) },
      // In Chrome sul telefono i brani non suonano: l'app sì.
      ...(isAndroidBrowser
        ? [{ label: "Scarica l'app per Android", icon: 'upload' as const, onSelect: () => location.assign(ANDROID_APP_URL) }]
        : []),
      { label: 'Esci da pCloud', icon: 'logout', danger: true, onSelect: () => void logout() },
    ],
    details,
  )
}

function SearchBox({ route }: { route: Route }) {
  const input = useRef<HTMLInputElement>(null)
  const searching = route.name === 'search'

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === '/') {
        event.preventDefault()
        input.current?.focus()
      } else if (event.key === ' ') {
        // Come in Spotify: lo spazio mette in pausa o riprende, anche subito dopo un clic su un brano o un pulsante
        // (altrimenti premerebbe di nuovo quel pulsante). Solo chi è arrivato al pulsante con Tab usa lo spazio
        // per premerlo; nei menu aperti lo spazio resta ai menu.
        const target = event.target instanceof Element ? event.target : null
        if (sheetOpen() || (tabbing && target?.closest('button, a, [role=button]'))) return
        event.preventDefault()
        if (!event.repeat) toggle()
      }
    }
    // Ci si muove con la tastiera da quando si preme Tab, col mouse da quando si clicca.
    let tabbing = false
    const onTab = (event: KeyboardEvent) => {
      if (event.key === 'Tab') tabbing = true
    }
    const onPointer = () => {
      tabbing = false
    }
    window.addEventListener('keydown', onTab, true)
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onTab, true)
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  return (
    <div className="search">
      <Icon name="search" size={18} />
      <input
        ref={input}
        type="search"
        enterKeyHint="search"
        placeholder="Cerca brani, artisti, cartelle"
        aria-label="Cerca nella libreria"
        value={searching ? route.query : ''}
        // Entrare nella ricerca aggiunge una voce alla cronologia; digitare la sostituisce.
        onFocus={() => !searching && navigate({ name: 'search', query: '' })}
        onChange={(event) => navigate({ name: 'search', query: event.target.value }, { replace: searching })}
        onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
      />
    </div>
  )
}

const sections: { route: Route; label: string; icon: IconName; match: Route['name'][] }[] = [
  { route: { name: 'folder', id: null }, label: 'Libreria', icon: 'music', match: ['folder', 'search'] },
  { route: { name: 'playlists' }, label: 'Playlist', icon: 'list', match: ['playlists', 'playlist'] },
  { route: { name: 'starred' }, label: 'Preferiti', icon: 'star', match: ['starred'] },
  { route: { name: 'tags' }, label: 'Tag', icon: 'tag', match: ['tags', 'tag'] },
  { route: { name: 'queue' }, label: 'Coda', icon: 'queue', match: ['queue'] },
  // Solo sul Mac, dove c'è il servizio che scarica da YouTube.
  ...(youtubeHere()
    ? [{ route: { name: 'youtube' } as Route, label: 'Da YouTube', icon: 'video' as IconName, match: ['youtube'] as Route['name'][] }]
    : // Altrove (telefono) si scrivono le canzoni da cercare: sul Mac stanno in "Da YouTube".
      [{ route: { name: 'wishlist' } as Route, label: 'Da cercare', icon: 'video' as IconName, match: ['wishlist'] as Route['name'][] }]),
]

function SidePlaylists({ route }: { route: Route }) {
  const lists = useStore(playlistsStore, (state) => state.lists)
  const open = useStore(openGroupsStore)
  const { groups, loose } = useMemo(() => groupPlaylists(lists), [lists])
  const currentId = route.name === 'playlist' ? route.id : null
  const currentGroup = lists.find((list) => list.id === currentId)?.group ?? null

  // Aprendo una playlist di un gruppo, il gruppo si apre a lato.
  useEffect(() => {
    if (currentGroup) setGroupOpen(currentGroup, true)
  }, [currentId, currentGroup])

  // Brani trascinati dalla pagina: ogni playlist li accetta, un gruppo chiuso si apre se ci si ferma sopra.
  // Una playlist trascinata: la accettano i gruppi (l'intestazione e le playlist che contiene).
  const targets = useDropTargets()
  const { dragged, over, target } = targets
  const tracks = dragged?.kind === 'tracks' ? dragged : null
  const moving = dragged?.kind === 'playlist' ? dragged : null
  const openTimer = useRef(0)
  useEffect(() => {
    if (!dragged) clearTimeout(openTimer.current)
  }, [dragged])

  /** Rilasciare una playlist nel gruppo, se non ci sta già. */
  const intoGroup = (group: string) =>
    moving && moving.group !== group ? () => moveToGroup([moving.id], group) : null

  const groupTarget = (group: string, expanded: boolean) =>
    tracks
      ? target(`g${group}`, null, {
          enter: () => {
            clearTimeout(openTimer.current)
            if (!expanded) openTimer.current = window.setTimeout(() => setGroupOpen(group, true), 500)
          },
          leave: () => clearTimeout(openTimer.current),
        })
      : target(`g${group}`, intoGroup(group))

  const newPlaylistWith = async (ids: number[], label: string) => {
    const id = await createPlaylistFlow(ids.length > 1 ? label : '')
    if (id !== null) await addTracksTo(id, ids)
  }

  const link = (list: Playlist) => (
    <a
      key={list.id}
      href={routeHref({ name: 'playlist', id: list.id })}
      className={[list.group && 'nested', list.id === currentId && 'current', over === `p${list.id}` && tracks && 'drop-over']
        .filter(Boolean)
        .join(' ')}
      title={list.title}
      // Tasto destro: lo stesso menu del ⋯ (sposta, rinomina, elimina).
      onContextMenu={(event) => {
        event.preventDefault()
        openPlaylistMenu(list)
      }}
      {...dragPlaylist(list)}
      {...(tracks
        ? target(`p${list.id}`, () => void addTracksTo(list.id, tracks.ids))
        : list.group
          ? target(`g${list.group}`, intoGroup(list.group))
          : {})}
    >
      {list.title}
    </a>
  )

  return (
    <nav className={`side-lists${tracks ? ' dragging-tracks' : ''}`}>
      <DropZones targets={targets} newPlaylistWith={(ids, label) => void newPlaylistWith(ids, label)} />
      {groups.map((group) => {
        const expanded = isOpen(open, group.name)
        const key = `g${group.name}`
        const highlight = over === key ? (tracks ? ' drop-hover' : intoGroup(group.name) ? ' drop-over' : '') : ''
        return (
          <Fragment key={group.name}>
            <button
              className={`side-group${expanded ? ' open' : ''}${highlight}`}
              aria-expanded={expanded}
              onClick={() => toggleGroup(group.name)}
              onContextMenu={(event) => {
                event.preventDefault()
                openGroupMenu(group)
              }}
              {...groupTarget(group.name, expanded)}
            >
              <span className="disclosure">
                <Icon name="chevron" size={14} />
              </span>
              <span className="side-group-name">{group.name}</span>
            </button>
            {expanded && group.lists.map(link)}
          </Fragment>
        )
      })}
      {loose.map(link)}
    </nav>
  )
}

async function newPlaylist() {
  const id = await createPlaylistFlow()
  if (id !== null) navigate({ name: 'playlist', id })
}

function Sidebar({ route }: { route: Route }) {
  return (
    <aside className="sidebar">
      <a className="brand" href="#/">
        <img src="./favicon.svg" alt="" width="28" height="28" />
        musicx
      </a>
      <nav className="side-nav">
        {sections.map((section) => (
          <a
            key={section.label}
            href={routeHref(section.route)}
            className={section.match.includes(route.name) && route.name !== 'playlist' ? 'current' : ''}
          >
            <Icon name={section.icon} size={18} /> {section.label}
            {section.route.name === 'youtube' && <YtQueueCount />}
          </a>
        ))}
      </nav>
      <div className="side-title">
        Playlist
        <span className="side-title-actions">
          <button
            className="icon-button"
            aria-label="Nuovo gruppo di playlist"
            title="Nuovo gruppo di playlist"
            onClick={() => void newGroupFlow()}
          >
            <Icon name="folderPlus" size={18} />
          </button>
          <button className="icon-button" aria-label="Nuova playlist" title="Nuova playlist" onClick={() => void newPlaylist()}>
            <Icon name="plus" size={18} />
          </button>
        </span>
      </div>
      <SidePlaylists route={route} />
    </aside>
  )
}

function Tabs({ route }: { route: Route }) {
  return (
    <nav className="tabs">
      {sections.map((section) => (
        <a key={section.label} href={routeHref(section.route)} className={section.match.includes(route.name) ? 'current' : ''}>
          <Icon name={section.icon} />
          {section.label}
        </a>
      ))}
    </nav>
  )
}

const routeKey = (route: Route) => (route.name === 'search' ? 'search' : routeHref(route))

export function Main() {
  const route = useStore(routeStore)
  const refreshing = useStore(libraryStore, (state) => state.refreshing)
  const title = useStore(playerStore, (state) => (state.playing ? state.items[state.index]?.title : undefined))

  useEffect(() => {
    loadOpenGroups()
    startBackButton()
    initPlayer()
    restorePlaylists()
    restoreStarred()
    restoreTags()
    // I tag e il lavoro di importazione stanno sotto la cartella della musica: servono la libreria.
    void initLibrary().then(() => {
      // Sul Mac la coda di "Da YouTube" riparte da dove era.
      if (youtubeHere()) restoreYtQueue()
      return Promise.all([runImportJob(), loadTags()])
    })
    startLiveLibrary()
    void refreshPlaylists()
    void initAudioStore().then(initDownloads)
    accountEmail().then(
      (email) => (account = email),
      () => {},
    )
  }, [])

  useEffect(() => {
    document.title = title ? `▶ ${title} · musicx` : 'musicx'
  }, [title])

  // Chiudendo la finestra con brani ancora da scaricare il browser chiede conferma (riaprendo, la coda riparte).
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (pendingCount(ytQueueStore.get())) event.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  // Ogni pagina ricorda dove era arrivato lo scorrimento, così "indietro" riporta nello stesso punto.
  const content = useRef<HTMLElement>(null)
  const scrolls = useRef(new Map<string, number>())
  const key = routeKey(route)
  useLayoutEffect(() => {
    if (content.current) content.current.scrollTop = scrolls.current.get(key) ?? 0
  }, [key])

  return (
    <div className="app">
      <Sidebar route={route} />
      <header className="top">
        <SearchBox route={route} />
        {refreshing && <span className="spinner small" role="status" aria-label="Aggiorno la libreria" />}
        <button className="icon-button" aria-label="Menu dell'app" onClick={openAppMenu}>
          <Icon name="more" />
        </button>
      </header>
      <main
        className="content"
        ref={content}
        onScroll={(event) => scrolls.current.set(key, event.currentTarget.scrollTop)}
      >
        {route.name === 'folder' && <FolderView id={route.id} />}
        {route.name === 'search' && <SearchView query={route.query} />}
        {route.name === 'playlists' && <PlaylistsView />}
        {route.name === 'playlist' && <PlaylistView id={route.id} key={route.id} />}
        {route.name === 'queue' && <QueueView />}
        {route.name === 'storage' && <StorageView />}
        {route.name === 'duplicates' && <DuplicatesView />}
        {route.name === 'youtube' && <YouTubeView />}
        {route.name === 'starred' && <StarredView />}
        {route.name === 'wishlist' && <WishlistView />}
        {route.name === 'tags' && <TagsView />}
        {route.name === 'tag' && <TagView name={route.tag} key={route.tag} />}
      </main>
      <PlayerBar />
      <Tabs route={route} />
      <SheetHost />
    </div>
  )
}
