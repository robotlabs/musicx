// "Da YouTube", solo sul Mac: la pagina parla col servizio locale (helper/youtube-helper.mjs), che
// cerca su YouTube, scarica l'audio e lo converte in mp3 con tag e copertina; poi la pagina lo carica
// su pCloud, nella cartella dell'artista.

import { normalize, type Library, type Track } from './library'

const FIRST_PORT = 8621
const LAST_PORT = 8630

/** Sul Mac (non sul telefono, dove il servizio non c'è). */
export const youtubeHere = () =>
  typeof navigator !== 'undefined' && /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2

export interface HelperInfo {
  base: string
  ytdlp: string | null
  ffmpeg: boolean
  cookies: string | null
  /** Sa fare da ponte verso le casse ("Trasmetti"): le versioni vecchie no. */
  cast: boolean
  /** Dalla 3 sa rispondere quando un lavoro cambia, invece di farsi chiedere a intervalli. */
  version: number
}

let found: HelperInfo | null = null

/** Il servizio sul Mac, se risponde (prova le porte su cui può essere). */
export async function findHelper(): Promise<HelperInfo | null> {
  if (found) {
    try {
      await health(found.base)
      return found
    } catch {
      found = null
    }
  }
  const ports = Array.from({ length: LAST_PORT - FIRST_PORT + 1 }, (_, i) => FIRST_PORT + i)
  const answers = await Promise.all(
    ports.map(async (port) => {
      const base = `http://127.0.0.1:${port}`
      try {
        return { base, ...(await health(base)) }
      } catch {
        return null
      }
    }),
  )
  // Se ne rispondono due (una copia nuova in prova accanto a quella installata) vince quella che trasmette.
  found = answers.find((answer) => answer?.cast) ?? answers.find((answer) => answer !== null) ?? null
  return found
}

/** Il servizio sul Mac: l'ultimo trovato, o lo cerca. */
export const helperBase = async () => (found ?? (await findHelper()))?.base ?? null

async function health(base: string): Promise<Omit<HelperInfo, 'base'>> {
  const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2500) })
  const data = (await response.json()) as { app?: string } & Partial<Omit<HelperInfo, 'base'>>
  if (data.app !== 'musicx-helper') throw new Error('non è il servizio di musicx')
  return { ytdlp: data.ytdlp ?? null, ffmpeg: !!data.ffmpeg, cookies: data.cookies ?? null, cast: !!data.cast, version: data.version ?? 1 }
}

async function ask<T>(path: string, init?: RequestInit): Promise<T> {
  const helper = found ?? (await findHelper())
  if (!helper) throw new Error('Il servizio YouTube sul Mac non risponde.')
  const response = await fetch(`${helper.base}${path}`, init)
  const data = (await response.json()) as T & { error?: string }
  if (!response.ok) throw new Error(data.error ?? `Il servizio ha risposto ${response.status}.`)
  return data
}

export interface Video {
  id: string
  title: string
  channel: string
  duration: number | null
  thumbnail: string
}

export interface SongInfo {
  artist: string
  title: string
  album?: string | null
  track?: number | null
  year?: string | null
  cover?: string | null
}

export const searchVideos = async (query: string) => (await ask<{ results: Video[] }>(`/search?q=${encodeURIComponent(query)}`)).results

/** Una playlist trovata cercando (anche un album intero). */
export interface Playlist {
  id: string
  title: string
  channel: string
  thumbnail: string | null
}

export interface PlaylistVideos extends Playlist {
  videos: Video[]
}

/** Le playlist ci sono dal servizio versione 4. */
export const playlistsHere = (helper: HelperInfo) => helper.version >= 4

export const searchPlaylists = async (query: string) =>
  (await ask<{ results: Playlist[] }>(`/playlists?q=${encodeURIComponent(query)}`)).results

export const playlistVideos = async (id: string): Promise<PlaylistVideos> => ({
  thumbnail: null,
  ...(await ask<Omit<PlaylistVideos, 'thumbnail'>>(`/playlist?id=${encodeURIComponent(id)}`)),
})

/** L'id della playlist in un link incollato ("…/playlist?list=PL…", "…watch?v=…&list=…"). */
export function playlistIdIn(text: string): string | null {
  if (!/^https?:\/\//i.test(text.trim())) return null
  return /[?&]list=([\w-]{10,64})/.exec(text)?.[1] ?? null
}

/** Artista, titolo, album, numero e copertina "giusti" dal catalogo di iTunes. */
export const lookupSong = async (query: string) => (await ask<{ results: SongInfo[] }>(`/lookup?q=${encodeURIComponent(query)}`)).results

export const startDownload = async (videoId: string, info: SongInfo) =>
  (
    await ask<{ id: string }>('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId, ...info }),
    })
  ).id

