import { useEffect } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { useAccess, checkAccess, LOGIN_REQUIRED } from '@/lib/access'
import { useTrial } from '@/lib/trial'

/**
 * Trava das telas do app: só entra quem fez login com o e-mail da compra.
 * Exceção: o teste grátis (/experimente), que já fica limitado a 4 músicas.
 * Com internet, confere o acesso a cada abertura; sem internet, vale o último login.
 */
export function AccessGate({ children }: { children: React.ReactNode }) {
  const token = useAccess(s => s.token)
  const trial = useTrial(s => s.active)
  const location = useLocation()
  const navigate = useNavigate()

  useEffect(() => {
    if (!token) return
    void checkAccess().then(r => {
      if (r === 'negado') {
        toast.error('Sua sessão terminou. Entre de novo com o e-mail da compra.')
        navigate('/entrar', { replace: true })
      }
    })
    // confere só ao abrir o app (ou trocar de conta), não a cada tela
  }, [token, navigate])

  if (LOGIN_REQUIRED && !token && !trial) {
    const volta = encodeURIComponent(location.pathname + location.search)
    return <Navigate to={`/entrar?volta=${volta}`} replace />
  }
  return <>{children}</>
}
