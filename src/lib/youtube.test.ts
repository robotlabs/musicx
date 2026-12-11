import { describe, expect, it } from 'vitest'
import { buildLibrary } from './library'
import type { RawMeta } from './pcloud'
import { guessFromTitle, homeFolder, matchesVideo, playlistIdIn, safeName } from './youtube'

describe('artista e titolo dal video', () => {
  it('"Artista - Titolo (Official Video)"', () => {
    expect(guessFromTitle('Daft Punk - One More Time (Official Video)', 'Daft Punk')).toEqual({ artist: 'Daft Punk', title: 'One More Time' })
    expect(guessFromTitle('Vasco Rossi - Albachiara (Testo / Lyrics)', 'Mamma Mia Music')).toEqual({ artist: 'Vasco Rossi', title: 'Albachiara' })
    expect(guessFromTitle('Vasco Rossi-Albachiara.', 'fablol97')).toEqual({ artist: 'Vasco Rossi', title: 'Albachiara.' })
  })

  it('senza trattino: il canale fa da artista', () => {
    expect(guessFromTitle('Albachiara [Remastered]', 'Vasco Rossi - Topic')).toEqual({ artist: 'Vasco Rossi', title: 'Albachiara' })
  })

  it('pezzi separati da "|": vale quello col trattino, non la descrizione né il canale', () => {
    const title = 'DUNE Official Soundtrack | Herald of the Change - Hans Zimmer | WaterTower'
    expect(guessFromTitle(title, 'WaterTower Music')).toEqual({ artist: 'Herald of the Change', title: 'Hans Zimmer' })
    expect(guessFromTitle('Paul’s Dream | Dune Official Soundtrack | WaterTower', 'WaterTower Music')).toEqual({ artist: 'WaterTower Music', title: 'Paul’s Dream' })
  })

  it('"Titolo - Compositore": se la libreria conosce l\'artista li gira', () => {
    const library = buildLibrary({
      name: 'music',
      isfolder: true,
      folderid: 1,
      contents: [{ name: 'x.mp3', isfolder: false, fileid: 9, artist: 'Hans Zimmer' }],
    })
    const title = 'Dune Official Soundtrack | Ripples in the Sand – Hans Zimmer | WaterTower'
    expect(guessFromTitle(title, 'WaterTower Music', library)).toEqual({ artist: 'Hans Zimmer', title: 'Ripples in the Sand' })
  })

  it('il trattino con gli spazi conta prima di quello attaccato', () => {
    expect(guessFromTitle('Jay-Z - Empire State Of Mind', 'JayZVEVO')).toEqual({ artist: 'Jay-Z', title: 'Empire State Of Mind' })
  })

  it('nome del file senza caratteri vietati', () => {
    expect(safeName('AC/DC - Back in Black: Live?')).toBe('AC DC - Back in Black Live')
  })
})

describe('voce del catalogo giusta per il video', () => {
  const dune = { title: 'DUNE Official Soundtrack | Herald of the Change - Hans Zimmer | WaterTower', channel: 'WaterTower Music' }

  it('scarta un brano che col video non c\'entra', () => {
    expect(matchesVideo({ artist: 'Hans Zimmer', title: '1984' }, dune)).toBe(false)
  })

  it('accetta titolo e artista che compaiono nel video', () => {
    expect(matchesVideo({ artist: 'Hans Zimmer', title: 'Herald of the Change' }, dune)).toBe(true)
    expect(matchesVideo({ artist: 'Matia Bazar', title: 'Elettrochoc (Remastered)' }, { title: 'Elettrochoc', channel: 'Matia Bazar - Topic' })).toBe(true)
    expect(matchesVideo({ artist: 'Simon & Garfunkel', title: 'The Boxer' }, { title: 'Simon & Garfunkel - The Boxer (Audio)', channel: 'x' })).toBe(true)
  })

  it('stesso titolo ma un altro artista: no', () => {
    expect(matchesVideo({ artist: 'Mina', title: 'Voce' }, { title: 'Madame - VOCE (Sanremo 2021)', channel: 'Madame' })).toBe(false)
    // Neanche se l'album del singolo si chiama come il brano.
    expect(matchesVideo({ artist: 'Mina', title: 'Voce', album: 'Voce - Single' }, { title: 'Madame - VOCE', channel: 'Madame' })).toBe(false)
  })

  it('senza artista nel video basta l\'album, anche dal titolo della playlist', () => {
    const dream = { title: 'Dream of Arrakis | Dune OST', channel: 'Original Soundtrack' }
    const match = { artist: 'Hans Zimmer', title: 'Dream of Arrakis', album: 'Dune (Original Motion Picture Soundtrack)' }
    expect(matchesVideo(match, dream)).toBe(true)
    expect(matchesVideo(match, { title: 'Dream of Arrakis', channel: 'Original Soundtrack' })).toBe(false)
    expect(matchesVideo(match, { title: 'Dream of Arrakis', channel: 'Original Soundtrack' }, 'Dune (Soundtrack)')).toBe(true)
  })
})

