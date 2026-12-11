import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildLibrary, libraryStore } from './library'
import { setTransport, type RawMeta } from './pcloud'
import { wishStore } from './wishlist'
import * as youtube from './youtube'
import { enqueue, removeQueued, removeWaiting, retryQueued, ytQueueStore, type Destination } from './ytQueue'

vi.mock('./youtube', async (importOriginal) => {
  const real = await importOriginal<typeof import('./youtube')>()
  return {
    ...real,
    findHelper: vi.fn(),
    startDownload: vi.fn(),
    nextJobStatus: vi.fn(),
    lookupSong: vi.fn(async () => []),
    jobStatus: vi.fn(),
    jobFile: vi.fn(async () => new Uint8Array([1, 2, 3])),
    forgetJob: vi.fn(async () => {}),
  }
})

const mocked = vi.mocked(youtube)
const video = (id: string): youtube.Video => ({ id, title: id, channel: 'canale', duration: 200, thumbnail: '' })
const misc: Destination = {
  kind: 'existing',
  trail: [
    { id: 1, name: 'Libreria' },
    { id: 2, name: '-misc' },
  ],
}

describe('coda di Da YouTube', () => {
  let files: RawMeta[]
  let next: number
  let deleted: number[]

  beforeEach(() => {
    vi.clearAllMocks()
    files = [{ name: 'Matia Bazar - Elettrochoc.mp3', isfolder: false, fileid: 50, parentfolderid: 2 }]
    next = 100
    deleted = []
    ytQueueStore.set([])
    wishStore.set({ items: [{ id: 77, text: 'elettrochoc' }], loaded: true, error: null })
    libraryStore.set({
      status: 'ready',
      library: buildLibrary({ name: 'music', isfolder: true, folderid: 1, contents: [{ name: '-misc', isfolder: true, folderid: 2, contents: [] }] }),
      error: null,
      refreshing: false,
    })
    mocked.findHelper.mockResolvedValue({ base: 'http://127.0.0.1:8621', ytdlp: 'x', ffmpeg: true, cookies: null, cast: true, version: 3 })
    let jobs = 0
    mocked.startDownload.mockImplementation(async () => `job${++jobs}`)
    mocked.nextJobStatus.mockImplementation(async (_job, since) =>
      since < 0
        ? { state: 'download', progress: 40, error: null, size: 0, stamp: 1 }
        : { state: 'ready', progress: 100, error: null, size: 3, stamp: 2 },
    )
    setTransport(async (method, params, _timeout, upload) => {
      switch (method) {
        case 'createfolderifnotexists': {
          const parent = Number(params.folderid)
          let made = files.find((entry) => entry.isfolder && entry.parentfolderid === parent && entry.name === params.name)
          if (!made) {
            made = { name: String(params.name), isfolder: true, folderid: next++, parentfolderid: parent }
            files.push(made)
          }
          return { result: 0, metadata: made }
        }
        case 'listfolder': {
          const parent = Number(params.folderid)
          return { result: 0, metadata: { name: '', isfolder: true, folderid: parent, contents: files.filter((entry) => entry.parentfolderid === parent) } }
        }
        case 'uploadfile': {
          const made: RawMeta = { name: upload!.name, isfolder: false, fileid: next++, parentfolderid: Number(params.folderid) }
          files.push(made)
          return { result: 0, metadata: [made] }
        }
        case 'deletefolder':
          deleted.push(Number(params.folderid))
          return { result: 0 }
      }
      throw new Error(`unexpected ${method}`)
    })
  })

  const settled = () =>
    vi.waitFor(() => expect(ytQueueStore.get().every((item) => item.state === 'done' || item.state === 'failed')).toBe(true))

  it('scarica uno alla volta, carica nella cartella scelta e toglie la voce da "Da cercare"', async () => {
    enqueue(video('aaaaaaaaaaa'), { artist: ' Matia Bazar ', title: 'Elettrochoc' }, misc, 77)
    enqueue(video('bbbbbbbbbbb'), { artist: 'Finesse', title: 'Gelosa' }, misc)
    await settled()
    const [first, second] = ytQueueStore.get()
    // C'era già un file con quel nome: non si sostituisce.
    expect(first).toMatchObject({ state: 'done', result: { name: 'Matia Bazar - Elettrochoc (2).mp3', folderId: 2, where: 'Libreria ▸ -misc' } })
    expect(second).toMatchObject({ state: 'done', result: { name: 'Finesse - Gelosa.mp3', folderId: 2 } })
    expect(mocked.startDownload).toHaveBeenCalledTimes(2)
    expect(mocked.forgetJob).toHaveBeenCalledWith('job1')
    expect(deleted).toEqual([77])
    expect(libraryStore.get().library?.tracks.has(first.result!.fileId)).toBe(true)
  })

  it("due brani di un artista nuovo finiscono nella stessa cartella nuova", async () => {
    const madame: Destination = { kind: 'new', parent: [{ id: 1, name: 'Libreria' }], name: 'Madame' }
    enqueue(video('ccccccccccc'), { artist: 'Madame', title: 'Sciccherie' }, madame)
    enqueue(video('ddddddddddd'), { artist: 'Madame', title: 'Voce' }, madame)
    await settled()
    expect(files.filter((entry) => entry.isfolder && entry.name === 'Madame')).toHaveLength(1)
    const [first, second] = ytQueueStore.get()
    expect(first.result?.folderId).toBe(second.result?.folderId)
    expect(first.result?.where).toBe('Libreria ▸ Madame')
  })

  it('un download non riuscito resta in coda col motivo, e "Riprova" lo rifà', async () => {
    mocked.nextJobStatus.mockResolvedValueOnce({ state: 'error', progress: 0, error: 'Video non disponibile', size: 0, stamp: 1 })
    enqueue(video('eeeeeeeeeee'), { artist: 'A', title: 'B' }, misc)
    enqueue(video('fffffffffff'), { artist: 'C', title: 'D' }, misc)
    await settled()
    const [broken, fine] = ytQueueStore.get()
    expect(broken).toMatchObject({ state: 'failed', error: 'Video non disponibile', job: null })
    expect(fine.state).toBe('done')
    retryQueued(broken.key)
    await settled()
    expect(ytQueueStore.get()[0].state).toBe('done')
  })

  it('se il caricamento non riesce, "Riprova" non riscarica', async () => {
    const original = mocked.jobFile.getMockImplementation()!
    mocked.jobFile.mockRejectedValueOnce(new Error('Il file non è arrivato (500).'))
    enqueue(video('ggggggggggg'), { artist: 'A', title: 'B' }, misc)
    await settled()
    expect(ytQueueStore.get()[0]).toMatchObject({ state: 'failed', job: 'job1' })
    mocked.jobFile.mockImplementation(original)
    mocked.jobStatus.mockResolvedValue({ state: 'ready', progress: 100, error: null, size: 3, stamp: 2 })
    retryQueued(ytQueueStore.get()[0].key)
    await settled()
    expect(ytQueueStore.get()[0].state).toBe('done')
    expect(mocked.startDownload).toHaveBeenCalledTimes(1)
  })

  it('da una playlist: titolo, artista e album giusti li chiede al catalogo quando tocca a lui', async () => {
    mocked.lookupSong.mockResolvedValue([
      { artist: 'Hans Zimmer', title: '1984', album: 'Wonder Woman 1984 (Original Motion Picture Soundtrack)' },
      { artist: 'Hans Zimmer', title: 'Dream of Arrakis', album: 'Dune (Original Motion Picture Soundtrack)', track: 1 },
    ])
    const dream = { ...video('iiiiiiiiiii'), title: 'Dream of Arrakis | Dune OST', channel: 'Original Soundtrack' }
    const strange = { ...video('jjjjjjjjjjj'), title: 'Qualcosa che il catalogo non ha', channel: 'Original Soundtrack' }
    enqueue(dream, { artist: 'Original Soundtrack', title: 'Dream of Arrakis' }, misc, null, { lookup: true, context: 'Dune (Soundtrack)' })
    enqueue(strange, { artist: 'Original Soundtrack', title: 'Qualcosa che il catalogo non ha' }, misc, null, { lookup: true })
    await settled()
    const [first, second] = ytQueueStore.get()
    expect(first).toMatchObject({ lookup: false, info: { artist: 'Hans Zimmer', album: 'Dune (Original Motion Picture Soundtrack)' } })
    expect(first.result?.name).toBe('Hans Zimmer - Dream of Arrakis.mp3')
    expect(mocked.startDownload).toHaveBeenCalledWith('iiiiiiiiiii', expect.objectContaining({ artist: 'Hans Zimmer', track: 1 }))
    // Niente di sicuro nel catalogo: restano quelli presi dal titolo del video.
    expect(second.result?.name).toBe('Original Soundtrack - Qualcosa che il catalogo non ha.mp3')
  })

  it('"Togli quelli in attesa" lascia quello in corso', async () => {
    mocked.findHelper.mockResolvedValue(null)
    enqueue(video('kkkkkkkkkkk'), { artist: 'A', title: 'B' }, misc)
    enqueue(video('lllllllllll'), { artist: 'C', title: 'D' }, misc)
    ytQueueStore.set((items) => items.map((item, index) => (index === 0 ? { ...item, state: 'done' } : item)))
    removeWaiting()
    expect(ytQueueStore.get().map((item) => item.video.id)).toEqual(['kkkkkkkkkkk'])
  })

  it('col servizio spento la coda aspetta invece di fallire', async () => {
    mocked.findHelper.mockResolvedValue(null)
    enqueue(video('hhhhhhhhhhh'), { artist: 'A', title: 'B' }, misc)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ytQueueStore.get()[0].state).toBe('waiting')
    expect(mocked.startDownload).not.toHaveBeenCalled()
    removeQueued(ytQueueStore.get()[0].key)
    expect(ytQueueStore.get()).toEqual([])
  })
})
