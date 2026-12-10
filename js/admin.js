/* =====================================================================
   Marquinho's Lanches — lógica do painel administrativo
   Depende de: backend-config.js (Supabase) e da biblioteca supabase-js
   ===================================================================== */
'use strict';

const cfg = window.ML_BACKEND || {};
const ready = cfg.url && cfg.anonKey && cfg.url.startsWith('https://') &&
  !cfg.url.includes('COLE_') && !cfg.anonKey.includes('COLE_') && window.supabase;

const $ = s => document.querySelector(s);
const money = n => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(n) || 0);
const dateKey = d => new Date(d).toLocaleDateString('en-CA');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const statusNames = { received: 'Recebido', preparing: 'Preparando', out_for_delivery: 'Saiu para entrega', completed: 'Concluído', cancelled: 'Cancelado' };
const OPEN_STATUSES = ['received', 'preparing', 'out_for_delivery'];
const POLL_MS = 20000;
const AUTO_TITLE = 'PROMOÇÃO AUTOMÁTICA';

/* Controle de status dos pedidos (ligado por padrão). Guardado neste navegador. */
let trackStatus = true;
try { trackStatus = localStorage.getItem('ml_admin_track_status') === '1'; } catch (e) { /* ignorar */ }

/* Preço promocional arredondado: produtos até R$ 19,99 em múltiplos de R$ 0,50 (fica fiel ao % prometido);
   acima disso, reais inteiros. Se não gerar desconto, tenta R$ 0,10 e centavos. (Igual ao site.) */
function roundPromoPrice(base, percent) {
  const raw = base * (1 - percent / 100);
  for (const step of base < 20 ? [0.5, 0.1, 0.01] : [1, 0.5, 0.1, 0.01]) {
    const r = Math.round(raw / step) * step;
    const v = Math.round(r * 100) / 100;
    if (v > 0 && v < base) return v;
  }
  return null;
}

let db = null, orders = [], products = [], promotions = [];
let selectedComboKeySet = new Set();
let fullHistory = false;
let knownOrderIds = null, pollTimer = null, newOrderIds = new Set(), booted = false;

if (ready) db = window.supabase.createClient(cfg.url, cfg.anonKey);
else $('#setup').classList.remove('hidden');

/* ===== Avisos ===== */
let toastTimer;
function say(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('err', isError);
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 4500);
}

/* ===== Autenticação ===== */
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (!db) { $('#loginMsg').textContent = 'Configure o backend antes de entrar.'; return; }
  $('#loginMsg').textContent = 'Validando acesso…';
  const { error } = await db.auth.signInWithPassword({ email: $('#email').value, password: $('#password').value });
  if (error) { $('#loginMsg').textContent = 'Falha no acesso: ' + error.message; return; }
  $('#loginMsg').textContent = '';
  await boot();
});
$('#logout').onclick = async () => { await db.auth.signOut(); showLogin(); };

function showLogin() {
  clearInterval(pollTimer); booted = false; knownOrderIds = null;
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  $('#sessionBar').classList.add('hidden');
  document.title = "Painel | Marquinho's Lanches";
}
async function boot() {
  if (booted) return;
  const { data: { session } } = await db.auth.getSession();
  if (!session) return;
  booted = true;
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#sessionBar').classList.remove('hidden');
  $('#userEmail').textContent = session.user.email;
  await refreshAll();
  clearInterval(pollTimer);
  pollTimer = setInterval(pollOrders, POLL_MS);
}

/* ===== Carregamento de dados ===== */
/* Carrega pedidos paginados (o Supabase devolve no máx. 1000 por consulta).
   full=true  -> últimos 12 meses (ou o histórico inteiro, se o usuário pediu "Todo o período"/data antiga)
   full=false -> só os últimos 2 dias (atualização leve a cada 20 s) e mescla com o que já está na tela */
async function fetchOrdersSince(sinceISO) {
  const all = [], PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from('orders').select('*').gte('created_at', sinceISO)
      .order('created_at', { ascending: false }).range(from, from + PAGE - 1);
    if (error) throw error;
    all.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return all;
}
async function loadOrders(full = false) {
  try {
    const now = new Date();
    const since = full || !orders.length
      ? (fullHistory ? new Date(2000, 0, 1) : new Date(now.getFullYear(), now.getMonth() - 11, 1))
      : new Date(Date.now() - 2 * 864e5);
    const fresh = await fetchOrdersSince(since.toISOString());
    const older = full || !orders.length ? [] : orders.filter(o => new Date(o.created_at) < since);
    orders = [...fresh, ...older];
    return true;
  } catch (error) {
    say('Erro ao carregar pedidos: ' + error.message, true);
    return false;
  }
}
async function loadProducts() {
  const { data, error } = await db.from('products').select('*');
  if (error) { say('Erro ao carregar produtos: ' + error.message, true); return; }
  products = data || [];
}
async function loadPromotions() {
  const { data, error } = await db.from('promotions').select('*').order('created_at', { ascending: false });
  if (error) { say('Não foi possível carregar promoções. Execute o SQL de atualização de promoções: ' + error.message, true); promotions = []; return; }
  promotions = data || [];
}
async function refreshAll() {
  await Promise.all([loadOrders(true), loadProducts(), loadPromotions(), loadFavorites(), loadWeekly()]);
  detectNewOrders(false);
  renderAll();
}
function renderAll() {
  renderStats(); renderOrders(); renderStock(); renderSales(); renderPromotions(); fillPromoProducts(); renderFavorites(); renderWeekly();
  $('#lastUpdate').textContent = '· atualizado às ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

/* ===== Atualização automática e aviso de novos pedidos ===== */
async function pollOrders() {
  if (!(await loadOrders())) return;
  detectNewOrders(true);
  renderStats(); renderOrders(); renderSales();
  $('#lastUpdate').textContent = '· atualizado às ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
function detectNewOrders(notify) {
  const ids = new Set(orders.map(o => o.id));
  if (knownOrderIds && notify) {
    const fresh = orders.filter(o => !knownOrderIds.has(o.id));
    if (fresh.length) {
      fresh.forEach(o => newOrderIds.add(o.id));
      say(`🔔 ${fresh.length === 1 ? 'Novo pedido de ' + fresh[0].customer_name : fresh.length + ' novos pedidos'}!`);
      beep();
    }
  }
  knownOrderIds = ids;
  updateBadge();
}
function updateBadge() {
  const n = trackStatus ? orders.filter(o => o.status === 'received').length : newOrderIds.size;
  const b = $('#newBadge');
  b.textContent = n; b.classList.toggle('hidden', n === 0);
  document.title = (n ? `(${n}) ` : '') + "Painel | Marquinho's Lanches";
}
let audioCtx;
function beep() {
  if (!$('#soundToggle').checked) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    [880, 1175, 880].forEach((freq, i) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain(), t = audioCtx.currentTime + i * 0.22;
      o.frequency.value = freq; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      o.connect(g); g.connect(audioCtx.destination); o.start(t); o.stop(t + 0.22);
    });
  } catch (e) { /* navegador bloqueou o áudio */ }
}
try { $('#soundToggle').checked = localStorage.getItem('ml_admin_sound') !== '0'; } catch (e) { /* ignorar */ }
$('#soundToggle').addEventListener('change', () => {
  try { localStorage.setItem('ml_admin_sound', $('#soundToggle').checked ? '1' : '0'); } catch (e) { /* ignorar */ }
  if ($('#soundToggle').checked) beep();
});

/* ===== Visão geral ===== */
/* Vendas = todo pedido que NÃO foi cancelado (não precisa marcar como concluído) */
const isCounted = o => o.status !== 'cancelled';
const sumTotals = xs => xs.reduce((a, o) => a + Number(o.total || 0), 0);
function renderStats() {
  const today = dateKey(new Date());
  const done = orders.filter(o => isCounted(o) && dateKey(o.created_at) === today);
  const opened = orders.filter(o => o.status === 'cancelled' && dateKey(o.created_at) === today);
  const sum = sumTotals(done);
  $('#sales').textContent = money(sum);
  $('#doneCount').textContent = done.length;
  $('#openCount').textContent = opened.length;
  $('#ticket').textContent = money(done.length ? sum / done.length : 0);
  updateBadge();
}