export interface JobStatus {
  state: 'queued' | 'download' | 'convert' | 'tag' | 'ready' | 'error'
  progress: number
  error: string | null
  size: number
  /** Cresce a ogni cambiamento (servizio dalla versione 3). */
  stamp?: number
}

export const jobStatus = (id: string) => ask<JobStatus>(`/jobs/${id}`)

/**
 * Lo stato del lavoro appena cambia dopo `since` (al massimo dopo 25 secondi). Col servizio vecchio
 * chiede a intervalli. Niente timer finché il servizio è nuovo: in secondo piano il browser li rallenta.
 */
export async function nextJobStatus(id: string, since: number): Promise<JobStatus> {
  const helper = found ?? (await findHelper())
  if (helper && helper.version >= 3) return ask<JobStatus>(`/jobs/${id}?since=${since}`)
  if (since >= 0) await new Promise((resolve) => setTimeout(resolve, 700))
  const status = await jobStatus(id)
  return { ...status, stamp: since + 1 }
}

export async function jobFile(id: string): Promise<Uint8Array> {
  const helper = found ?? (await findHelper())
  if (!helper) throw new Error('Il servizio YouTube sul Mac non risponde.')
  const response = await fetch(`${helper.base}/jobs/${id}/file`)
  if (!response.ok) throw new Error(`Il file non è arrivato (${response.status}).`)
  return new Uint8Array(await response.arrayBuffer())
}

export const forgetJob = (id: string) => ask(`/jobs/${id}`, { method: 'DELETE' }).catch(() => {})

// --- Nomi ---

const plain = (text: string) => normalize(text).replace(/[^a-z0-9]+/g, ' ').trim()

/** Tra parentesi, cose che non sono il titolo: "(Official Video)", "[Remastered]"… */
const BRACKET_NOISE = /[([](?:[^)\]]*\b(?:official|video|audio|lyrics?|testo|visuali[sz]er|hd|hq|4k|remaster(?:ed)?|live|clip)\b[^)\]]*)[)\]]/gi
/** Un pezzo del titolo che descrive il video, non il brano: "DUNE Official Soundtrack", "Full Album". */
const SEGMENT_NOISE = /\b(?:official|soundtrack|ost|full album|lyrics?|testo|video|audio|visuali[sz]er)\b/i
const SPACED_DASH = /\s+[-–—]\s+/
const TIGHT_DASH = /\s*[-–—]\s*(?=[A-ZÀ-Ý])/

/** Ha già brani con questo artista (dal tag). */
function knownArtist(library: Library, name: string): boolean {
  const wanted = plain(name)
  if (!wanted) return false
  for (const track of library.tracks.values()) if (track.artist && plain(track.artist) === wanted) return true
  return false
}

/**
 * Artista e titolo dal titolo del video: "Artista - Titolo (Official Video)". Con pezzi separati da "|"
 * ("DUNE Official Soundtrack | Herald of the Change - Hans Zimmer | WaterTower") vale quello col
 * trattino; il nome del canale e le descrizioni del video restano fuori. Se la libreria conosce come
 * artista la parte dopo il trattino (e non quella prima), sono al contrario: "Titolo - Compositore".
 */
export function guessFromTitle(videoTitle: string, channel: string, library?: Library): { artist: string; title: string } {
  const segments = videoTitle
    .replace(BRACKET_NOISE, ' ')
    .split(/\s*[|｜]\s*/)
    .map((segment) => segment.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  // "WaterTower" del canale "WaterTower Music": né artista né titolo.
  const channelWords = `${plain(channel)} `
  const useful = segments.filter((segment) => !(plain(segment) && channelWords.startsWith(`${plain(segment)} `)))
  const candidates = useful.length ? useful : segments
  const dashed = candidates.find((segment) => SPACED_DASH.test(segment)) ?? candidates.find((segment) => TIGHT_DASH.test(segment))
  let guess: { artist: string; title: string }
  if (dashed) {
    // "Jay-Z - Song": il trattino con gli spazi conta prima di quello attaccato.
    const parts = dashed.split(SPACED_DASH.test(dashed) ? SPACED_DASH : TIGHT_DASH)
    guess = { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() }
  } else {
    const artist = channel.replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim()
    guess = { artist, title: candidates.find((segment) => !SEGMENT_NOISE.test(segment)) ?? candidates[0] ?? videoTitle.trim() }
  }
  if (library && knownArtist(library, guess.title) && !knownArtist(library, guess.artist)) return { artist: guess.title, title: guess.artist }
  return guess
}

/** Il titolo senza aggiunte: "Elettrochoc (Remastered 2011)", "Song - Live" → "elettrochoc", "song". */
const core = (title: string) => plain(title.replace(/\s*[([][^)\]]*[)\]]/g, ' ').replace(/\s+[-–—]\s+.*$/, ''))
const containsWords = (text: string, words: string) => words.length > 0 && ` ${text} `.includes(` ${words} `)

