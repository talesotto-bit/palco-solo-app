import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'crypto'

/**
 * Acesso ao app por login (e-mail da compra + senha criada pelo comprador).
 *
 * /api/acesso?a=webhook&gw=lastlink&chave=<PAGAMENTO_WEBHOOK_CHAVE>   compra aprovada / reembolso (Lastlink)
 * /api/acesso?a=webhook&gw=cakto&chave=<PAGAMENTO_WEBHOOK_CHAVE>      idem (Cakto)
 * /api/acesso?a=criar     POST {email, fone4, senha, aparelho, nomeAparelho}   primeiro acesso / esqueci a senha
 * /api/acesso?a=entrar    POST {email, senha, aparelho, nomeAparelho}
 * /api/acesso?a=eu        GET  Authorization: Bearer <token>                    confere se o acesso continua valendo
 * /api/acesso?a=sair      POST Authorization: Bearer <token>
 * /api/acesso?a=admin&op=importar|ver|liberar|bloquear|zerar-aparelhos   header x-admin-key: <APP_ADMIN_KEY>
 *
 * Tudo fica no Redis (Upstash) com o prefixo ptapp:. Senha guardada só como hash (scrypt).
 * Um único arquivo de propósito: a Vercel conta cada arquivo de /api como uma função.
 */

const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || ''
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || ''
const SEGREDO = process.env.APP_AUTH_SECRET || ''
const CHAVE_WEBHOOK = process.env.PAGAMENTO_WEBHOOK_CHAVE || ''
const CHAVE_ADMIN = process.env.APP_ADMIN_KEY || ''
const MAX_APARELHOS = Number(process.env.APP_MAX_APARELHOS || 3)

type Recurso = 'app' | 'pedidos' | 'multipistas'
const RECURSOS: Recurso[] = ['app', 'pedidos', 'multipistas']

interface Aparelho { id: string; nome?: string; em: string; ultimo: string }
interface Pedido { id: string; gw: string; produto: string; evento: string; em: string; recursos: Recurso[] }
interface Comprador {
  email: string
  nome?: string
  telefone?: string
  recursos: Recurso[]
  bloqueado?: boolean
  pedidos: Pedido[]
  hash?: string
  sal?: string
  /** sobe a cada troca de senha: derruba os logins antigos */
  versao: number
  aparelhos: Aparelho[]
  criadoEm: string
  senhaEm?: string
}

// ---------------------------------------------------------------- Redis (REST da Upstash)
async function kv<T = unknown>(...cmd: (string | number)[]): Promise<T> {
  const r = await fetch(KV_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  })
  const j = (await r.json()) as { result?: T; error?: string }
  if (j.error) throw new Error(`redis: ${j.error}`)
  return j.result as T
}

const chave = (email: string) => `ptapp:comprador:${email}`
const normEmail = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '')
const soDigitos = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\D/g, '') : '')
const agora = () => new Date().toISOString()

async function ler(email: string): Promise<Comprador | null> {
  const raw = await kv<string | null>('GET', chave(email))
  return raw ? (JSON.parse(raw) as Comprador) : null
}
async function salvar(c: Comprador) {
  await kv('SET', chave(c.email), JSON.stringify(c))
}
function novo(email: string): Comprador {
  return { email, recursos: [], pedidos: [], versao: 1, aparelhos: [], criadoEm: agora() }
}

/** Limite de tentativas (conta por janela de tempo) */
async function dentroDoLimite(nome: string, max: number, segundos: number) {
  const n = await kv<number>('INCR', `ptapp:limite:${nome}`)
  if (n === 1) await kv('EXPIRE', `ptapp:limite:${nome}`, segundos)
  return n <= max
}

