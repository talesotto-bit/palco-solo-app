/**
 * Login do comprador (e-mail da compra + senha). O servidor é /api/acesso.
 * O token fica guardado no aparelho: sem internet o app continua abrindo com o último acesso conferido.
 * Com internet, a cada abertura o app confere se o acesso continua valendo (reembolso, troca de senha, limite de aparelhos).
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useUnlocks, type Feature } from './unlocks'

interface AccessState {
  token: string | null
  email: string | null
  checkedAt: number
  setSession: (token: string, email: string, features: Feature[]) => void
  clear: () => void
}

export const useAccess = create<AccessState>()(
  persist(
    (set) => ({
      token: null,
      email: null,
      checkedAt: 0,
      setSession: (token, email, features) => {
        useUnlocks.getState().setFeatures(features)
        set({ token, email, checkedAt: Date.now() })
      },
      clear: () => {
        useUnlocks.getState().setFeatures([])
        set({ token: null, email: null, checkedAt: 0 })
      },
    }),
    { name: 'access-v1' }
  )
)

/**
 * Chave de virada: com VITE_EXIGIR_LOGIN=nao na Vercel o app continua aberto (servidor e webhooks já funcionando,
 * compradores sendo importados). Sem a variável, o login vale para todos.
 */
export const LOGIN_REQUIRED = import.meta.env.VITE_EXIGIR_LOGIN !== 'nao'

// sem login não há recurso comprado neste aparelho (os links antigos de ativação deixaram de valer)
if (LOGIN_REQUIRED && !useAccess.getState().token) useUnlocks.getState().setFeatures([])

/** Identificador deste aparelho (o limite é de 3 aparelhos por compra) */
export function deviceId(): string {
  const KEY = 'pt-aparelho'
  try {
    let id = localStorage.getItem(KEY)
    if (!id) {
      id = (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`)
      localStorage.setItem(KEY, id)
    }
    return id
  } catch {
    return 'sem-armazenamento'
  }
}

export function deviceName(): string {
  const ua = navigator.userAgent
  const so = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : 'Outro'
  const nav = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /Firefox\//.test(ua) ? 'Firefox' : ''
  return [so, nav].filter(Boolean).join(' · ')
}

export interface AccessReply {
  ok?: boolean
  erro?: string
  token?: string
  email?: string
  recursos?: Feature[]
  pedeFone?: boolean
  semSenha?: boolean
  limite?: boolean
}

async function call(a: string, body?: object): Promise<{ status: number; data: AccessReply }> {
  const token = useAccess.getState().token
  const res = await fetch(`/api/acesso?a=${a}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  })
  const data = (await res.json().catch(() => ({}))) as AccessReply
  return { status: res.status, data }
}

/** Entrar (modo 'entrar') ou criar/trocar a senha (modo 'criar') */
export async function login(mode: 'entrar' | 'criar', fields: { email: string; senha: string; fone4?: string }): Promise<AccessReply> {
  try {
    const { data } = await call(mode, { ...fields, aparelho: deviceId(), nomeAparelho: deviceName() })
    if (data.ok && data.token && data.email) useAccess.getState().setSession(data.token, data.email, data.recursos ?? [])
    return data
  } catch {
    return { erro: 'Sem conexão com a internet. Conecte e tente de novo.' }
  }
}

/** Confere o acesso no servidor. 'negado' = sessão encerrada ou compra cancelada; 'offline' = não deu para conferir */
export async function checkAccess(): Promise<'ok' | 'negado' | 'offline'> {
  if (!useAccess.getState().token) return 'negado'
  try {
    const { status, data } = await call('eu')
    if (status === 401 || status === 403) { useAccess.getState().clear(); return 'negado' }
    if (data.ok) {
      useUnlocks.getState().setFeatures(data.recursos ?? [])
      useAccess.setState({ checkedAt: Date.now() })
      return 'ok'
    }
    return 'offline'
  } catch {
    return 'offline'
  }
}

export async function logout() {
  try { await call('sair', {}) } catch { /* sai deste aparelho mesmo sem internet */ }
  useAccess.getState().clear()
}
