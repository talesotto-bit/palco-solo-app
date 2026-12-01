/**
 * Recursos comprados: o app (oferta principal) e os extras (order bumps / upsells).
 * Desde o login (29/11/2026) quem diz o que está liberado é o servidor (/api/acesso), pelo e-mail da compra.
 * Os códigos de ativação antigos (app.powertombrasil.com/ativar/<código>) não liberam mais nada.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type Feature = 'pedidos' | 'multipistas' | 'app'

/** Página de compra de cada recurso (para quem ainda não tem) */
export const CHECKOUT: Record<Feature, string> = {
  pedidos: '', // saiu da venda em 01/12/2026 (era Cakto: https://pay.cakto.com.br/mjhxvqz_1239757); só quem já comprou usa
  multipistas: 'https://lastlink.com/p/CD50F5B5D', // Lastlink: "Pacote Multipistas" (desde 01/12/2026)
  app: 'https://lastlink.com/p/CFF251501', // Lastlink: Power Tom (oferta principal)
}

/** Preço mostrado dentro do app para quem ainda não tem o recurso */
export const PRICE: Record<Feature, string> = {
  pedidos: 'R$ 27',
  multipistas: 'R$ 67',
  app: 'R$ 47',
}

interface UnlockState {
  features: Feature[]
  /** lista que veio do servidor (substitui a do aparelho) */
  setFeatures: (f: Feature[]) => void
  has: (f: Feature) => boolean
}

export const useUnlocks = create<UnlockState>()(
  persist(
    (set, get) => ({
      features: [],
      setFeatures: (f) => set({ features: f.filter(x => x === 'app' || x === 'pedidos' || x === 'multipistas') }),
      has: (f) => get().features.includes(f),
    }),
    { name: 'unlocks-v1' }
  )
)

/**
 * Códigos antigos dos e-mails de entrega. Só valem enquanto o login não é obrigatório
 * (VITE_EXIGIR_LOGIN=nao): com o login ligado, quem libera é o servidor.
 */
export const LEGACY_CODES: Record<string, Feature> = {
  'pedidos-pix-7q4m2k': 'pedidos',
  'multipistas-k8r3vd': 'multipistas',
  // 'app-vitalicio-r7m4xq' (o link do app) foi SUSPENSO em 01/12/2026: era o link repassado pelo clone.
  // Quem abre esse link cai na tela "Agora o acesso é com login".
}