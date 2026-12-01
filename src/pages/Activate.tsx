import { useEffect, useState } from 'react'
import { Navigate, useParams } from 'react-router-dom'
import { CheckCircle2, KeyRound } from 'lucide-react'
import { useAccess, LOGIN_REQUIRED } from '@/lib/access'
import { useUnlocks, LEGACY_CODES, type Feature } from '@/lib/unlocks'

const LABEL: Record<Feature, { label: string; path: string }> = {
  app: { label: 'Power Tom', path: '/app/library' },
  pedidos: { label: 'Pedidos e Gorjeta via Pix', path: '/app/pedidos' },
  multipistas: { label: 'Pacote Multipistas', path: '/app/library' },
}

/**
 * Links antigos de ativação (app.powertombrasil.com/ativar/<código>), que iam no e-mail da compra.
 * Com o login obrigatório: quem já entrou vai para o app (os recursos vêm do servidor); quem não entrou vai criar a senha.
 * Antes da virada (VITE_EXIGIR_LOGIN=nao): o código ainda libera o recurso neste aparelho, como sempre foi.
 */
export default function Activate() {
  const { code = '' } = useParams()
  const token = useAccess(s => s.token)
  const [legacy, setLegacy] = useState<Feature | null>(null)

  useEffect(() => {
    if (LOGIN_REQUIRED) return
    const f = LEGACY_CODES[code.trim().toLowerCase()]
    if (!f) return
    const u = useUnlocks.getState()
    if (!u.has(f)) u.setFeatures([...u.features, f])
    setLegacy(f)
  }, [code])

  if (legacy) {
    return (
      <div className="min-h-dvh bg-[#0d0d0d] text-white flex items-center justify-center p-6 text-center">
        <div className="max-w-sm">
          <CheckCircle2 className="h-14 w-14 mx-auto text-[hsl(var(--primary))]" />
          <h1 className="mt-3 text-2xl font-black">{LABEL[legacy].label} ativado!</h1>
          <p className="mt-3 text-sm text-white/55">Já está liberado neste aparelho. Se usar outro celular ou computador, abra o mesmo link nele também.</p>
          <a href={LABEL[legacy].path} className="mt-6 flex h-12 w-full items-center justify-center rounded-full bg-[hsl(var(--primary))] text-black font-bold">Abrir o app</a>
        </div>
      </div>
    )
  }
  if (!LOGIN_REQUIRED && LEGACY_CODES[code.trim().toLowerCase()]) return null
  if (token) return <Navigate to="/app/library" replace />
  return (
    <div className="min-h-dvh bg-[#0d0d0d] text-white flex items-center justify-center p-6 text-center">
      <div className="max-w-sm">
        <KeyRound className="h-14 w-14 mx-auto text-[hsl(var(--primary))]" />
        <h1 className="mt-3 text-2xl font-black">Agora o acesso é com login</h1>
        <p className="mt-3 text-white/80">Para proteger a sua compra, o Power Tom passou a ter login. Use o mesmo e-mail da compra e crie a sua senha: leva 30 segundos.</p>
        <a href="/entrar?modo=criar" className="mt-6 flex h-12 w-full items-center justify-center rounded-full bg-[hsl(var(--primary))] text-black font-bold">Criar minha senha</a>
        <a href="/entrar" className="mt-3 inline-block text-sm text-white/60 underline underline-offset-4">Já tenho senha: entrar</a>
      </div>
    </div>
  )
}
