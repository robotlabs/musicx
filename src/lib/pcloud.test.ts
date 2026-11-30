import { beforeEach, describe, expect, it } from 'vitest'
import { authStore, setMemoryAuth } from './auth'
import { call, PCloudError, setTransport } from './pcloud'

describe("l'accesso a pCloud", () => {
  let userinfo: () => unknown

  beforeEach(() => {
    setMemoryAuth({ token: 't', host: 'eapi.pcloud.com', kind: 'oauth' })
    setTransport(async (method) => {
      if (method === 'userinfo') return userinfo()
      throw new PCloudError(1000, 'Log in required.')
    })
  })

  it('resta se pCloud rifiuta un metodo solo ma il token funziona', async () => {
    userinfo = () => ({ result: 0, email: 'a@b.c' })
    await expect(call('deletefolderrecursive', { folderid: 5 })).rejects.toThrow('Log in required.')
    expect(authStore.get().auth).not.toBeNull()
  })

  it('resta se manca la rete mentre si controlla', async () => {
    userinfo = () => {
      throw new PCloudError(-1, 'Rete non raggiungibile.')
    }
    await expect(call('listfolder')).rejects.toThrow('Log in required.')
    expect(authStore.get().auth).not.toBeNull()
  })

  it('si toglie solo se pCloud rifiuta anche userinfo, e dice quale chiamata', async () => {
    userinfo = () => {
      throw new PCloudError(2094, 'Invalid access_token.')
    }
    await expect(call('listfolder')).rejects.toThrow('Log in required.')
    expect(authStore.get()).toMatchObject({ auth: null, notice: expect.stringContaining('listfolder: errore 1000') })
  })
})