describe('link di una playlist', () => {
  it('prende la lista dal link, non dal testo', () => {
    expect(playlistIdIn('https://www.youtube.com/playlist?list=PLBKadB95sF44EGq9wIjIKVr_kFPyqlCHY')).toBe('PLBKadB95sF44EGq9wIjIKVr_kFPyqlCHY')
    expect(playlistIdIn('https://youtube.com/watch?v=92UHxNergwE&list=OLAK5uy_abcdefghijk&index=2')).toBe('OLAK5uy_abcdefghijk')
    expect(playlistIdIn('dune soundtrack list=PLBKadB95sF44EGq9wIjIKVr')).toBeNull()
    expect(playlistIdIn('https://www.youtube.com/watch?v=92UHxNergwE')).toBeNull()
  })
})

describe('cartella dell\'artista', () => {
  const song = (fileid: number, artist?: string, album?: string): RawMeta => ({ name: `${fileid}.mp3`, isfolder: false, fileid, artist, album })
  const library = buildLibrary({
    name: 'music',
    isfolder: true,
    folderid: 1,
    contents: [
      { name: 'Vasco Rossi', isfolder: true, folderid: 2, contents: [song(21, 'Vasco Rossi')] },
      { name: 'misto', isfolder: true, folderid: 3, contents: [{ name: 'vasco rossi', isfolder: true, folderid: 4, contents: [song(41)] }] },
      { name: 'Daft Punk - Discovery', isfolder: true, folderid: 5, contents: [song(51, 'Daft Punk'), song(52, 'Daft Punk')] },
      {
        name: '[soundtrack]',
        isfolder: true,
        folderid: 6,
        contents: [
          { name: 'Angels and Demons OST - Hans Zimmer', isfolder: true, folderid: 7, contents: [1, 2, 3].map((n) => song(70 + n, 'Hans Zimmer', 'Angels & Demons')) },
          { name: 'dune', isfolder: true, folderid: 8, contents: [song(81, 'Hans Zimmer', 'Dune (Original Motion Picture Soundtrack)')] },
        ],
      },
    ],
  })

  it('preferisce la cartella con lo stesso nome appena sotto la radice', () => {
    expect(homeFolder(library, 'VASCO ROSSI')).toEqual({ id: 2, why: 'artist' })
  })

  it('altrimenti quella con più brani suoi', () => {
    expect(homeFolder(library, 'Daft Punk')).toEqual({ id: 5, why: 'artist' })
  })

  it('prima di tutto dove ha già lo stesso album', () => {
    expect(homeFolder(library, 'Hans Zimmer', 'Dune (Original Motion Picture Soundtrack)')).toEqual({ id: 8, why: 'album' })
  })

  it('non la cartella di un altro suo disco', () => {
    expect(homeFolder(library, 'Hans Zimmer', 'Wonder Woman 1984 (Original Motion Picture Soundtrack)')).toBeNull()
  })

  it('null se non c\'è', () => {
    expect(homeFolder(library, 'Franco Battiato')).toBeNull()
  })
})