/**
 * Questa voce del catalogo è proprio il brano del video? Il titolo deve comparire nel titolo del video
 * (o nel canale), e così almeno uno degli artisti o l'album, anche solo nel titolo della playlist da cui
 * viene (`context`): "Dream of Arrakis | Dune OST" del canale "Original Soundtrack" non nomina Hans
 * Zimmer, ma "Dune" sì. Se no la ricerca ha trovato altro (per "DUNE Official Soundtrack" iTunes dava
 * "1984" di Wonder Woman) e non si riempie niente da solo.
 */
export function matchesVideo(match: SongInfo, video: Pick<Video, 'title' | 'channel'>, context = ''): boolean {
  const title = core(match.title)
  if (!containsWords(plain(`${video.title} ${video.channel}`), title)) return false
  const text = plain(`${video.title} ${video.channel} ${context}`)
  const artists = match.artist
    .split(/\s*(?:,|&|\+|\/|\bfeat\.?|\bft\.?|\bwith\b|\bx\b)\s*/i)
    .map(plain)
    .filter(Boolean)
  if (artists.length === 0 || artists.some((artist) => containsWords(text, artist))) return true
  // L'album di un singolo si chiama come il brano: lì non dice niente di più.
  const album = core(match.album ?? '')
  return album !== title && containsWords(text, album)
}

/** Un nome di file accettato da pCloud e dal Finder. */
export const safeName = (text: string) =>
  text
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')

export interface Home {
  id: number
  /** Ci sono già altri brani dello stesso album, o è la cartella dell'artista. */
  why: 'album' | 'artist'
}

/**
 * Dove sta già la sua musica: la cartella con altri brani suoi dello stesso album; se no quella che si
 * chiama come l'artista (meglio se appena sotto la radice); se no quella con più brani suoi, ma non la
 * cartella di un altro suo disco (per un brano di "Dune", non "Angels and Demons OST"). null se niente.
 */
export function homeFolder(library: Library, artist: string, album?: string | null): Home | null {
  const wanted = plain(artist)
  if (!wanted) return null
  const wantedAlbum = plain(album ?? '')
  const mine = [...library.tracks.values()].filter((track) => track.artist && plain(track.artist) === wanted)

  if (wantedAlbum) {
    const best = mostIn(mine.filter((track) => track.album && plain(track.album) === wantedAlbum))
    if (best !== null) return { id: best, why: 'album' }
  }

  const named = [...library.folders.values()].filter((folder) => folder.id !== library.rootId && plain(folder.name) === wanted)
  if (named.length) {
    const best = named.sort((a, b) => Number(b.parent === library.rootId) - Number(a.parent === library.rootId) || b.total - a.total)[0]
    return { id: best.id, why: 'artist' }
  }

  // La cartella di un disco solo (tutti i brani suoi con lo stesso album, un altro) non è la sua.
  const albums = new Map<number, Set<string>>()
  for (const track of mine) {
    const set = albums.get(track.parent) ?? new Set<string>()
    set.add(track.album ? plain(track.album) : '')
    albums.set(track.parent, set)
  }
  const otherRecord = (folder: number) => {
    const set = albums.get(folder)!
    return wantedAlbum !== '' && set.size === 1 && !set.has('')
  }
  const best = mostIn(mine.filter((track) => !otherRecord(track.parent)))
  return best === null ? null : { id: best, why: 'artist' }
}

/** La cartella che ha più brani tra questi. */
function mostIn(tracks: Track[]): number | null {
  const counts = new Map<number, number>()
  for (const track of tracks) counts.set(track.parent, (counts.get(track.parent) ?? 0) + 1)
  let best: number | null = null
  for (const [folder, count] of counts) if (best === null || count > counts.get(best)!) best = folder
  return best
}
