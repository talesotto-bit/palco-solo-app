import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Loader2, Lock, Mail, Phone } from 'lucide-react'
import { login } from '@/lib/access'
import { SUPPORT_WHATSAPP } from '@/lib/support'

type Mode = 'entrar' | 'criar' | 'esqueci'

const TITLES: Record<Mode, { title: string; desc: string; cta: string }> = {
  entrar: { title: 'Entrar no Power Tom', desc: 'Use o e-mail da sua compra e a sua senha.', cta: 'Entrar' },
  criar: { title: 'Primeiro acesso', desc: 'Digite o e-mail que você usou na compra e crie a sua senha.', cta: 'Criar minha senha e entrar' },
  esqueci: { title: 'Criar uma senha nova', desc: 'Confirme o e-mail da compra e escolha uma senha nova. Os outros aparelhos saem da conta.', cta: 'Salvar senha nova e entrar' },
}

const input = 'w-full h-12 rounded-xl bg-white/[0.06] border border-white/10 pl-11 pr-3 text-[15px] outline-none focus:border-[hsl(var(--primary))]'

/** Tela de login: app.powertombrasil.com/entrar (?modo=criar para o primeiro acesso) */
export default function Entrar() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const [mode, setMode] = useState<Mode>(params.get('modo') === 'criar' ? 'criar' : 'entrar')
  const [email, setEmail] = useState(params.get('email') ?? '')
  const [senha, setSenha] = useState('')
  const [senha2, setSenha2] = useState('')
  const [fone4, setFone4] = useState('')
  const [askFone, setAskFone] = useState(false)
  const [busy, setBusy] = useState(false)
  const [erro, setErro] = useState('')
  const t = TITLES[mode]
  const novaSenha = mode !== 'entrar'

  const go = (m: Mode) => { setMode(m); setErro(''); setSenha(''); setSenha2('') }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setErro('')
    if (novaSenha && senha.length < 6) return setErro('A senha precisa ter pelo menos 6 caracteres.')
    if (novaSenha && senha !== senha2) return setErro('As duas senhas não são iguais.')
    setBusy(true)
    const r = await login(novaSenha ? 'criar' : 'entrar', { email: email.trim(), senha, fone4: fone4.trim() })
    setBusy(false)
    if (r.ok) {
      const volta = params.get('volta')
      navigate(volta && volta.startsWith('/app') ? volta : '/app/library', { replace: true })
      return
    }
    if (r.pedeFone) setAskFone(true)
    if (r.semSenha) go('criar')
    setErro(r.erro || 'Não foi possível entrar. Tente de novo.')
  }

  return (
    <div className="min-h-dvh bg-[#0d0d0d] text-white flex items-center justify-center p-5">
      <div className="w-full max-w-sm">
        <div className="text-center">
          <img src="/icons/icon-192.png" alt="" className="h-16 w-16 mx-auto rounded-2xl" />
          <h1 className="mt-4 text-2xl font-black">{t.title}</h1>
          <p className="mt-1.5 text-sm text-white/65">{t.desc}</p>
        </div>

        {mode === 'entrar' && (
          <div className="mt-5 rounded-2xl border border-[hsl(var(--primary))]/40 bg-[hsl(var(--primary))]/10 p-4">
            <p className="text-sm font-bold">Já comprou e é a sua primeira vez aqui?</p>
            <p className="mt-1 text-[13px] leading-snug text-white/70">
              O Power Tom agora tem login, para proteger a sua compra. Crie a sua senha com o e-mail da compra:
              leva 1 minuto e o seu acesso continua o mesmo.
            </p>
            <button type="button" onClick={() => go('criar')}
              className="mt-3 w-full h-11 rounded-full bg-[hsl(var(--primary))] text-black font-bold">Criar minha senha</button>
          </div>
        )}

        <form onSubmit={submit} className="mt-6 space-y-3">
          <label className="relative block">
            <Mail className="absolute left-3.5 top-3.5 h-5 w-5 text-white/40" />
            <input type="email" inputMode="email" autoComplete="email" required placeholder="E-mail da compra"
              value={email} onChange={e => setEmail(e.target.value)} className={input} />
          </label>

          {novaSenha && (askFone || mode === 'esqueci') && (
            <label className="relative block">
              <Phone className="absolute left-3.5 top-3.5 h-5 w-5 text-white/40" />
              <input inputMode="numeric" maxLength={4} placeholder="4 últimos números do seu WhatsApp"
                value={fone4} onChange={e => setFone4(e.target.value.replace(/\D/g, ''))} className={input} />
              <span className="mt-1 block text-xs text-white/45">O mesmo WhatsApp que você colocou na compra.</span>
            </label>
          )}

          <label className="relative block">
            <Lock className="absolute left-3.5 top-3.5 h-5 w-5 text-white/40" />
            <input type="password" autoComplete={novaSenha ? 'new-password' : 'current-password'} required
              placeholder={novaSenha ? 'Crie uma senha (mínimo 6)' : 'Senha'}
              value={senha} onChange={e => setSenha(e.target.value)} className={input} />
          </label>
          {novaSenha && (
            <label className="relative block">
              <Lock className="absolute left-3.5 top-3.5 h-5 w-5 text-white/40" />
              <input type="password" autoComplete="new-password" required placeholder="Repita a senha"
                value={senha2} onChange={e => setSenha2(e.target.value)} className={input} />
            </label>
          )}

          {erro && <p className="rounded-xl bg-red-500/10 border border-red-500/25 px-3 py-2.5 text-sm text-red-200">{erro}</p>}

          <button type="submit" disabled={busy}
            className="w-full h-12 rounded-full bg-[hsl(var(--primary))] text-black font-bold flex items-center justify-center gap-2 disabled:opacity-60">
            {busy && <Loader2 className="h-5 w-5 animate-spin" />} {t.cta}
          </button>
        </form>

        <div className="mt-5 space-y-2 text-center text-sm">
          {mode === 'entrar' ? (
            <button onClick={() => go('esqueci')} className="text-white/60 underline underline-offset-4">Esqueci a senha</button>
          ) : (
            <button onClick={() => go('entrar')} className="text-white/60 underline underline-offset-4">Já tenho senha: entrar</button>
          )}
        </div>

        <p className="mt-6 text-center text-xs text-white/40">
          Não lembra o e-mail da compra? Procure "Power Tom" na sua caixa de entrada (e no spam).
          {SUPPORT_WHATSAPP && <> Ou <a className="underline" target="_blank" rel="noopener noreferrer"
            href={`https://wa.me/${SUPPORT_WHATSAPP}?text=${encodeURIComponent('Olá! Preciso de ajuda para entrar no app Power Tom.')}`}>fale com o suporte</a>.</>}
          {' '}Suporte por e-mail: <a className="underline" href="mailto:suporte@powertombrasil.com">suporte@powertombrasil.com</a>
        </p>
      </div>
    </div>
  )
}