/* ===== Períodos (hoje, ontem, 7 dias, mês, todo o período, data específica, intervalo) ===== */
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const fmtDate = k => String(k).split('-').reverse().join('/');
function periodRange(kind, date, from, to) {
  const now = new Date(), t = dateKey(now);
  if (kind === 'today') return { kind, from: t, to: t, label: 'hoje' };
  if (kind === 'yesterday') { const y = dateKey(addDays(now, -1)); return { kind, from: y, to: y, label: 'ontem' }; }
  if (kind === '7') return { kind, from: dateKey(addDays(now, -6)), to: t, label: 'últimos 7 dias' };
  if (kind === 'month') return { kind, from: dateKey(new Date(now.getFullYear(), now.getMonth(), 1)), to: dateKey(new Date(now.getFullYear(), now.getMonth() + 1, 0)), label: 'este mês' };
  if (kind === 'date') return date ? { kind, from: date, to: date, label: fmtDate(date) } : { kind, pending: true, label: 'data específica' };
  if (kind === 'range') {
    if (!from && !to) return { kind, pending: true, label: 'intervalo' };
    if (from && to && from > to) [from, to] = [to, from];
    return { kind, from: from || null, to: to || null, label: from && to ? `${fmtDate(from)} a ${fmtDate(to)}` : from ? `desde ${fmtDate(from)}` : `até ${fmtDate(to)}` };
  }
  return { kind: 'all', from: null, to: null, label: 'todo o período' };
}
function inPeriod(o, p) {
  if (p.pending) return false;
  const k = dateKey(o.created_at);
  return (!p.from || k >= p.from) && (!p.to || k <= p.to);
}
const periodSlug = p => p.from && p.to ? (p.from === p.to ? p.from : `${p.from}_a_${p.to}`) : p.from ? `desde-${p.from}` : p.to ? `ate-${p.to}` : 'todo-periodo';
/* Os pedidos ficam em memória (12 meses). Se o período pedir algo mais antigo, busca o histórico inteiro uma vez. */
async function ensureHistory(p) {
  if (fullHistory || p.pending) return;
  const now = new Date();
  const limit = dateKey(new Date(now.getFullYear(), now.getMonth() - 11, 1));
  if (p.from && p.from >= limit) return;
  say('Carregando histórico completo…');
  fullHistory = true;
  if (await loadOrders(true)) detectNewOrders(false); else fullHistory = false;
}
const PERIOD_ORDERS = { sel: '#periodFilter', date: '#orderDate', from: '#orderFrom', to: '#orderTo', dateWrap: '#orderDateWrap', rangeWrap: '#orderRangeWrap' };
const PERIOD_SALES = { sel: '#salesPeriod', date: '#salesDate', from: '#salesFrom', to: '#salesTo', dateWrap: '#salesDateWrap', rangeWrap: '#salesRangeWrap' };
const readPeriod = c => periodRange($(c.sel).value, $(c.date).value, $(c.from).value, $(c.to).value);
const ordersPeriod = () => readPeriod(PERIOD_ORDERS), salesPeriod = () => readPeriod(PERIOD_SALES);
function wirePeriod(c, render) {
  const handler = async () => {
    const k = $(c.sel).value, t = dateKey(new Date());
    [c.date, c.from, c.to].forEach(x => { $(x).max = t; });
    $(c.dateWrap).classList.toggle('hidden', k !== 'date');
    $(c.rangeWrap).classList.toggle('hidden', k !== 'range');
    await ensureHistory(readPeriod(c));
    render();
  };
  [c.sel, c.date, c.from, c.to].forEach(x => $(x).addEventListener('change', handler));
  handler();
}
function downloadOrdersCsv(list, filename) {
  const cell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Data', 'Pedido', 'Cliente', 'Telefone', 'Tipo', 'Status', 'Pagamento', 'Subtotal', 'Entrega', 'Total', 'Itens'].map(cell).join(';')];
  [...list].sort((a, b) => new Date(a.created_at) - new Date(b.created_at)).forEach(o => lines.push([new Date(o.created_at).toLocaleString('pt-BR'), o.id.slice(0, 8), o.customer_name, o.customer_phone, o.fulfillment === 'delivery' ? 'Entrega' : 'Retirada', statusNames[o.status] || o.status, o.payment_method,
    String(o.subtotal ?? '').replace('.', ','), String(o.delivery_fee ?? '').replace('.', ','), String(o.total ?? '').replace('.', ','),
    (o.items || []).map(i => `${i.quantity}x ${i.name}`).join(' | ')].map(cell).join(';')));
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ===== Pedidos ===== */
const NEXT_STEP = {
  received: () => ({ to: 'preparing', label: '▶ Iniciar preparo' }),
  preparing: o => o.fulfillment === 'delivery' ? { to: 'out_for_delivery', label: '🛵 Saiu para entrega' } : { to: 'completed', label: '✔ Concluir' },
  out_for_delivery: () => ({ to: 'completed', label: '✔ Concluir' })
};
function waLink(o) {
  let d = String(o.customer_phone || '').replace(/\D/g, '');
  if (d.length <= 11) d = '55' + d;
  const msgs = {
    received: `Olá, ${o.customer_name}! Recebemos seu pedido no Marquinho's Lanches. 🍔`,
    preparing: `Olá, ${o.customer_name}! Seu pedido já está sendo preparado. 🔥`,
    out_for_delivery: `Olá, ${o.customer_name}! Seu pedido saiu para entrega. 🛵`,
    completed: `Olá, ${o.customer_name}! Obrigado pela preferência, volte sempre! 🍔`,
    cancelled: `Olá, ${o.customer_name}! Infelizmente precisamos cancelar seu pedido. Podemos conversar?`
  };
  return `https://wa.me/${d}?text=${encodeURIComponent(msgs[o.status] || '')}`;
}
function filteredOrders() {
  const f = $('#statusFilter').value, q = $('#orderSearch').value.trim().toLowerCase(), p = ordersPeriod();
  if (p.pending) return [];
  return orders.filter(o => {
    if (f === 'open' ? !OPEN_STATUSES.includes(o.status) : (f !== 'all' && o.status !== f)) return false;
    if (!inPeriod(o, p) && !(p.kind === 'today' && f === 'open' && OPEN_STATUSES.includes(o.status))) return false;
    if (q && !(String(o.customer_name).toLowerCase().includes(q) || String(o.customer_phone).includes(q))) return false;
    return true;
  });
}
function orderCard(o) {
  const next = trackStatus ? NEXT_STEP[o.status]?.(o) : null;
  const items = (o.items || []).map(i => `<div>${esc(i.quantity)}× ${esc(i.name)} <small>${money(i.line_total ?? i.unit_price * i.quantity)}</small>${i.details ? `<br><small>${esc(i.details)}</small>` : ''}${i.notes ? `<br><small>Obs.: ${esc(i.notes)}</small>` : ''}</div>`).join('');
  const where = o.fulfillment === 'delivery' ? `Entrega: ${esc(o.address || '')}${o.reference ? ' (ref.: ' + esc(o.reference) + ')' : ''}` : 'Retirada no local';
  const change = o.payment_change ? ` · troco para ${esc(o.payment_change)}` : '';
  return `<article class="order ${newOrderIds.has(o.id) ? 'is-new' : ''}"><div class="order-main">
    <div class="row"><div class="name">#${esc(o.id.slice(0, 8))} · ${esc(o.customer_name)}</div>${trackStatus || o.status === 'cancelled' ? `<span class="badge ${esc(o.status)}">${statusNames[o.status] || esc(o.status)}</span>` : ''}</div>
    <div class="meta">${new Date(o.created_at).toLocaleString('pt-BR')} · ${esc(o.customer_phone)} · ${esc(o.payment_method)}${change} · <b>${money(o.total)}</b></div>
    <div class="order-items">${items || '<small>Sem itens</small>'}</div>
    <div class="meta">${where}${o.customer_notes ? ' · Obs.: ' + esc(o.customer_notes) : ''}</div>
    <div class="order-actions">
      ${next ? `<button class="ok small" data-act="next" data-id="${o.id}" data-to="${next.to}">${next.label}</button>` : ''}
      ${trackStatus
        ? `<select data-status="${o.id}" class="search" aria-label="Alterar status">${Object.entries(statusNames).map(([k, v]) => `<option value="${k}" ${o.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select>`
        : `${newOrderIds.has(o.id) ? `<button class="ok small" data-act="seen" data-id="${o.id}">✔ Marcar como visto</button>` : ''}${o.status === 'cancelled'
          ? `<button class="secondary small" data-act="next" data-id="${o.id}" data-to="received">↩ Reativar pedido</button>`
          : `<button class="secondary small" data-act="cancel" data-id="${o.id}">Cancelar pedido</button>`}`}
      <a class="wa-link" href="${waLink(o)}" target="_blank" rel="noopener">WhatsApp</a>
      <button class="secondary small" data-act="print" data-id="${o.id}">🖨 Imprimir</button>
      <button class="danger small" data-delete="${o.id}">Excluir</button>
    </div></div></article>`;
}
function renderOrders() {
  const all = filteredOrders(), items = all.slice(0, 200), p = ordersPeriod();
  const counted = all.filter(isCounted);
  $('#ordersSummary').textContent = p.pending ? '' : `${all.length} ${all.length === 1 ? 'pedido' : 'pedidos'} · vendas: ${money(sumTotals(counted))} (sem cancelados) · ${p.label}`;
  $('#orders').innerHTML = items.length
    ? items.map(orderCard).join('') + (all.length > items.length ? `<div class="empty">Mostrando os ${items.length} mais recentes de ${all.length}. Use a busca ou os filtros para ver os demais. A exportação em CSV leva todos.</div>` : '')
    : `<div class="empty">${p.pending ? 'Escolha a data (ou o intervalo) acima.' : 'Nenhum pedido encontrado com esses filtros.'}</div>`;
}
async function setStatus(id, status) {
  const { error } = await db.from('orders').update({ status, updated_at: new Date().toISOString() }).eq('id', id);
  if (error) { say('Não foi possível atualizar: ' + error.message, true); return; }
  newOrderIds.delete(id);
  const local = orders.find(o => o.id === id);
  if (local) local.status = status;
  say('Status atualizado.');
  renderStats(); renderOrders(); renderSales();
}
function printOrder(o) {
  const w = window.open('', '_blank', 'width=380,height=640');
  if (!w) { say('Libere pop-ups para imprimir.', true); return; }
  const items = (o.items || []).map(i => `<tr><td>${esc(i.quantity)}x ${esc(i.name)}${i.details ? `<br><small>${esc(i.details)}</small>` : ''}${i.notes ? `<br><small>Obs.: ${esc(i.notes)}</small>` : ''}</td><td style="text-align:right">${money(i.line_total ?? i.unit_price * i.quantity)}</td></tr>`).join('');
  w.document.write(`<!doctype html><meta charset="utf-8"><title>Pedido ${esc(o.id.slice(0, 8))}</title><style>body{font:13px monospace;width:300px;margin:8px}h2{text-align:center;margin:4px 0}hr{border:0;border-top:1px dashed #000}table{width:100%;border-collapse:collapse}td{vertical-align:top;padding:2px 0}small{font-size:11px}</style>
  <h2>MARQUINHO'S LANCHES</h2><div style="text-align:center">Pedido #${esc(o.id.slice(0, 8))}<br>${new Date(o.created_at).toLocaleString('pt-BR')}</div><hr>
  <b>${esc(o.customer_name)}</b><br>${esc(o.customer_phone)}<br>${o.fulfillment === 'delivery' ? 'ENTREGA: ' + esc(o.address || '') + (o.reference ? '<br>Ref.: ' + esc(o.reference) : '') : 'RETIRADA NO LOCAL'}<hr>
  <table>${items}</table><hr>
  <table><tr><td>Subtotal</td><td style="text-align:right">${money(o.subtotal)}</td></tr><tr><td>Entrega</td><td style="text-align:right">${money(o.delivery_fee)}</td></tr><tr><td><b>TOTAL</b></td><td style="text-align:right"><b>${money(o.total)}</b></td></tr></table><hr>
  Pagamento: ${esc(o.payment_method)}${o.payment_change ? ' (troco p/ ' + esc(o.payment_change) + ')' : ''}${o.customer_notes ? '<br>Obs.: ' + esc(o.customer_notes) : ''}
  <script>window.onload=()=>{window.print()}<\/script>`);
  w.document.close();
}
$('#orders').addEventListener('change', e => {
  const id = e.target.dataset.status;
  if (id) setStatus(id, e.target.value);
});
$('#orders').addEventListener('click', async e => {
  const act = e.target.closest('[data-act]');
  if (act) {
    if (act.dataset.act === 'next') setStatus(act.dataset.id, act.dataset.to);
    if (act.dataset.act === 'seen') { newOrderIds.delete(act.dataset.id); updateBadge(); renderOrders(); }
    if (act.dataset.act === 'cancel' && confirm('Cancelar este pedido? Ele deixa de contar nas vendas.')) setStatus(act.dataset.id, 'cancelled');
    if (act.dataset.act === 'print') { const o = orders.find(x => x.id === act.dataset.id); if (o) printOrder(o); }
    return;
  }
  const id = e.target.dataset.delete;
  if (!id) return;
  const o = orders.find(x => x.id === id);
  if (!confirm(`Excluir o pedido de ${o?.customer_name || id}? Essa ação remove o pedido do relatório de vendas e registra a exclusão no histórico administrativo. Esta ação não pode ser desfeita.`)) return;
  const { error } = await db.rpc('admin_delete_order', { target_order_id: id });
  if (error) { say('Falha ao excluir. Confirme que o SQL de instalação foi aplicado: ' + error.message, true); return; }
  say('Pedido excluído e exclusão registrada no histórico.');
  await refreshAll();
});
function applyTrackStatusUI() {
  $('#trackStatus').checked = trackStatus;
  $('#statusFilter').classList.toggle('hidden', !trackStatus);
  if (!trackStatus && $('#statusFilter').value !== 'all') $('#statusFilter').value = 'all';
  $('#trackHint').textContent = trackStatus
    ? 'Você controla cada etapa: preparando, saiu para entrega e concluído.'
    : 'Controle desligado: os pedidos ficam como recebidos e contam nas vendas. Só é possível cancelar.';
}
$('#trackStatus').addEventListener('change', () => {
  trackStatus = $('#trackStatus').checked;
  try { localStorage.setItem('ml_admin_track_status', trackStatus ? '1' : '0'); } catch (e) { /* ignorar */ }
  applyTrackStatusUI(); updateBadge(); renderOrders();
});
applyTrackStatusUI();
$('#statusFilter').addEventListener('change', renderOrders);
$('#orderSearch').addEventListener('input', renderOrders);
wirePeriod(PERIOD_ORDERS, renderOrders);
$('#exportOrders').onclick = () => {
  const list = filteredOrders();
  if (!list.length) { say('Não há pedidos na lista para exportar.', true); return; }
  downloadOrdersCsv(list, `pedidos-${periodSlug(ordersPeriod())}.csv`);
};

/* ===== Disponibilidade do cardápio ===== */
function categoryName(cat) {
  const c = String(cat || 'Outros');
  if (/combo/i.test(c)) return '🎁 ' + c;
  if (/pizza/i.test(c)) return '🍕 ' + c;
  if (/hamb[uú]rguer|burger/i.test(c)) return '🍔 ' + c;
  if (/esfirra/i.test(c)) return '🥙 ' + c;
  if (/bebida/i.test(c)) return '🥤 ' + c;
  if (/acompanhamento|batata/i.test(c)) return '🍟 ' + c;
  return '🍽️ ' + c;
}
/* Ordem do cardápio: product_key tem o formato "cat-item" ou "cat-item-tamanho" */
const keyParts = k => String(k || '').split('-').map(Number);
function byMenuOrder(a, b) {
  const x = keyParts(a.product_key), y = keyParts(b.product_key);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? -1) - (y[i] ?? -1);
    if (d) return d;
  }
  return 0;
}
function groupedProducts(list = products) {
  const groups = {};
  [...list].sort(byMenuOrder).forEach(p => { (groups[p.category || 'Outros'] ||= []).push(p); });
  /* categorias na mesma ordem em que aparecem no site (1º item de cada uma) */
  return Object.entries(groups).sort((a, b) => byMenuOrder(a[1][0], b[1][0]));
}
/* posição de cada categoria no cardápio, usada para ordenar as promoções */
const categoryRank = cat => {
  const i = groupedProducts(products).findIndex(([c]) => c === cat);
  return i < 0 ? 999 : i;
};

/* Pizzas (chave "cat-item-tamanho") viram UMA linha por sabor com 4 chaves; demais itens, uma linha cada */
function stockRows(items) {
  const html = [], seen = new Set();
  items.forEach(p => {
    const parts = String(p.product_key).split('-');
    if (parts.length < 3) {
      html.push(`<div class="product ${p.available ? '' : 'off-row'}"><div><div class="name">${esc(p.name)}</div><div class="meta">${money(p.price)}</div></div>
        <label class="switch"><input type="checkbox" data-stock="${esc(p.product_key)}" ${p.available ? 'checked' : ''}> ${p.available ? 'Disponível' : 'Indisponível'}</label></div>`);
      return;
    }
    const base = parts.slice(0, 2).join('-');
    if (seen.has(base)) return;
    seen.add(base);
    const sizes = items.filter(x => String(x.product_key).startsWith(base + '-'));
    const name = p.name.replace(/\s*\([^)]*\)\s*$/, '');
    html.push(`<div class="product ${sizes.every(x => x.available) ? '' : 'off-row'}"><div><div class="name">${esc(name)}</div></div>
      <div style="display:flex;flex-wrap:wrap;gap:6px 16px">${sizes.map(x => `<label class="switch"><input type="checkbox" data-stock="${esc(x.product_key)}" ${x.available ? 'checked' : ''}> ${esc((x.name.match(/\(([^)]*)\)\s*$/) || [, ''])[1])} · ${money(x.price)}</label>`).join('')}</div></div>`);
  });
  return html.join('');
}
function renderStock() {
  const q = $('#stockSearch').value.toLowerCase(), onlyOff = $('#onlyOff').checked;
  const list = products.filter(p => (p.name + ' ' + p.category).toLowerCase().includes(q) && (!onlyOff || !p.available));
  if (!list.length) {
    $('#stock').innerHTML = `<div class="empty">${products.length ? 'Nenhum produto encontrado.' : 'Nenhum produto cadastrado no banco. Execute o SQL de instalação e confira os registros iniciais.'}</div>`;
    return;
  }
  $('#stock').innerHTML = groupedProducts(list).map(([cat, items]) => `<div class="cat-block">
    <div class="cat-head"><h3>${esc(categoryName(cat))}</h3><span class="muted">${items.filter(p => !p.available).length} indisponível(is) de ${items.length}</span>
    <div class="btns"><button class="secondary small" data-cat-all="on" data-cat="${esc(cat)}">Ativar todos</button><button class="secondary small" data-cat-all="off" data-cat="${esc(cat)}">Desativar todos</button></div></div>
    <div class="list">${stockRows(items)}</div></div>`).join('');
}
$('#stock').addEventListener('change', async e => {
  const key = e.target.dataset.stock;
  if (!key) return;
  const { error } = await db.from('products').update({ available: e.target.checked, updated_at: new Date().toISOString() }).eq('product_key', key);
  if (error) say('Não foi possível atualizar o estoque: ' + error.message, true);
  else say('Disponibilidade atualizada. O cardápio público reflete em até 2 minutos.');
  await loadProducts(); renderStock(); fillPromoProducts();
});
$('#stock').addEventListener('click', async e => {
  const mode = e.target.dataset.catAll;
  if (!mode) return;
  const cat = e.target.dataset.cat;
  if (mode === 'off' && !confirm(`Marcar TODOS os produtos de "${cat}" como indisponíveis?`)) return;
  const { error } = await db.from('products').update({ available: mode === 'on', updated_at: new Date().toISOString() }).eq('category', cat);
  if (error) say('Não foi possível atualizar a categoria: ' + error.message, true);
  else say(`Categoria "${cat}" ${mode === 'on' ? 'ativada' : 'desativada'}.`);
  await loadProducts(); renderStock();
});
$('#stockSearch').oninput = renderStock;
$('#onlyOff').onchange = renderStock;

/* ===== Vendas ===== */
function renderSales() {
  const now = new Date(), today = dateKey(now);
  const weekStart = new Date(now); weekStart.setDate(now.getDate() - 6); weekStart.setHours(0, 0, 0, 0);
  const done = orders.filter(isCounted);
  const tod = done.filter(o => dateKey(o.created_at) === today);
  const week = done.filter(o => new Date(o.created_at) >= weekStart);
  const month = monthOrders(done);
  $('#daySales').textContent = money(sumTotals(tod));
  $('#weekSales').textContent = money(sumTotals(week));
  $('#monthSales').textContent = money(sumTotals(month));
  $('#dayCount').textContent = `${tod.length} pedidos`;
  $('#weekCount').textContent = `${week.length} pedidos`;
  $('#monthCount').textContent = `${month.length} pedidos`;
  $('#monthTicket').textContent = money(month.length ? sumTotals(month) / month.length : 0);
  renderSalesChart();
  renderPeriodSales();
}
function renderPeriodSales() {
  const p = salesPeriod();
  const list = p.pending ? [] : orders.filter(o => inPeriod(o, p));
  const done = list.filter(isCounted), total = sumTotals(done);
  const by = fn => sumTotals(done.filter(fn));
  const pix = by(o => o.payment_method === 'Pix'), cash = by(o => o.payment_method === 'Dinheiro'), card = by(o => String(o.payment_method).toLowerCase().includes('cartão'));
  $('#salesPeriodHint').textContent = p.pending ? 'Escolha a data (ou o intervalo) para consultar.' : `Mostrando: ${p.label}`;
  $('#psTotal').textContent = money(total);
  $('#psCount').textContent = done.length;
  $('#psTicket').textContent = money(done.length ? total / done.length : 0);
  $('#psCancelled').textContent = list.length - done.length;
  $('#pixSales').textContent = money(pix);
  $('#cashSales').textContent = money(cash);
  $('#cardSales').textContent = money(card);
  $('#otherSales').textContent = money(Math.max(0, Math.round((total - pix - cash - card) * 100) / 100));
  $('#payTitle').textContent = 'Forma de pagamento — ' + p.label;
  $('#topTitle').textContent = 'Mais vendidos — ' + p.label;
  renderTopProducts(done);
}
function monthOrders(list) {
  const now = new Date();
  return list.filter(o => { const d = new Date(o.created_at); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); });
}
function renderTopProducts(month) {
  const map = {};
  month.forEach(o => (o.items || []).forEach(i => {
    const key = String(i.name || '—');
    const m = (map[key] ||= { qty: 0, total: 0 });
    m.qty += Number(i.quantity) || 0;
    m.total += Number(i.line_total ?? i.unit_price * i.quantity) || 0;
  }));
  const rows = Object.entries(map).sort((a, b) => b[1].qty - a[1].qty).slice(0, 10);
  const max = Math.max(1, ...rows.map(r => r[1].qty));
  $('#topProducts').innerHTML = rows.length
    ? rows.map(([name, v], i) => `<div class="rank-row"><b>${i + 1}º</b><div>${esc(name)}<div class="rank-bar"><i style="width:${(v.qty / max * 100).toFixed(0)}%"></i></div></div><div style="text-align:right"><b>${v.qty}×</b><div class="meta" style="margin:0">${money(v.total)}</div></div></div>`).join('')
    : '<div class="empty">Não há pedidos neste período.</div>';
}
function renderSalesChart() {
  const range = $('#chartRange').value || '7', now = new Date(), rows = [];
  const doneOrders = orders.filter(isCounted);
  if (range === '12') {
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const list = doneOrders.filter(o => { const x = new Date(o.created_at); return x.getFullYear() === d.getFullYear() && x.getMonth() === d.getMonth(); });
      rows.push({ label: d.toLocaleDateString('pt-BR', { month: 'short' }), value: sumTotals(list), count: list.length });
    }
  } else {
    const n = Number(range);
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(now); d.setDate(now.getDate() - i);
      const key = dateKey(d), list = doneOrders.filter(o => dateKey(o.created_at) === key);
      rows.push({ label: n === 7 ? d.toLocaleDateString('pt-BR', { weekday: 'short' }) : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }), value: sumTotals(list), count: list.length });
    }
  }
  $('#chartTitle').textContent = range === '12' ? 'Vendas por mês — últimos 12 meses' : `Vendas por dia — últimos ${range} dias`;
  const W = 900, H = 300, pad = { l: 48, r: 14, t: 25, b: 45 }, cw = W - pad.l - pad.r, ch = H - pad.t - pad.b;
  const max = Math.max(1, ...rows.map(r => r.value)), step = cw / rows.length, bw = Math.min(34, step * .62);
  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de vendas"><line x1="${pad.l}" y1="${pad.t + ch}" x2="${W - pad.r}" y2="${pad.t + ch}" stroke="#555"/>`;
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + ch - ch * i / 4, v = max * i / 4;
    svg += `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="#ffffff14"/><text x="${pad.l - 8}" y="${y + 4}" text-anchor="end" class="chart-label">${v >= 1000 ? (v / 1000).toFixed(1) + 'k' : Math.round(v)}</text>`;
  }
  rows.forEach((r, i) => {
    const x = pad.l + i * step + (step - bw) / 2, h = ch * r.value / max, y = pad.t + ch - h;
    svg += `<rect x="${x}" y="${y}" width="${bw}" height="${Math.max(0, h)}" rx="4" fill="#a31616" stroke="#f2b705" stroke-width=".7"><title>${esc(r.label)}: ${money(r.value)} (${r.count} pedidos)</title></rect><text x="${x + bw / 2}" y="${H - 18}" text-anchor="middle" class="chart-label">${esc(r.label)}</text>`;
    if (r.value > 0 && rows.length <= 12) svg += `<text x="${x + bw / 2}" y="${Math.max(14, y - 6)}" text-anchor="middle" class="chart-value">${Math.round(r.value)}</text>`;
  });
  $('#salesChart').innerHTML = svg + '</svg>';
}
$('#chartRange').onchange = renderSalesChart;
wirePeriod(PERIOD_SALES, renderSales);
$('#exportCsv').onclick = async () => {
  const p = salesPeriod();
  if (p.pending) { say('Escolha a data ou o intervalo antes de exportar.', true); return; }
  await ensureHistory(p);
  const list = orders.filter(o => isCounted(o) && inPeriod(o, p));
  if (!list.length) { say('Não há pedidos neste período para exportar.', true); return; }
  downloadOrdersCsv(list, `vendas-${periodSlug(p)}.csv`);
};

/* ===== Promoções ===== */
const entryKey = i => (typeof i === 'string' ? i : i.product_key);
const entryQty = i => (typeof i === 'string' ? 1 : Number(i.quantity) || 1);
const productByKey = k => products.find(p => p.product_key === k);
const promoQty = o => { const e = (o.combo_items || []).find(i => entryKey(i) === o.product_key); return e ? entryQty(e) : 1; };
const selectedComboKeys = () => [...selectedComboKeySet];

function fillPromoProducts() {
  const grouped = groupedProducts().map(([cat, items]) => `<optgroup label="${esc(categoryName(cat))}">${items.map(p => `<option value="${esc(p.product_key)}">${esc(p.name)} · ${money(p.price)}</option>`).join('')}</optgroup>`).join('');
  const sel = $('#promoProduct'), old = sel.value;
  sel.innerHTML = '<option value="">Selecione um produto…</option>' + grouped;
  if (productByKey(old)) sel.value = old;
  renderComboProductGroups();
  updatePromoPreview();
  renderAutoPicker();
}
function renderComboProductGroups() {
  const query = ($('#comboProductSearch').value || '').trim().toLocaleLowerCase('pt-BR');
  $('#comboProductGroups').innerHTML = groupedProducts().map(([cat, items]) => {
    const filtered = items.filter(p => p.name.toLocaleLowerCase('pt-BR').includes(query) || cat.toLocaleLowerCase('pt-BR').includes(query));
    if (!filtered.length) return '';
    return `<section class="combo-product-category"><h4>${esc(categoryName(cat))} <span style="color:#aaa;font-weight:400">(${filtered.length})</span></h4><div class="combo-product-options">${filtered.map(p => `<label class="combo-product-option"><input type="checkbox" data-combo-key="${esc(p.product_key)}" ${selectedComboKeySet.has(p.product_key) ? 'checked' : ''}><span>${esc(p.name)}<small>${money(p.price)}</small></span></label>`).join('')}</div></section>`;
  }).join('') || '<div class="empty">Nenhum produto encontrado.</div>';
  const n = selectedComboKeySet.size;
  $('#comboSelectedCount').textContent = `${n} ${n === 1 ? 'produto selecionado' : 'produtos selecionados'}`;
}
function promoBase(o) {
  if (o.promo_type === 'combo') return (o.combo_items || []).reduce((a, i) => a + Number(productByKey(entryKey(i))?.price || 0) * entryQty(i), 0);
  return Number(productByKey(o.product_key)?.price || 0) * promoQty(o);
}
function promoItemsText(o) {
  if (o.promo_type === 'combo') return (o.combo_items || []).map(i => { const p = productByKey(entryKey(i)); return p ? `${entryQty(i)}× ${p.name}` : null; }).filter(Boolean).join(' + ');
  const p = productByKey(o.product_key), q = promoQty(o);
  return q > 1 ? `${q}× ${p?.name || o.product_key}` : (p?.name || o.product_key);
}
function renderPromotions() {
  const el = $('#promotions');
  const regular = promotions.filter(o => !isAutoPromo(o)), autoHtml = autoGroupsHtml();
  if (!regular.length && !autoHtml) { el.innerHTML = '<div class="empty">Nenhuma promoção cadastrada. Use o formulário acima.</div>'; return; }
  const buckets = {};
  regular.forEach(o => {
    const cat = o.promo_type === 'combo' ? 'Combos promocionais' : (productByKey(o.product_key)?.category || 'Outros produtos');
    (buckets[cat] ||= []).push(o);
  });
  el.innerHTML = autoHtml + Object.entries(buckets).sort((a, b) => {
    if (a[0] === 'Combos promocionais') return -1;
    if (b[0] === 'Combos promocionais') return 1;
    return categoryRank(a[0]) - categoryRank(b[0]);
  }).map(([cat, items]) => `<section class="promo-section"><div class="promo-section-head"><h3>${esc(categoryName(cat))}</h3><span>${items.length} ${items.length === 1 ? 'promoção' : 'promoções'}</span></div><div class="list">${items.map(o => {
    const isCombo = o.promo_type === 'combo';
    return `<article class="product promo-list-card"><div style="flex:1;min-width:220px"><div class="name">${esc(o.title || 'OFERTA ESPECIAL')}</div>
      <div style="margin-top:7px"><span class="promo-pill">${isCombo ? 'COMBO' : 'PRODUTO'}</span><span class="promo-pill">${o.active ? '● ATIVA' : '○ DESATIVADA'}</span>${o.discount_percent ? `<span class="promo-pill">${Math.round(Number(o.discount_percent))}% OFF</span>` : ''}</div>
      <div class="meta" style="margin-top:8px">${esc(promoItemsText(o))}</div>
      <div class="meta">Preço normal: ${money(promoBase(o))} <span style="padding:0 5px">→</span> <b style="color:var(--gold);font-size:1.05rem">${money(o.promo_price)}</b></div>
      <div class="meta">${o.starts_at ? 'Início: ' + new Date(o.starts_at).toLocaleString('pt-BR') + ' · ' : ''}${o.ends_at ? 'Fim: ' + new Date(o.ends_at).toLocaleString('pt-BR') : 'Sem data de término'}</div></div>
      <div class="order-actions promo-actions"><button class="secondary small" data-edit-promo="${o.id}">Editar</button><button class="secondary small" data-toggle-promo="${o.id}">${o.active ? 'Desativar' : 'Ativar'}</button><button class="danger small" data-delete-promo="${o.id}">Excluir</button></div></article>`;
  }).join('')}</div></section>`).join('');
}
function basePromoPrice() {
  if ($('#promoType').value === 'combo') return selectedComboKeys().reduce((s, k) => s + Number(productByKey(k)?.price || 0), 0);
  return Number(productByKey($('#promoProduct').value)?.price || 0) * Math.max(1, Number($('#promoQuantity').value || 1));
}
function updatePromoPreview() {
  const base = basePromoPrice(), mode = $('#discountType').value, val = Number($('#promoPrice').value || 0), type = $('#promoType').value;
  $('#singleProductFields').classList.toggle('hidden', type === 'combo');
  $('#comboFields').classList.toggle('hidden', type !== 'combo');
  $('#discountValueField').firstElementChild.textContent = mode === 'percent' ? 'Desconto (%)' : 'Valor promocional';
  $('#promoPrice').step = mode === 'percent' ? '1' : '0.01';
  $('#promoPrice').min = mode === 'percent' ? '1' : '0.01';
  $('#promoPrice').max = mode === 'percent' ? '99' : String(Math.max(.01, base - .01));
  $('#promoPrice').placeholder = mode === 'percent' ? 'Ex.: 15' : 'Ex.: 19,90';
  const final = mode === 'percent' ? (roundPromoPrice(base, Math.round(val)) ?? base) : val;
  $('#discountPreview').textContent = base > 0
    ? (mode === 'percent' ? `Preço normal: ${money(base)} · Preço com ${Math.round(val) || 0}% de desconto (arredondado): ${money(final)}${final < base ? ` · desconto real de ${Math.round((1 - final / base) * 100)}%` : ''}`
      : `Preço normal: ${money(base)} · Preço promocional: ${money(final)}${final > 0 && final < base ? ` · Economia de ${money(base - final)}` : ''}`)
    : 'Selecione o produto ou os itens do combo para calcular o desconto.';
}
function resetPromo() {
  $('#promoForm').reset();
  $('#promoId').value = '';
  $('#promoQuantity').value = '1';
  $('#promoActive').checked = true;
  selectedComboKeySet.clear();
  $('#comboProductSearch').value = '';
  renderComboProductGroups();
  updatePromoPreview();
}
$('#promoForm').addEventListener('submit', async e => {
  e.preventDefault();
  const type = $('#promoType').value, mode = $('#discountType').value;
  let val = Number($('#promoPrice').value);
  if (mode === 'percent') val = Math.round(val);
  const selected = selectedComboKeys(), product = productByKey($('#promoProduct').value);
  const quantity = type === 'product' ? Math.max(1, Math.min(99, Math.floor(Number($('#promoQuantity').value || 1)))) : 1;
  const base = type === 'combo' ? selected.reduce((a, k) => a + Number(productByKey(k)?.price || 0), 0) : Number(product?.price || 0) * quantity;
  if (type === 'combo' && selected.length < 2) { say('Selecione pelo menos dois produtos para formar um combo.', true); return; }
  if (type === 'product' && !product) { say('Escolha um produto.', true); return; }
  if (!(base > 0)) { say('Não foi possível calcular o preço normal.', true); return; }
  if (mode === 'percent' && !(val >= 1 && val <= 99)) { say('Informe um desconto entre 1 e 99%.', true); return; }
  const finalPrice = mode === 'percent' ? roundPromoPrice(base, val) : val;
  if (!(finalPrice > 0 && finalPrice < base)) { say('O preço promocional precisa ser maior que zero e menor que o preço normal (' + money(base) + ').', true); return; }
  const start = $('#promoStart').value ? new Date($('#promoStart').value).toISOString() : null;
  const end = $('#promoEnd').value ? new Date($('#promoEnd').value).toISOString() : null;
  if (start && end && new Date(end) <= new Date(start)) { say('A data final precisa ser depois da inicial.', true); return; }
  const payload = {
    promo_type: type, discount_mode: mode,
    product_key: type === 'product' ? product.product_key : null,
    combo_items: type === 'combo' ? selected.map(product_key => ({ product_key, quantity: 1 })) : (quantity > 1 ? [{ product_key: product.product_key, quantity }] : []),
    title: $('#promoTitle').value.trim() || (type === 'combo' ? 'COMBO PROMOCIONAL' : 'OFERTA ESPECIAL'),
    promo_price: finalPrice,
    discount_percent: mode === 'percent' ? Math.round(val) : Math.round((1 - finalPrice / base) * 100),
    active: $('#promoActive').checked, starts_at: start, ends_at: end, updated_at: new Date().toISOString()
  };
  let id = $('#promoId').value;
  if (!id && type === 'product') { const existing = promotions.find(o => o.promo_type !== 'combo' && o.product_key === product.product_key); if (existing) id = existing.id; }
  if (id) payload.id = id;
  const { error } = await db.from('promotions').upsert(payload);
  if (error) { say('Erro ao salvar promoção. Confirme se executou o SQL de atualização de promoções: ' + error.message, true); return; }
  say('Promoção salva! O banner do site será atualizado.');
  resetPromo();
  await loadPromotions(); renderPromotions();
});
$('#promoCancel').onclick = resetPromo;
['promoQuantity', 'promoPrice'].forEach(id => $('#' + id).addEventListener('input', updatePromoPreview));
['promoType', 'discountType', 'promoProduct'].forEach(id => $('#' + id).addEventListener('change', updatePromoPreview));
$('#comboProductGroups').addEventListener('change', e => {
  if (!e.target.matches('input[data-combo-key]')) return;
  const key = e.target.dataset.comboKey;
  if (e.target.checked) selectedComboKeySet.add(key); else selectedComboKeySet.delete(key);
  renderComboProductGroups(); updatePromoPreview();
});
$('#comboProductSearch').addEventListener('input', renderComboProductGroups);
$('#clearComboProducts').addEventListener('click', () => { selectedComboKeySet.clear(); renderComboProductGroups(); updatePromoPreview(); });
const toLocalInput = iso => { if (!iso) return ''; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
$('#promotions').addEventListener('click', async e => {
  const edit = e.target.dataset.editPromo, toggle = e.target.dataset.togglePromo, del = e.target.dataset.deletePromo;
  const aDel = e.target.dataset.autoDel, aTog = e.target.dataset.autoToggle;
  if (aDel || aTog) { await autoGroupAction(aDel || aTog, aDel ? 'del' : 'toggle'); return; }
  if (edit) {
    const o = promotions.find(x => x.id === edit);
    if (!o) return;
    $('#promoId').value = o.id;
    $('#promoType').value = o.promo_type || 'product';
    $('#discountType').value = o.discount_mode || 'fixed';
    $('#promoProduct').value = o.product_key || '';
    $('#promoQuantity').value = o.promo_type !== 'combo' ? promoQty(o) : 1;
    $('#promoTitle').value = o.title || '';
    $('#promoPrice').value = (o.discount_mode || 'fixed') === 'percent' ? Math.round(o.discount_percent || 0) : o.promo_price;
    selectedComboKeySet = new Set((o.combo_items || []).map(entryKey));
    renderComboProductGroups();
    $('#promoActive').checked = o.active;
    $('#promoStart').value = toLocalInput(o.starts_at);
    $('#promoEnd').value = toLocalInput(o.ends_at);
    updatePromoPreview();
    $('#promoForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (toggle) {
    const o = promotions.find(x => x.id === toggle);
    const { error } = await db.from('promotions').update({ active: !o.active, updated_at: new Date().toISOString() }).eq('id', toggle);
    if (error) { say('Erro ao alterar promoção: ' + error.message, true); return; }
    say('Status da promoção atualizado.');
    await loadPromotions(); renderPromotions();
    return;
  }
  if (del) {
    if (!confirm('Excluir esta promoção do banner?')) return;
    const { error } = await db.from('promotions').delete().eq('id', del);
    if (error) { say('Erro ao excluir promoção: ' + error.message, true); return; }
    say('Promoção excluída.');
    await loadPromotions(); renderPromotions();
  }
});

/* ===== Promoção por porcentagem =====
   Você escolhe a %, os produtos e a duração; nada entra em promoção sem clicar em "Aplicar".
   Cria uma promoção por produto (preço arredondado). O fim da promoção é respeitado pelo próprio site.
   Promoções manuais de um produto têm prioridade e nunca são alteradas aqui. */
const isAutoPromo = o => o.title === AUTO_TITLE && o.promo_type !== 'combo';
const autoPromos = () => promotions.filter(isAutoPromo);
let autoSel = new Set();   // seleção por item (pizzas: todos os tamanhos do sabor)
const baseKey = p => { const x = String(p.product_key).split('-'); return x.length >= 3 ? x.slice(0, 2).join('-') : String(p.product_key); };
function autoUnits() {
  const map = new Map();
  [...products].sort(byMenuOrder).forEach(p => {
    const base = baseKey(p), isPizza = String(p.product_key).split('-').length >= 3;
    if (!map.has(base)) map.set(base, { base, cat: p.category || 'Outros', name: isPizza ? String(p.name).replace(/\s*\([^)]*\)\s*$/, '') : p.name, items: [] });
    map.get(base).items.push(p);
  });
  return [...map.values()];
}
const autoUnitPrice = u => u.items.length > 1 ? 'a partir de ' + money(Math.min(...u.items.map(p => Number(p.price)))) : money(u.items[0].price);

function renderAutoPicker() {
  const q = ($('#autoSearch').value || '').trim().toLocaleLowerCase('pt-BR'), cats = new Map();
  autoUnits().forEach(u => { if (!cats.has(u.cat)) cats.set(u.cat, []); cats.get(u.cat).push(u); });
  $('#autoProducts').innerHTML = [...cats].map(([cat, us]) => {
    const shown = us.filter(u => !q || (u.name + ' ' + cat).toLocaleLowerCase('pt-BR').includes(q));
    if (!shown.length) return '';
    const sel = us.filter(u => autoSel.has(u.base)).length;
    return `<section class="combo-product-category"><h4 class="auto-cat-head"><span>${esc(categoryName(cat))} <span style="color:#aaa;font-weight:400">(${sel}/${us.length})</span></span><span class="auto-cat-btns"><button type="button" class="secondary small" data-auto-cat-on="${esc(cat)}">Marcar todos</button><button type="button" class="secondary small" data-auto-cat-off="${esc(cat)}">Limpar</button></span></h4><div class="combo-product-options">${shown.map(u => `<label class="combo-product-option"><input type="checkbox" data-auto-key="${esc(u.base)}" ${autoSel.has(u.base) ? 'checked' : ''}><span>${esc(u.name)}<small>${autoUnitPrice(u)}</small></span></label>`).join('')}</div></section>`;
  }).join('') || '<div class="empty">Nenhum produto encontrado.</div>';
  updateAutoPreview();
}
function autoPlan(pct) {
  const manual = new Set(promotions.filter(o => !isAutoPromo(o) && o.promo_type !== 'combo' && o.product_key).map(o => o.product_key));
  const existing = new Map(autoPromos().map(o => [o.product_key, o]));
  const rows = [], skipped = [], examples = [];
  autoUnits().filter(u => autoSel.has(u.base)).forEach(u => {
    let first = true;
    u.items.forEach(p => {
      if (manual.has(p.product_key)) { skipped.push(u.name); return; }
      const price = roundPromoPrice(Number(p.price), pct);
      if (!price) return;
      rows.push({ p, price, existing: existing.get(p.product_key) });
      if (first) { first = false; examples.push(`${u.name}: ${money(p.price)} → ${money(price)} (-${Math.round((1 - price / Number(p.price)) * 100)}%)`); }
    });
  });
  return { rows, skipped: [...new Set(skipped)], examples };
}
function updateAutoPreview() {
  const pct = Math.round(Number($('#autoPercent').value)), n = autoSel.size, box = $('#autoPreview');
  $('#autoCount').textContent = `${n} ${n === 1 ? 'produto selecionado' : 'produtos selecionados'}`;
  if (!n) { box.textContent = 'Marque os produtos que entram na promoção. Nada muda até você clicar em “Aplicar promoção”.'; return; }
  if (!(pct > 0 && pct < 100)) { box.textContent = 'Informe um desconto entre 1 e 99%.'; return; }
  const plan = autoPlan(pct);
  box.textContent = `${n} ${n === 1 ? 'produto' : 'produtos'} com ${pct}% OFF.` +
    (plan.examples.length ? ' Exemplos: ' + plan.examples.slice(0, 3).join(' · ') + '.' : '') +
    (plan.skipped.length ? ` Ficam com a promoção manual: ${plan.skipped.join(', ')}.` : '');
}
function autoWindow() {
  const v = $('#autoDuration').value, now = new Date();
  const endOfDay = d => { const x = new Date(d); x.setHours(23, 59, 59, 0); return x.toISOString(); };
  if (v === 'today') return { starts: null, ends: endOfDay(now) };
  if (v === 'sunday') { const x = new Date(now); x.setDate(x.getDate() + ((7 - x.getDay()) % 7)); return { starts: null, ends: endOfDay(x) }; }
  if (v === '7') return { starts: null, ends: new Date(Date.now() + 7 * 864e5).toISOString() };
  if (v === 'custom') {
    const s = $('#autoStart').value, e = $('#autoEnd').value;
    if (!e) return { error: 'Informe quando a promoção termina.' };
    if (s && new Date(e) <= new Date(s)) return { error: 'A data final precisa ser depois da inicial.' };
    return { starts: s ? new Date(s).toISOString() : null, ends: new Date(e).toISOString() };
  }
  return { starts: null, ends: null };
}
$('#autoPromoForm').addEventListener('submit', async e => {
  e.preventDefault();
  const pct = Math.round(Number($('#autoPercent').value));
  if (!(pct >= 1 && pct <= 99)) { say('Informe um desconto entre 1 e 99%.', true); return; }
  if (!autoSel.size) { say('Marque pelo menos um produto.', true); return; }
  const win = autoWindow();
  if (win.error) { say(win.error, true); return; }
  const plan = autoPlan(pct);
  if (!plan.rows.length) { say('Os produtos marcados já têm promoção manual ou o desconto não gera preço menor.', true); return; }
  const now = new Date().toISOString();
  const mk = r => ({ promo_type: 'product', discount_mode: 'percent', product_key: r.p.product_key, combo_items: [], title: AUTO_TITLE,
    promo_price: r.price, discount_percent: pct, active: true, starts_at: win.starts, ends_at: win.ends, updated_at: now });
  const upd = plan.rows.filter(r => r.existing).map(r => ({ ...mk(r), id: r.existing.id }));
  const ins = plan.rows.filter(r => !r.existing).map(mk);
  let error = null;
  if (upd.length) ({ error } = await db.from('promotions').upsert(upd));
  if (!error && ins.length) ({ error } = await db.from('promotions').insert(ins));
  if (error) { say('Erro ao aplicar a promoção: ' + error.message, true); return; }
  say(`Promoção de ${pct}% aplicada em ${autoSel.size} ${autoSel.size === 1 ? 'produto' : 'produtos'}.`);
  autoSel.clear();
  await loadPromotions(); renderPromotions(); renderAutoPicker();
});
$('#autoProducts').addEventListener('change', e => {
  const k = e.target.dataset.autoKey;
  if (!k) return;
  if (e.target.checked) autoSel.add(k); else autoSel.delete(k);
  renderAutoPicker();
});
$('#autoProducts').addEventListener('click', e => {
  const on = e.target.dataset.autoCatOn, off = e.target.dataset.autoCatOff;
  if (on === undefined && off === undefined) return;
  autoUnits().filter(u => u.cat === (on ?? off)).forEach(u => { if (on !== undefined) autoSel.add(u.base); else autoSel.delete(u.base); });
  renderAutoPicker();
});
$('#autoSearch').addEventListener('input', renderAutoPicker);
$('#autoPercent').addEventListener('input', updateAutoPreview);
$('#autoDuration').addEventListener('change', () => $('#autoCustom').classList.toggle('hidden', $('#autoDuration').value !== 'custom'));
$('#autoClear').addEventListener('click', () => { autoSel.clear(); renderAutoPicker(); });
$('#autoRemoveAll').addEventListener('click', async () => {
  const ids = autoPromos().map(o => o.id);
  if (!ids.length) { say('Não há promoções automáticas aplicadas.'); return; }
  if (!confirm(`Remover as promoções automáticas de ${ids.length} produto(s)? Os preços voltam ao normal.`)) return;
  const { error } = await db.from('promotions').delete().in('id', ids);
  if (error) { say('Erro ao remover: ' + error.message, true); return; }
  say('Promoções automáticas removidas.');
  await loadPromotions(); renderPromotions();
});

/* Lista: as promoções automáticas aparecem agrupadas (por % e data de término), não uma por produto */
const autoGroupKey = o => `${Math.round(Number(o.discount_percent)) || 0}|${o.ends_at || ''}`;
function autoGroupsHtml() {
  const list = autoPromos();
  if (!list.length) return '';
  const groups = new Map();
  list.forEach(o => { const k = autoGroupKey(o); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(o); });
  const now = Date.now();
  return `<section class="promo-section"><div class="promo-section-head"><h3>⚡ Promoções por porcentagem</h3><span>${groups.size} ${groups.size === 1 ? 'grupo' : 'grupos'}</span></div><div class="list">${[...groups].map(([k, items]) => {
    const first = items[0], ended = first.ends_at && new Date(first.ends_at).getTime() < now, allOff = items.every(o => !o.active);
    const names = [...new Set(items.map(o => { const p = productByKey(o.product_key); return p ? (String(o.product_key).split('-').length >= 3 ? String(p.name).replace(/\s*\([^)]*\)\s*$/, '') : p.name) : o.product_key; }))];
    const status = ended ? '○ ENCERRADA' : allOff ? '○ DESATIVADA' : '● ATIVA';
    return `<article class="product promo-list-card"><div style="flex:1;min-width:220px"><div class="name">${Math.round(Number(first.discount_percent))}% OFF em ${names.length} ${names.length === 1 ? 'produto' : 'produtos'}</div>
      <div style="margin-top:7px"><span class="promo-pill">${status}</span></div>
      <div class="meta" style="margin-top:8px">${esc(names.slice(0, 8).join(', '))}${names.length > 8 ? ` e mais ${names.length - 8}` : ''}</div>
      <div class="meta">${first.ends_at ? (ended ? 'Terminou em ' : 'Termina em ') + new Date(first.ends_at).toLocaleString('pt-BR') : 'Sem data de término'}</div></div>
      <div class="order-actions promo-actions"><button class="secondary small" data-auto-toggle="${esc(k)}">${allOff ? 'Ativar' : 'Desativar'}</button><button class="danger small" data-auto-del="${esc(k)}">Remover</button></div></article>`;
  }).join('')}</div></section>`;
}
async function autoGroupAction(key, mode) {
  const items = autoPromos().filter(o => autoGroupKey(o) === key), ids = items.map(o => o.id);
  if (!ids.length) return;
  let error;
  if (mode === 'del') {
    if (!confirm(`Remover esta promoção de ${ids.length} produto(s)? Os preços voltam ao normal.`)) return;
    ({ error } = await db.from('promotions').delete().in('id', ids));
  } else {
    const turnOn = items.every(o => !o.active);
    ({ error } = await db.from('promotions').update({ active: turnOn, updated_at: new Date().toISOString() }).in('id', ids));
  }
  if (error) { say('Erro ao alterar a promoção: ' + error.message, true); return; }
  say(mode === 'del' ? 'Promoção removida.' : 'Status da promoção atualizado.');
  await loadPromotions(); renderPromotions();
}

/* ===== Mais pedidos (lista de destaque do cardápio) =====
   Guardada na tabela site_settings (chave "favorites") como lista de product_key, na ordem de exibição. */
let favKeys = [], favMissing = false;
async function loadFavorites() {
  const { data, error } = await db.from('site_settings').select('value').eq('key', 'favorites').maybeSingle();
  favMissing = !!error;
  favKeys = !error && Array.isArray(data?.value) ? data.value.map(String) : [];
}
async function saveFavorites() {
  const { error } = await db.from('site_settings').upsert({ key: 'favorites', value: favKeys, updated_at: new Date().toISOString() });
  if (error) {
    say('Não foi possível salvar. Confirme que o arquivo mais-pedidos.sql foi executado: ' + error.message, true);
    await loadFavorites(); renderFavorites();
    return;
  }
  favMissing = false;
  say('Mais pedidos atualizado. O site reflete em até 2 minutos.');
  renderFavorites();
}
function renderFavorites() {
  $('#favSetup').classList.toggle('hidden', !favMissing);
  const byKey = new Map(products.map(p => [p.product_key, p]));
  $('#favList').innerHTML = favKeys.length
    ? favKeys.map((k, i) => { const p = byKey.get(k); return `<div class="product"><div><div class="name">${i + 1}º · ${esc(p ? p.name : k)}</div><div class="meta">${p ? esc(p.category || '') + ' · ' + money(p.price) : 'Produto não encontrado no cardápio'}</div></div>
      <div class="order-actions" style="margin:0"><button class="secondary small" data-fav-up="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Subir">▲</button><button class="secondary small" data-fav-down="${i}" ${i === favKeys.length - 1 ? 'disabled' : ''} aria-label="Descer">▼</button><button class="danger small" data-fav-del="${i}">Remover</button></div></div>`; }).join('')
    : '<div class="empty">Nenhum produto em destaque. Marque produtos abaixo e a seção “Mais pedidos” aparece no site.</div>';
  const q = ($('#favSearch').value || '').trim().toLocaleLowerCase('pt-BR');
  const singles = products.filter(p => String(p.product_key).split('-').length < 3);   // pizzas têm montador próprio
  $('#favProducts').innerHTML = groupedProducts(singles).map(([cat, items]) => {
    const shown = items.filter(p => !q || (p.name + ' ' + cat).toLocaleLowerCase('pt-BR').includes(q));
    if (!shown.length) return '';
    return `<section class="combo-product-category"><h4>${esc(categoryName(cat))}</h4><div class="combo-product-options">${shown.map(p => `<label class="combo-product-option"><input type="checkbox" data-fav-key="${esc(p.product_key)}" ${favKeys.includes(p.product_key) ? 'checked' : ''}><span>${esc(p.name)}<small>${money(p.price)}</small></span></label>`).join('')}</div></section>`;
  }).join('') || '<div class="empty">Nenhum produto encontrado.</div>';
}
$('#favProducts').addEventListener('change', async e => {
  const k = e.target.dataset.favKey;
  if (!k) return;
  favKeys = e.target.checked ? [...favKeys.filter(x => x !== k), k] : favKeys.filter(x => x !== k);
  await saveFavorites();
});
$('#favList').addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b) return;
  const up = b.dataset.favUp, down = b.dataset.favDown, del = b.dataset.favDel;
  const i = Number(up ?? down ?? del);
  if (Number.isNaN(i)) return;
  if (del !== undefined) favKeys.splice(i, 1);
  else {
    const j = up !== undefined ? i - 1 : i + 1;
    if (j < 0 || j >= favKeys.length) return;
    [favKeys[i], favKeys[j]] = [favKeys[j], favKeys[i]];
  }
  await saveFavorites();
});
$('#favSearch').addEventListener('input', renderFavorites);