// ---------------------------------------------------------------- senha e token
function hashSenha(senha: string, sal = randomBytes(16).toString('hex')) {
  return { sal, hash: scryptSync(senha, sal, 32).toString('hex') }
}
function confereSenha(senha: string, c: Comprador) {
  if (!c.hash || !c.sal) return false
  const a = Buffer.from(hashSenha(senha, c.sal).hash, 'hex')
  const b = Buffer.from(c.hash, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}
const b64 = (s: string) => Buffer.from(s).toString('base64url')
const assina = (s: string) => createHmac('sha256', SEGREDO).update(s).digest('base64url')

function criaToken(c: Comprador, aparelho: string) {
  const corpo = b64(JSON.stringify({ e: c.email, d: aparelho, v: c.versao, t: Date.now() }))
  return `${corpo}.${assina(corpo)}`
}
function lerToken(token: string): { e: string; d: string; v: number } | null {
  const [corpo, sig] = token.split('.')
  if (!corpo || !sig) return null
  const esperado = Buffer.from(assina(corpo))
  const recebido = Buffer.from(sig)
  if (esperado.length !== recebido.length || !timingSafeEqual(esperado, recebido)) return null
  try { return JSON.parse(Buffer.from(corpo, 'base64url').toString()) } catch { return null }
}

// ---------------------------------------------------------------- produtos → recursos
const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
/** Pelo nome do produto na plataforma. Produto desconhecido conta como o app (oferta principal). */
function recursosDoProduto(nome: string): Recurso[] {
  const n = semAcento(nome)
  if (/multipista/.test(n)) return ['multipistas']
  if (/pedido|gorjeta|qr ?code/.test(n)) return ['pedidos']
  if (/agenda|kit|guia|som de banda|bonus|setlist/.test(n)) return []
  return ['app']
}

/** Lê um campo sem depender de maiúsculas (a Lastlink usa "Data"/"Buyer", a Cakto "data"/"customer") */
function campo(obj: unknown, ...caminho: string[]): unknown {
  let atual = obj
  for (const nome of caminho) {
    if (!atual || typeof atual !== 'object') return undefined
    const k = Object.keys(atual).find(x => x.toLowerCase() === nome.toLowerCase())
    atual = k ? (atual as Record<string, unknown>)[k] : undefined
  }
  return atual
}
const texto = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')

interface Evento { tipo: 'libera' | 'bloqueia' | 'ignora'; nomeEvento: string; email: string; nome: string; telefone: string; produtos: string[]; pedido: string }

function lerLastlink(corpo: unknown): Evento {
  const ev = texto(campo(corpo, 'Event'))
  const d = campo(corpo, 'Data')
  const produtos: string[] = []
  const lista = campo(d, 'Products')
  if (Array.isArray(lista)) for (const p of lista) { const n = texto(campo(p, 'Name')); if (n) produtos.push(n) }
  for (const n of [texto(campo(d, 'Product', 'Name')), texto(campo(d, 'Offer', 'Name'))]) if (n && !produtos.length) produtos.push(n)
  const tipo = ev === 'Purchase_Order_Confirmed' ? 'libera'
    : ev === 'Payment_Refund' || ev === 'Payment_Chargeback' ? 'bloqueia' : 'ignora'
  return {
    tipo, nomeEvento: ev, produtos,
    email: normEmail(campo(d, 'Buyer', 'Email')),
    nome: texto(campo(d, 'Buyer', 'Name')),
    telefone: soDigitos(campo(d, 'Buyer', 'PhoneNumber')),
    pedido: texto(campo(d, 'Purchase', 'PaymentId')) || texto(campo(corpo, 'Id')),
  }
}

function lerCakto(corpo: unknown): Evento {
  const ev = texto(campo(corpo, 'event'))
  const d = campo(corpo, 'data')
  const produtos = [texto(campo(d, 'product', 'name')) || texto(campo(d, 'offer', 'name'))].filter(Boolean)
  const tipo = ev === 'purchase_approved' ? 'libera'
    : ev === 'refund' || ev === 'chargeback' ? 'bloqueia' : 'ignora'
  return {
    tipo, nomeEvento: ev, produtos,
    email: normEmail(campo(d, 'customer', 'email')),
    nome: texto(campo(d, 'customer', 'name')),
    telefone: soDigitos(campo(d, 'customer', 'phone')),
    pedido: texto(campo(d, 'refId')) || texto(campo(d, 'id')),
  }
}

/** Recursos que ainda têm alguma compra válida (depois de um reembolso, só cai o que foi reembolsado) */
function recalcula(c: Comprador) {
  const ultimo = new Map<string, Pedido>()
  for (const p of c.pedidos) ultimo.set(`${p.gw}:${p.id}:${p.produto}`, p)
  const vale = [...ultimo.values()]
  const ativos = new Set<Recurso>()
  for (const p of vale) if (p.evento === 'libera') p.recursos.forEach(r => ativos.add(r))
  // reembolso de uma compra antiga (importada, sem pedido próprio) também tira o recurso,
  // a não ser que exista outra compra válida dele
  for (const p of vale) if (p.evento === 'bloqueia') for (const r of p.recursos) {
    if (!vale.some(q => q.evento === 'libera' && q.gw !== 'import' && q.recursos.includes(r))) ativos.delete(r)
  }
  c.recursos = RECURSOS.filter(r => ativos.has(r))
}

async function webhook(req: VercelRequest, res: VercelResponse) {
  const recebida = texto(req.query.chave)
  const ok = CHAVE_WEBHOOK && recebida.length === CHAVE_WEBHOOK.length
    && timingSafeEqual(Buffer.from(recebida), Buffer.from(CHAVE_WEBHOOK))
  if (!ok) return res.status(401).json({ erro: 'chave inválida' })
  // as plataformas conferem o endereço com GET/HEAD antes de salvar ou no botão "testar": responde que está vivo
  if (req.method !== 'POST') return res.status(200).json({ ok: true, ping: true })

  const gw = texto(req.query.gw)
  const corpo = req.body
  if (campo(corpo, 'IsTest') === true) return res.json({ ok: true, teste: true })
  const ev = gw === 'cakto' ? lerCakto(corpo) : gw === 'lastlink' ? lerLastlink(corpo) : null
  if (!ev) return res.status(400).json({ erro: 'gw deve ser lastlink ou cakto' })
  if (ev.tipo === 'ignora') return res.json({ ok: true, ignorado: ev.nomeEvento })
  if (!ev.email.includes('@')) {
    console.error('webhook sem e-mail', gw, ev.nomeEvento, JSON.stringify(corpo).slice(0, 400))
    return res.json({ ok: true, semEmail: true })
  }

  const c = (await ler(ev.email)) ?? novo(ev.email)
  if (ev.nome && !c.nome) c.nome = ev.nome.slice(0, 80)
  if (ev.telefone.length >= 8) c.telefone = ev.telefone.slice(-13)
  const produtos = ev.produtos.length ? ev.produtos : ['Power Tom']
  for (const produto of produtos) {
    c.pedidos.push({ id: ev.pedido || 'sem-id', gw, produto: produto.slice(0, 80), evento: ev.tipo, em: agora(), recursos: recursosDoProduto(produto) })
  }
  c.pedidos = c.pedidos.slice(-40)
  recalcula(c)
  await salvar(c)
  console.log('webhook', gw, ev.tipo, ev.email, produtos.join(' + '), '→', c.recursos.join(','))
  return res.json({ ok: true, recursos: c.recursos })
}

// ---------------------------------------------------------------- comprador
function ipDe(req: VercelRequest) {
  return texto(req.headers['x-forwarded-for']).split(',')[0].trim() || 'sem-ip'
}
function registraAparelho(c: Comprador, id: string, nome: string) {
  const ja = c.aparelhos.find(a => a.id === id)
  if (ja) { ja.ultimo = agora(); return true }
  if (c.aparelhos.length >= MAX_APARELHOS) return false
  c.aparelhos.push({ id, nome: nome.slice(0, 60) || undefined, em: agora(), ultimo: agora() })
  return true
}
const resposta = (c: Comprador, token?: string) => ({ ok: true, email: c.email, nome: c.nome ?? null, recursos: c.recursos, ...(token ? { token } : {}) })

async function criar(req: VercelRequest, res: VercelResponse) {
  const b = req.body ?? {}
  const email = normEmail(b.email)
  const senha = texto(b.senha)
  const aparelho = texto(b.aparelho).slice(0, 64)
  if (!email.includes('@')) return res.status(400).json({ erro: 'Digite o e-mail que você usou na compra.' })
  if (senha.length < 6) return res.status(400).json({ erro: 'A senha precisa ter pelo menos 6 caracteres.' })
  if (!aparelho) return res.status(400).json({ erro: 'Aparelho não identificado. Recarregue a página.' })
  if (!(await dentroDoLimite(`ip:${ipDe(req)}`, 30, 3600)) || !(await dentroDoLimite(`criar:${email}`, 8, 3600)))
    return res.status(429).json({ erro: 'Muitas tentativas. Espere uma hora e tente de novo.' })

  const c = await ler(email)
  if (!c || !c.recursos.includes('app'))
    return res.status(404).json({ erro: 'Não encontramos uma compra aprovada com esse e-mail. Confira se é o mesmo e-mail da compra (às vezes chega com um erro de digitação) ou fale com o suporte.' })
  if (c.bloqueado) return res.status(403).json({ erro: 'Este acesso está bloqueado. Fale com o suporte.' })
  const fone = c.telefone ?? ''
  if (fone.length >= 8 && soDigitos(b.fone4) !== fone.slice(-4))
    return res.status(403).json({ erro: 'Os 4 últimos números do WhatsApp não batem com os da compra.', pedeFone: true })

  const { hash, sal } = hashSenha(senha)
  const trocou = !!c.hash
  c.hash = hash; c.sal = sal; c.senhaEm = agora()
  if (trocou) { c.versao += 1; c.aparelhos = [] }   // esqueci a senha: os outros aparelhos saem
  registraAparelho(c, aparelho, texto(b.nomeAparelho))
  await salvar(c)
  return res.json(resposta(c, criaToken(c, aparelho)))
}

async function entrar(req: VercelRequest, res: VercelResponse) {
  const b = req.body ?? {}
  const email = normEmail(b.email)
  const aparelho = texto(b.aparelho).slice(0, 64)
  if (!email.includes('@') || !aparelho) return res.status(400).json({ erro: 'Preencha o e-mail e a senha.' })
  if (!(await dentroDoLimite(`ip:${ipDe(req)}`, 30, 3600)) || !(await dentroDoLimite(`entrar:${email}`, 10, 900)))
    return res.status(429).json({ erro: 'Muitas tentativas. Espere 15 minutos e tente de novo.' })

  const c = await ler(email)
  if (!c || !c.recursos.includes('app'))
    return res.status(404).json({ erro: 'Não encontramos uma compra aprovada com esse e-mail.' })
  if (!c.hash) return res.status(409).json({ erro: 'Você ainda não criou sua senha. Toque em "Primeiro acesso".', semSenha: true })
  if (!confereSenha(texto(b.senha), c)) return res.status(401).json({ erro: 'Senha incorreta.' })
  if (c.bloqueado) return res.status(403).json({ erro: 'Este acesso está bloqueado. Fale com o suporte.' })
  if (!registraAparelho(c, aparelho, texto(b.nomeAparelho)))
    return res.status(403).json({ erro: `Sua conta já está em ${MAX_APARELHOS} aparelhos, que é o limite. Toque em "Esqueci a senha" para criar uma senha nova: este aparelho entra e os outros saem.`, limite: true })
  await salvar(c)
  return res.json(resposta(c, criaToken(c, aparelho)))
}

async function doToken(req: VercelRequest) {
  const t = texto(req.headers.authorization).replace(/^Bearer\s+/i, '')
  const dados = t ? lerToken(t) : null
  if (!dados) return null
  const c = await ler(dados.e)
  if (!c || c.versao !== dados.v || !c.aparelhos.some(a => a.id === dados.d)) return null
  return { c, aparelho: dados.d }
}

async function eu(req: VercelRequest, res: VercelResponse) {
  const s = await doToken(req)
  if (!s) return res.status(401).json({ erro: 'Sessão encerrada. Entre de novo.' })
  if (s.c.bloqueado || !s.c.recursos.includes('app')) return res.status(403).json({ erro: 'Acesso cancelado (reembolso ou bloqueio). Fale com o suporte.' })
  const ap = s.c.aparelhos.find(a => a.id === s.aparelho)
  // grava o "último uso" no máximo uma vez por dia
  if (ap && Date.now() - Date.parse(ap.ultimo) > 86_400_000) { ap.ultimo = agora(); await salvar(s.c) }
  return res.json(resposta(s.c))
}

async function sair(req: VercelRequest, res: VercelResponse) {
  const s = await doToken(req)
  if (s) { s.c.aparelhos = s.c.aparelhos.filter(a => a.id !== s.aparelho); await salvar(s.c) }
  return res.json({ ok: true })
}

// ---------------------------------------------------------------- administração
async function admin(req: VercelRequest, res: VercelResponse) {
  const recebida = texto(req.headers['x-admin-key'])
  const ok = CHAVE_ADMIN && recebida.length === CHAVE_ADMIN.length && timingSafeEqual(Buffer.from(recebida), Buffer.from(CHAVE_ADMIN))
  if (!ok) return res.status(401).json({ erro: 'chave de admin inválida' })
  const op = texto(req.query.op)
  const b = req.body ?? {}

  if (op === 'importar') {
    // [{email, nome?, telefone?, recursos?: ['app','pedidos','multipistas']}] — quem comprou antes do login
    const lista: unknown[] = Array.isArray(b.compradores) ? b.compradores : []
    let novos = 0, atualizados = 0, invalidos = 0
    for (const item of lista.slice(0, 2000)) {
      const email = normEmail(campo(item, 'email'))
      if (!email.includes('@')) { invalidos++; continue }
      const rec = (Array.isArray(campo(item, 'recursos')) ? campo(item, 'recursos') as string[] : ['app'])
        .filter((r): r is Recurso => RECURSOS.includes(r as Recurso))
      const existente = await ler(email)
      const c = existente ?? novo(email)
      const nome = texto(campo(item, 'nome')); const tel = soDigitos(campo(item, 'telefone'))
      if (nome && !c.nome) c.nome = nome.slice(0, 80)
      if (tel.length >= 8 && !c.telefone) c.telefone = tel.slice(-13)
      const imp = c.pedidos.find(p => p.gw === 'import')
      if (imp) imp.recursos = RECURSOS.filter(r => imp.recursos.includes(r) || rec.includes(r))
      else c.pedidos.unshift({ id: 'import', gw: 'import', produto: 'compra anterior ao login', evento: 'libera', em: agora(), recursos: rec })
      recalcula(c)
      await salvar(c)
      existente ? atualizados++ : novos++
    }
    return res.json({ ok: true, novos, atualizados, invalidos })
  }

  const email = normEmail(b.email ?? req.query.email)
  if (!email.includes('@')) return res.status(400).json({ erro: 'informe o email' })
  const c = await ler(email)
  if (op === 'ver') {
    if (!c) return res.status(404).json({ erro: 'não encontrado' })
    const { hash, sal, ...visivel } = c
    return res.json({ ...visivel, temSenha: !!hash })
  }
  if (op === 'liberar') {
    const alvo = c ?? novo(email)
    const rec = (Array.isArray(b.recursos) ? b.recursos : ['app']).filter((r: string): r is Recurso => RECURSOS.includes(r as Recurso))
    alvo.pedidos.push({ id: `manual-${Date.now()}`, gw: 'manual', produto: 'liberado pelo suporte', evento: 'libera', em: agora(), recursos: rec })
    if (b.telefone) alvo.telefone = soDigitos(b.telefone).slice(-13)
    alvo.bloqueado = false
    recalcula(alvo); await salvar(alvo)
    return res.json({ ok: true, recursos: alvo.recursos })
  }
  if (!c) return res.status(404).json({ erro: 'não encontrado' })
  if (op === 'bloquear') { c.bloqueado = true; c.versao += 1; c.aparelhos = []; await salvar(c); return res.json({ ok: true }) }
  if (op === 'zerar-aparelhos') { c.versao += 1; c.aparelhos = []; await salvar(c); return res.json({ ok: true }) }
  return res.status(400).json({ erro: 'op desconhecida' })
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (!KV_URL || !KV_TOKEN || !SEGREDO) return res.status(503).json({ erro: 'Acesso em manutenção. Tente de novo em alguns minutos.' })
  try {
    const a = texto(req.query.a)
    if (a === 'webhook') return await webhook(req, res)
    if (a === 'admin') return await admin(req, res)
    if (a === 'eu') return await eu(req, res)
    if (req.method !== 'POST') return res.status(405).json({ erro: 'use POST' })
    if (a === 'criar') return await criar(req, res)
    if (a === 'entrar') return await entrar(req, res)
    if (a === 'sair') return await sair(req, res)
    return res.status(400).json({ erro: 'ação desconhecida' })
  } catch (e: any) {
    console.error('acesso', e?.message || e)
    return res.status(500).json({ erro: 'Erro no servidor. Tente de novo.' })
  }
}