/* ===== Promoções da semana (automáticas) =====
   Guardadas em site_settings (chave "weekly_promos"): { on, days: [dom..sáb] } e cada dia { categoria: % }.
   O site lê isso e aplica o desconto sozinho no dia certo (preços, banner e combos). */
const WK_CATS = [
  { id: 'hambTrad', label: 'Hambúrguer Tradicional', menu: 'Hambúrguer Industrial' },
  { id: 'hambArt', label: 'Hambúrguer Artesanal', menu: 'Hambúrguer Artesanal' },
  { id: 'pizzaTrad', label: 'Pizzas Tradicionais', menu: 'Pizzas Tradicionais' },
  { id: 'pizzaEsp', label: 'Pizzas Especiais', menu: 'Pizzas Especiais' },
  { id: 'esfirra', label: 'Esfirras', menu: 'Esfirras' },
  { id: 'acomp', label: 'Batatas e porções', menu: 'Acompanhamentos' },
  { id: 'bebida', label: 'Bebidas', menu: 'Bebidas' },
  { id: 'comboLanche', label: 'Combos de lanche (1 a 5 pessoas)' },
  { id: 'comboPizza', label: 'Combos de pizza (1 a 5 pessoas)' }
];
const WK_DAYS = [['Seg', 'segunda', 1], ['Ter', 'terça', 2], ['Qua', 'quarta', 3], ['Qui', 'quinta', 4], ['Sex', 'sexta', 5], ['Sáb', 'sábado', 6], ['Dom', 'domingo', 0]];
const emptyWeek = () => ({ on: true, days: Array.from({ length: 7 }, () => ({})), qty: [] });
let wk = emptyWeek(), wkMissing = false;
const QTY_OPTS = [['hamb', 'Hambúrgueres (todos)'], ['hambTrad', 'Hambúrgueres tradicionais'], ['hambArt', 'Hambúrgueres artesanais'], ['esfirra', 'Esfirras'], ['acomp', 'Batatas e porções'], ['bebida', 'Bebidas']];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
async function loadWeekly() {
  const { data, error } = await db.from('site_settings').select('value').eq('key', 'weekly_promos').maybeSingle();
  wkMissing = !!error;
  const v = !error && data?.value;
  wk = emptyWeek();
  if (v && Array.isArray(v.days)) { wk.on = v.on !== false; wk.days = Array.from({ length: 7 }, (_, i) => ({ ...(v.days[i] || {}) })); wk.qty = Array.isArray(v.qty) ? v.qty : []; }
}
function wkRead() {
  const days = Array.from({ length: 7 }, () => ({}));
  document.querySelectorAll('#wkGrid input').forEach(i => {
    const p = Math.round(Number(i.value));
    if (p >= 1 && p <= 99) days[Number(i.dataset.d)][i.dataset.c] = p;
  });
  const qty = [...document.querySelectorAll('#wkRules .wk-rule')].map(el => ({
    cat: el.querySelector('[data-f=cat]').value,
    min: Math.round(Number(el.querySelector('[data-f=min]').value)),
    pct: Math.round(Number(el.querySelector('[data-f=pct]').value)),
    days: [...el.querySelectorAll('[data-d]:checked')].map(i => Number(i.dataset.d))
  })).filter(r => r.min >= 2 && r.pct >= 1 && r.pct <= 99 && r.days.length);
  return { on: $('#wkOn').checked, days, qty };
}
function ruleHtml(r = { cat: 'hamb', min: 3, pct: 10, days: ALL_DAYS }) {
  const days = Array.isArray(r.days) && r.days.length ? r.days : ALL_DAYS;
  return `<div class="wk-rule"><div class="wk-rule-main">
    <label>Na compra de<input type="number" inputmode="numeric" min="2" max="99" step="1" data-f="min" value="${r.min}"></label>
    <label>ou mais<select data-f="cat">${QTY_OPTS.map(([id, l]) => `<option value="${id}" ${id === r.cat ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>desconto (%)<input type="number" inputmode="numeric" min="1" max="99" step="1" data-f="pct" value="${r.pct}"></label>
    <button type="button" class="danger small" data-rule-del aria-label="Remover regra">✕</button></div>
    <div class="wk-rule-days">${WK_DAYS.map(d => `<label class="wk-day"><input type="checkbox" data-d="${d[2]}" ${days.includes(d[2]) ? 'checked' : ''}> ${d[0]}</label>`).join('')}</div></div>`;
}
function renderRules(list) {
  $('#wkRules').innerHTML = list.length ? list.map(ruleHtml).join('') : '<p class="muted" style="margin:6px 0">Nenhuma regra por quantidade. Clique em “Adicionar regra”.</p>';
  wkUpdateToday();
}
function wkFill(days, qty = []) {
  document.querySelectorAll('#wkGrid input').forEach(i => { i.value = days[Number(i.dataset.d)]?.[i.dataset.c] || ''; });
  renderRules(qty);
}
function wkUpdateToday() {
  const cur = wkRead(), d = new Date().getDay(), day = cur.days[d], name = WK_DAYS.find(x => x[2] === d)[1];
  const active = WK_CATS.filter(c => day[c.id]);
  const money0 = v => money(v);
  const ex = active.map(c => {
    if (!c.menu) return `${c.label}: ${day[c.id]}% de desconto no total`;
    const p = products.find(x => x.category === c.menu && String(x.product_key).split('-').length < 3) || products.find(x => x.category === c.menu);
    const np = p && roundPromoPrice(Number(p.price), day[c.id]);
    return `${c.label}: ${day[c.id]}%` + (np ? ` (ex.: ${String(p.name).replace(/\s*\([^)]*\)\s*$/, '')} ${money0(p.price)} → ${money0(np)})` : '');
  });
  const rulesToday = cur.qty.filter(r => r.days.includes(d)).map(r => `${r.min}+ ${QTY_OPTS.find(o => o[0] === r.cat)[1].toLowerCase()}: ${r.pct}% OFF`);
  const parts = [...ex, ...rulesToday.map(t => 'Por quantidade → ' + t)];
  $('#wkToday').textContent = !cur.on ? 'As promoções da semana estão desligadas.'
    : parts.length ? `Hoje (${name}) o site mostra: ` + parts.join(' · ') + '.' : `Hoje (${name}) não tem promoção automática.`;
}
function renderWeekly() {
  $('#wkSetup').classList.toggle('hidden', !wkMissing);
  $('#wkOn').checked = wk.on;
  const today = new Date().getDay();
  $('#wkGrid').innerHTML = `<table class="wk"><thead><tr><th style="text-align:left;padding-left:12px">Desconto em %</th>${WK_DAYS.map(d => `<th class="${d[2] === today ? 'today' : ''}">${d[0]}${d[2] === today ? '<br><small>hoje</small>' : ''}</th>`).join('')}</tr></thead><tbody>${
    WK_CATS.map(c => `<tr><th scope="row">${esc(c.label)}</th>${WK_DAYS.map(d => `<td class="${d[2] === today ? 'today' : ''}"><input type="number" inputmode="numeric" min="1" max="99" step="1" placeholder="–" data-c="${c.id}" data-d="${d[2]}" aria-label="${esc(c.label)} na ${d[1]}, desconto em %" value="${wk.days[d[2]][c.id] || ''}"></td>`).join('')}</tr>`).join('')}</tbody></table>`;
  renderRules(wk.qty || []);
}
$('#wkGrid').addEventListener('input', wkUpdateToday);
$('#wkRules').addEventListener('input', wkUpdateToday);
$('#wkRules').addEventListener('change', wkUpdateToday);
$('#wkRules').addEventListener('click', e => { if (e.target.closest('[data-rule-del]')) { e.target.closest('.wk-rule').remove(); if (!document.querySelector('#wkRules .wk-rule')) renderRules([]); else wkUpdateToday(); } });
$('#wkAddRule').onclick = () => { const cur = wkRead().qty; renderRules([...cur, { cat: 'hamb', min: 3, pct: 10, days: ALL_DAYS }]); };
$('#wkOn').addEventListener('change', wkUpdateToday);
$('#wkClear').onclick = () => { if (confirm('Limpar todas as porcentagens da semana? (só salva quando você clicar em “Salvar semana”)')) wkFill(emptyWeek().days, []); };
$('#wkSample').onclick = () => {
  const days = emptyWeek().days;
  days[1] = { hambTrad: 15, hambArt: 10 };            // segunda: hambúrguer
  days[2] = { pizzaTrad: 15, pizzaEsp: 10 };          // terça: pizza
  days[3] = { esfirra: 15, acomp: 10 };               // quarta: esfirra e batata
  days[4] = { comboLanche: 10, comboPizza: 10 };      // quinta: combos
  days[5] = { hambArt: 10, pizzaEsp: 10, comboLanche: 5 };
  days[6] = { comboLanche: 10, comboPizza: 10 };
  days[0] = { comboLanche: 15, comboPizza: 15 };
  wkFill(days, [{ cat: 'hamb', min: 3, pct: 10, days: ALL_DAYS }, { cat: 'hamb', min: 5, pct: 15, days: ALL_DAYS }, { cat: 'esfirra', min: 5, pct: 10, days: ALL_DAYS }]);
  say('Sugestão preenchida. Ajuste os números e clique em “Salvar semana”.');
};
$('#weeklyForm').addEventListener('submit', async e => {
  e.preventDefault();
  const v = wkRead();
  const { error } = await db.from('site_settings').upsert({ key: 'weekly_promos', value: v, updated_at: new Date().toISOString() });
  if (error) { say('Não foi possível salvar. Confirme que o arquivo mais-pedidos.sql foi executado: ' + error.message, true); return; }
  wk = v; wkMissing = false; renderWeekly();
  say('Semana salva! O site aplica as promoções automaticamente em até 2 minutos.');
});

/* ===== Navegação por abas e atualização manual ===== */
document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => {
  document.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('active', x === b));
  ['orders', 'stock', 'favorites', 'promotions', 'sales'].forEach(t => $('#' + t + 'Tab').classList.toggle('hidden', t !== b.dataset.tab));
  if (b.dataset.tab === 'sales') renderSales();
});
$('#refresh').onclick = async () => { await refreshAll(); say('Dados atualizados.'); };

/* ===== Início: retoma a sessão se já estiver logado ===== */
if (db) {
  db.auth.onAuthStateChange((event, session) => { if (event === 'SIGNED_OUT' || !session) showLogin(); });
  db.auth.getSession().then(({ data }) => { if (data.session) boot(); });
}
