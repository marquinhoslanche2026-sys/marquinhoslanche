/* =====================================================================
   Marquinho's Lanches — lógica do site (cardápio, carrinho, pedido)
   Depende de: js/menu-data.js (MENU) e backend-config.js (opcional)
   ===================================================================== */
'use strict';

/* ===== Configuração do estabelecimento ===== */
const CFG = {
  name: "Marquinho’s Lanches",
  wa: "5593991759806",
  fee: 5,
  hours: [19.5, 24], // 19h30 às 00h, todos os dias
  pix: { key: "02106038283" }
};
const SIZE_NAMES = ["Pequena", "Média", "Grande", "Família"];
const SIZE_SLICES = ["4 fatias", "6 fatias", "8 fatias", "12 fatias"];
const PIZZA_LIMITS = [1, 2, 3, 3];
/* Organização visual do cardápio (só aparência: as chaves dos produtos, como "2-0-1", NÃO mudam).
   Cada seção agrupa categorias do MENU (cats) e mostra um subtítulo para cada uma. */
const SECTIONS = [
  { id: "s-hamb", nav: "Hambúrgueres", title: "Hambúrgueres", subs: [
    { cat: "Hambúrguer Industrial", title: "Tradicionais", desc: "Os clássicos de lanchonete, bem servidos" },
    { cat: "Hambúrguer Artesanal", title: "Artesanais", desc: "Pão brioche e hambúrguer artesanal" }
  ] },
  { id: "s-pizza", nav: "Pizzas", title: "Pizzas", note: "Pequena: 1 sabor · Média: até 2 · Grande e Família: até 3", subs: [
    { cat: "Pizzas Tradicionais", title: "Tradicionais", desc: "Os sabores clássicos" },
    { cat: "Pizzas Especiais", title: "Especiais", desc: "Recheios mais completos" }
  ] },
  { id: "s-esf", nav: "Esfirras", title: "Esfirras", subs: [{ cat: "Esfirras" }] },
  { id: "s-acomp", nav: "Batatas", title: "Batatas e porções", subs: [{ cat: "Acompanhamentos" }] },
  { id: "s-beb", nav: "Bebidas", title: "Bebidas", subs: [{ cat: "Bebidas" }] }
];

/* Título usado pelo painel nas promoções automáticas (não altere) */
const AUTO_TITLE = "PROMOÇÃO AUTOMÁTICA";
/* "Mais pedidos" é configurado no painel (aba "Mais pedidos"). Esta lista só é usada se o site não conseguir ler essa configuração. Formato [categoria, nome do item] */
const FAVORITES = [
  ["Hambúrguer Industrial", "X-Salada"],
  ["Hambúrguer Industrial", "X-Bacon"],
  ["Hambúrguer Industrial", "X-Tudo"],
  ["Hambúrguer Artesanal", "Picanha Barbecue"],
  ["Hambúrguer Artesanal", "X-Bacon Artesanal"]
];
/* Sugestões mostradas no carrinho quando o cliente ainda não escolheu bebida / acompanhamento */
const UPSELL_DRINKS = [["Bebidas", "Refrigerante lata"], ["Bebidas", "Suco natural 400 ml"], ["Bebidas", "Refrigerante 2 litros"]];
const UPSELL_SIDES = [["Acompanhamentos", "Batata Tradicional"], ["Acompanhamentos", "Mini Nuggets"], ["Acompanhamentos", "Batata com Cheddar"]];

/* ===== Utilidades ===== */
const $ = s => document.querySelector(s);
const R = v => "R$ " + Number(v || 0).toFixed(2).replace(".", ",");
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const REDUCED_MOTION = matchMedia("(prefers-reduced-motion:reduce)").matches;
const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || "null") ?? d; } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* sem armazenamento */ } };

/* ===== Backend (Supabase) ===== */
const BACKEND = window.ML_BACKEND || {};
const backendReady = () => !!(BACKEND.url && BACKEND.anonKey && window.supabase &&
  BACKEND.url.startsWith("https://") && !BACKEND.anonKey.includes("COLE_"));
const db = backendReady() ? window.supabase.createClient(BACKEND.url, BACKEND.anonKey) : null;
let availability = {};
let promotions = [];
let weekly = null;   // promoções automáticas da semana (painel → site_settings "weekly_promos")

/* Preço promocional arredondado: produtos até R$ 19,99 em múltiplos de R$ 0,50 (fica mais fiel ao % prometido);
   acima disso, reais inteiros. Se não gerar desconto, tenta R$ 0,10 e centavos. */
function roundPromoPrice(base, percent) {
  const raw = base * (1 - percent / 100);
  for (const step of base < 20 ? [0.5, 0.1, 0.01] : [1, 0.5, 0.1, 0.01]) {
    const v = Math.round(Math.round(raw / step) * step * 100) / 100;
    if (v > 0 && v < base) return v;
  }
  return null;
}
const WEEK_CATS = { hambTrad: ["Hambúrguer Industrial"], hambArt: ["Hambúrguer Artesanal"], pizzaTrad: ["Pizzas Tradicionais"], pizzaEsp: ["Pizzas Especiais"], esfirra: ["Esfirras"], acomp: ["Acompanhamentos"], bebida: ["Bebidas"] };
const WEEK_LABELS = { hambTrad: "Hambúrgueres tradicionais", hambArt: "Hambúrgueres artesanais", pizzaTrad: "Pizzas tradicionais", pizzaEsp: "Pizzas especiais", esfirra: "Esfirras", acomp: "Batatas e porções", bebida: "Bebidas", comboLanche: "Combos de lanche", comboPizza: "Combos de pizza" };
/* ---- "Leve mais, pague menos": desconto por quantidade (regras do painel: weekly.qty) ---- */
const QTY_CATS = {
  hamb: { cats: ["Hambúrguer Industrial", "Hambúrguer Artesanal"], label: "hambúrgueres" },
  hambTrad: { cats: ["Hambúrguer Industrial"], label: "hambúrgueres tradicionais" },
  hambArt: { cats: ["Hambúrguer Artesanal"], label: "hambúrgueres artesanais" },
  esfirra: { cats: ["Esfirras"], label: "esfirras" },
  acomp: { cats: ["Acompanhamentos"], label: "batatas e porções" },
  bebida: { cats: ["Bebidas"], label: "bebidas" }
};
const QTY_VIEW = { "s-hamb": ["hamb", "hambTrad", "hambArt"], "s-esf": ["esfirra"], "s-acomp": ["acomp"], "s-beb": ["bebida"] };
function qtyRules() {
  if (!weekly || weekly.on === false || !Array.isArray(weekly.qty)) return [];
  const d = new Date().getDay();
  return weekly.qty.map(r => ({ cat: r.cat, min: Math.round(Number(r.min)), pct: Math.round(Number(r.pct)), days: r.days }))
    .filter(r => QTY_CATS[r.cat] && r.min >= 2 && r.pct >= 1 && r.pct <= 99 && (!Array.isArray(r.days) || !r.days.length || r.days.includes(d)));
}
/* Só entram itens avulsos sem outra promoção (não acumula com promoção do produto nem com combos) */
function qtyCategory(k) {
  if (combos[k] || productOffer(k)) return null;
  const x = flat.find(v => v.k === k);
  return x && x.k.split("-").length < 3 ? MENU[x.ci].n : null;
}
function qtyCount(rule) {
  return Object.keys(cart).reduce((a, k) => a + (QTY_CATS[rule.cat].cats.includes(qtyCategory(k)) ? cart[k] : 0), 0);
}
function qtyDeal(k) {
  const cat = qtyCategory(k);
  if (!cat) return null;
  let best = null;
  qtyRules().forEach(r => {
    if (!QTY_CATS[r.cat].cats.includes(cat) || qtyCount(r) < r.min) return;
    if (!best || r.pct > best.pct) best = r;
  });
  if (!best) return null;
  const unit = roundPromoPrice(flat.find(v => v.k === k).p, best.pct);
  return unit ? { pct: best.pct, min: best.min, unit, label: QTY_CATS[best.cat].label } : null;
}
const dealStripHtml = secId => (QTY_VIEW[secId] || []).flatMap(id => qtyRules().filter(r => r.cat === id))
  .sort((a, b) => a.min - b.min)
  .map(r => `<div class="deal-strip">🎉 Leve <b>${r.min}+</b> ${QTY_CATS[r.cat].label} e ganhe <b>${r.pct}% OFF</b></div>`).join("");
function dealBannerHtml() {
  const rules = qtyRules().sort((a, b) => a.cat.localeCompare(b.cat) || a.min - b.min);
  if (!rules.length) return "";
  return `<article class="promo-item"><div class="pi-main"><span class="promo-off">LEVE MAIS</span><b>PAGUE MENOS</b><small>${rules.map(r => `${r.min}+ ${QTY_CATS[r.cat].label}: ${r.pct}% OFF`).map(esc).join("<br>")}</small>${endHtml(endOfToday())}</div>
    <div class="promo-prices"><span class="promo-note">O desconto aparece sozinho no carrinho</span></div></article>`;
}
/* Avisos no carrinho: "falta 1 para ganhar X% OFF" */
function nudgeHtml() {
  const out = [];
  Object.keys(QTY_CATS).forEach(id => {
    const rs = qtyRules().filter(r => r.cat === id).sort((a, b) => a.min - b.min);
    if (!rs.length) return;
    const n = qtyCount(rs[0]);
    if (!n) return;
    const next = rs.find(r => n < r.min);
    if (next) { const f = next.min - n; out.push(`<div class="upsell nudge">🎉 ${f === 1 ? "Falta" : "Faltam"} <b>${f}</b> para ganhar <b>${next.pct}% OFF</b> em ${QTY_CATS[id].label}</div>`); }
  });
  return out.join("");
}

const weekDay = () => (weekly && weekly.on !== false && Array.isArray(weekly.days) && weekly.days[new Date().getDay()]) || {};
const dayPct = id => { const p = Math.round(Number(weekDay()[id])); return p >= 1 && p <= 99 ? p : 0; };
const comboPct = which => dayPct(which === "pizza" ? "comboPizza" : "comboLanche");
const discounted = (sum, pct) => (pct > 0 ? (roundPromoPrice(sum, pct) ?? sum) : sum);
const endOfToday = () => { const d = new Date(); d.setHours(23, 59, 59, 0); return d.toISOString(); };
/* Descontos do dia nos produtos: viram promoções "virtuais"; promoção manual do mesmo produto tem prioridade */
function weeklyOffers() {
  const out = [], end = endOfToday();
  Object.entries(WEEK_CATS).forEach(([id, cats]) => {
    const pct = dayPct(id);
    if (!pct) return;
    cats.forEach(cn => {
      const ci = catIndex(cn);
      flat.filter(x => x.ci === ci).forEach(x => {
        if (availability[x.k] === false) return;
        if (promotions.some(o => o.promo_type !== "combo" && o.product_key === x.k)) return;
        const price = roundPromoPrice(x.p, pct);
        if (price) out.push({ id: "wk-" + x.k, wk: true, promo_type: "product", product_key: x.k, promo_price: price, discount_percent: pct, title: AUTO_TITLE, combo_items: [], ends_at: end });
      });
    });
  });
  return out;
}
function weeklyBannerHtml() {
  const groups = new Map();
  Object.keys(WEEK_LABELS).forEach(id => { const p = dayPct(id); if (p) groups.set(p, [...(groups.get(p) || []), WEEK_LABELS[id]]); });
  return [...groups].sort((a, b) => b[0] - a[0]).map(([pct, names]) =>
    `<article class="promo-item"><div class="pi-main"><span class="promo-off">${pct}% OFF</span><b>OFERTA DE HOJE</b><small>${esc(names.join(" · "))}</small>${endHtml(endOfToday())}</div>
      <div class="promo-prices"><span class="promo-note">Desconto aplicado automaticamente no cardápio</span></div></article>`).join("");
}

/* ===== Lista plana de produtos (chave => item) ===== */
/* Nome completo (carrinho, WhatsApp e painel): "Esfirra sabor X", "X-Burguer (Industrial)"... */
const fname = x => x.fn || x.n;
function fullName(ci, n) {
  const cat = MENU[ci].n;
  if (cat === "Esfirras") return `Esfirra sabor ${n.replace(/^de\s+/i, "")}`;
  if (/^Hamb/.test(cat)) { const t = cat.split(" ")[1]; return new RegExp(t, "i").test(n) ? n : `${n} (${t})`; }
  return n;
}
const flat = [];
MENU.forEach((c, ci) => c.i.forEach((x, ii) => {
  if (Array.isArray(x[2])) {
    x[2].forEach((p, s) => flat.push({ k: `${ci}-${ii}-${s}`, ci, n: `Pizza ${x[0]} (${SIZE_NAMES[s]})`, d: x[1], p }));
  } else {
    flat.push({ k: `${ci}-${ii}`, ci, n: x[0], fn: fullName(ci, x[0]), d: x[1], p: x[2] });
  }
}));
const catIndex = name => MENU.findIndex(c => c.n === name);
const findItem = ([cat, name]) => flat.find(x => MENU[x.ci].n === cat && x.n === name);
const fallbackFavs = () => FAVORITES.map(findItem).filter(Boolean).map(x => x.k);
let favKeys = db ? null : fallbackFavs();   // null = ainda carregando
const favItems = () => (favKeys || []).map(k => flat.find(x => x.k === k)).filter(x => x && x.k.split("-").length < 3 && isAvailable(x.k));
const isAvailable = k => availability[k] !== false;

/* ===== Estado do carrinho ===== */
let cart = lsGet("ml_cart3", {});
let notes = lsGet("ml_notes3", {});
let combos = lsGet("ml_combos3", {});
const saveCart = () => { lsSet("ml_cart3", cart); lsSet("ml_notes3", notes); lsSet("ml_combos3", combos); };

/* ===== Promoções ===== */
const entryKey = i => (typeof i === "string" ? i : i.product_key);
const entryQty = i => (typeof i === "string" ? 1 : Number(i.quantity) || 1);
const offerQuantity = o => {
  const e = (o?.combo_items || []).find(i => entryKey(i) === o.product_key);
  return Math.max(1, e ? entryQty(e) : 1);
};
const productOffer = k => promotions.find(o => o.promo_type !== "combo" && o.product_key === k);
const promoPct = (normal, oq, o) => {
  const p = Math.round((1 - Number(o.promo_price) / (normal * oq)) * 100);
  return p > 0 ? `-${p}%` : "PROMOÇÃO";
};

function lineTotal(k) {
  if (combos[k]) return Number(combos[k].p) * cart[k];
  const x = flat.find(v => v.k === k);
  if (!x) return 0;
  const offer = productOffer(k);
  if (!offer) { const d = qtyDeal(k); return (d ? d.unit : x.p) * cart[k]; }
  const q = offerQuantity(offer), price = Number(offer.promo_price);
  if (q <= 1) return price * cart[k];
  return Math.floor(cart[k] / q) * price + (cart[k] % q) * x.p;
}
function by(k) {
  if (combos[k]) return combos[k];
  const x = flat.find(v => v.k === k);
  if (!x) return undefined;
  const offer = productOffer(k);
  return offer && offerQuantity(offer) === 1 ? { ...x, p: Number(offer.promo_price) } : x;
}

/* Remove do carrinho o que deixou de existir */
Object.keys(cart).forEach(k => { if (!by(k)) delete cart[k]; });
Object.keys(combos).forEach(k => { if (!cart[k]) delete combos[k]; });

const subtotal = () => Object.keys(cart).reduce((s, k) => s + lineTotal(k), 0);
const itemCount = () => Object.values(cart).reduce((a, b) => a + b, 0);
const isDelivery = () => $("input[name=t]:checked").value === "Entrega";
const grandTotal = () => subtotal() + (isDelivery() ? CFG.fee : 0);

function isOpenNow() {
  if (!CFG.hours) return true;
  const n = new Date(), h = n.getHours() + n.getMinutes() / 60, [o, c] = CFG.hours;
  return c > o ? h >= o && h < c : h >= o || h < c;
}

/* ===== Sincronização com o painel ===== */
async function syncAvailability() {
  if (!db) return;
  try {
    const [pr, of, fv, wkr] = await Promise.all([
      db.from("products").select("product_key,available"),
      db.from("promotions").select("id,title,product_key,promo_price,discount_percent,promo_type,combo_items,active,starts_at,ends_at").eq("active", true),
      db.from("site_settings").select("value").eq("key", "favorites").maybeSingle(),
      db.from("site_settings").select("value").eq("key", "weekly_promos").maybeSingle()
    ]);
    if (pr.error) throw pr.error;
    favKeys = fv.error ? fallbackFavs() : (Array.isArray(fv.data?.value) ? fv.data.value.map(String) : []);
    availability = Object.fromEntries((pr.data || []).map(p => [p.product_key, p.available]));
    const now = Date.now();
    promotions = (of.error ? [] : (of.data || [])).filter(o =>
      (!o.starts_at || new Date(o.starts_at).getTime() <= now) &&
      (!o.ends_at || new Date(o.ends_at).getTime() >= now) &&
      (o.promo_type === "combo"
        ? (o.combo_items || []).every(i => availability[entryKey(i)] !== false)   // combo some se algum item acabou
        : availability[o.product_key] !== false));
    weekly = wkr.error ? null : (wkr.data?.value ?? null);
    promotions = promotions.concat(weeklyOffers());
    renderPromotions();
    renderTabs();
    renderMenu();
    renderCart();
  } catch (e) {
    console.warn("Sincronização remota indisponível:", e.message);
    $("#promoBanner").hidden = true;
    if (favKeys === null) { favKeys = fallbackFavs(); renderTabs(); renderMenu(); }
  }
}

function comboNames(o) {
  return (o.combo_items || []).map(i => {
    const p = flat.find(x => x.k === entryKey(i));
    return p ? `${entryQty(i)}× ${fname(p)}` : null;
  }).filter(Boolean);
}
/* Tempo restante da oferta */
const endLabel = iso => {
  if (!iso) return "";
  const ms = new Date(iso) - Date.now();
  if (ms <= 0) return "";
  if (ms < 864e5) { const h = Math.floor(ms / 36e5), m = Math.floor(ms % 36e5 / 6e4); return `⏳ Termina em ${h ? h + "h " : ""}${m}min`; }
  const d = new Date(iso);
  return `Até ${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const endHtml = iso => { const t = endLabel(iso); return t ? `<span class="promo-end" data-end="${esc(iso)}">${t}</span>` : ""; };
setInterval(() => document.querySelectorAll(".promo-end").forEach(el => { const t = endLabel(el.dataset.end); el.textContent = t; el.hidden = !t; }), 30000);

function autoBannerHtml(auto) {
  if (!auto.length) return "";
  const label = x => (x.k.split("-").length >= 3 ? x.n.replace(/\s*\([^)]*\)\s*$/, "") : fname(x));
  const groups = new Map();   // % => nomes dos produtos
  auto.forEach(o => {
    const pct = Math.round(Number(o.discount_percent)) || 0, x = flat.find(z => z.k === o.product_key);
    if (!groups.has(pct)) groups.set(pct, { set: new Set(), end: null });
    const g = groups.get(pct);
    g.set.add(label(x));
    if (o.ends_at && (!g.end || new Date(o.ends_at) < new Date(g.end))) g.end = o.ends_at;
  });
  return [...groups].sort((a, b) => b[0] - a[0]).map(([pct, g]) => {
    const names = [...g.set];
    const txt = names.slice(0, 4).join(", ") + (names.length > 4 ? ` e mais ${names.length - 4}` : "");
    return `<article class="promo-item"><div class="pi-main"><span class="promo-off">${pct ? pct + "% OFF" : "OFERTA"}</span><b>DESCONTO ESPECIAL</b><small>${esc(txt)}</small>${endHtml(g.end)}</div>
      <div class="promo-prices"><span class="promo-note">Preço já com desconto no cardápio</span></div></article>`;
  }).join("");
}
function renderPromotions() {
  const box = $("#promoBanner"), list = $("#promoList");
  const isAuto = o => o.title === AUTO_TITLE && o.promo_type !== "combo" && !o.wk;
  const auto = promotions.filter(o => isAuto(o) && flat.some(x => x.k === o.product_key));
  const valid = promotions.filter(o => !isAuto(o) && !o.wk).map(o => ({ ...o, item: flat.find(x => x.k === o.product_key), names: comboNames(o) }))
    .filter(o => o.promo_type === "combo" ? o.names.length >= 2 : !!o.item);
  box.classList.remove("loading");
  const wkHtml = weeklyBannerHtml() + dealBannerHtml();
  if (!valid.length && !auto.length && !wkHtml) { box.hidden = true; return; }
  box.hidden = false;
  list.innerHTML = wkHtml + autoBannerHtml(auto) + valid.map(o => {
    const combo = o.promo_type === "combo";
    const name = combo ? (o.title || "COMBO PROMOCIONAL") : (o.title && o.title !== "OFERTA ESPECIAL" ? o.title : o.item.n);
    const desc = combo ? o.names.join(" + ") : fname(o.item);
    const old = combo
      ? o.combo_items.reduce((sum, it) => { const p = flat.find(x => x.k === entryKey(it)); return sum + (p ? p.p * entryQty(it) : 0); }, 0)
      : o.item.p * offerQuantity(o);
    return `<article class="promo-item"><div class="pi-main">${o.discount_percent ? `<span class="promo-off">${Math.round(Number(o.discount_percent))}% OFF</span>` : ""}<b>${esc(name)}</b><small>${esc(desc)}</small>${endHtml(o.ends_at)}</div>
      <div class="promo-prices"><span class="promo-old">${R(old)}</span><strong class="promo-new">${R(o.promo_price)}</strong></div>
      ${combo ? `<button class="add promo-btn" data-promo-add="${esc(o.id)}">Adicionar combo</button>` : ""}</article>`;
  }).join("");
}

/* ===== Cardápio ===== */
const qtyControl = k => cart[k]
  ? `<div class="st2"><button data-a="m" data-k="${k}" aria-label="Diminuir quantidade de ${esc(fname(by(k)))}">−</button><span aria-label="Quantidade">${cart[k]}</span><button data-a="p" data-k="${k}" aria-label="Aumentar quantidade de ${esc(fname(by(k)))}">+</button></div>`
  : `<button class="add plus" data-a="p" data-k="${k}" aria-label="Adicionar ${esc(fname(by(k)))}">+</button>`;

/* ---- Navegação: início (botões de categoria) → uma categoria por vez ---- */
const ICONS = { favs: "⭐", combos: "🎁", "s-hamb": "🍔", "s-pizza": "🍕", "s-esf": "🥙", "s-acomp": "🍟", "s-beb": "🥤" };
const COMBO_SUBS = [{ title: "De lanche" }, { title: "De pizza" }];
let view = null, subIdx = 0, pzView = 0;
const viewList = () => [...(favItems().length ? [{ id: "favs", nav: "Mais pedidos" }] : []), { id: "combos", nav: "Combos" }, ...SECTIONS];
function setView(v, sub = 0, push = true) {
  view = v || null; subIdx = sub;
  renderTabs(); renderMenu();
  if (push) history.pushState({ v: view }, "");
  const l = $("#list"); l.classList.remove("enter"); void l.offsetWidth; l.classList.add("enter");
  window.scrollTo({ top: view ? Math.max(0, $("#menu").offsetTop - 124) : 0, behavior: "auto" });
}
addEventListener("popstate", e => setView(e.state && e.state.v, 0, false));

/* ---- Linhas compactas ---- */
const tagHtml = (promo, pct) => promo ? `<span class="tag promo">🔥 ${pct}</span>` : "";
function itemRow(x) {
  const off = !isAvailable(x.k), offer = productOffer(x.k), oq = offer ? offerQuantity(offer) : 1;
  const normal = flat.find(z => z.k === x.k)?.p || x.p;
  const price = offer ? `<span class="pr"><del>${R(normal * oq)}</del><b>${R(oq > 1 ? offer.promo_price : x.p)}</b></span>` : `<span class="pr"><b>${R(x.p)}</b></span>`;
  return `<article class="row ${off ? "unavailable" : ""}"><div class="row-main" data-a="tog"><div class="nm"><b>${esc(x.n)}</b>${tagHtml(offer, offer ? promoPct(normal, oq, offer) : "")}</div>
    ${x.d ? `<span class="ds">${esc(x.d)}</span>` : ""}
    ${offer && oq > 1 ? `<span class="deal">${oq} por ${R(offer.promo_price)}</span>` : ""}
    ${off ? '<span class="stock-note">Indisponível no momento</span>' : ""}</div>
    <div class="row-side">${price}${off ? "" : qtyControl(x.k)}</div></article>`;
}
function pizzaRow(x, ci, ii) {
  const s = pzView, off = !isAvailable(`${ci}-${ii}-${s}`), p = flavorPrice(ci, ii, s), base = x[2][s], promo = p < base;
  return `<article class="row ${off ? "unavailable" : ""}"><div class="row-main" data-a="tog"><div class="nm"><b>${esc(x[0])}</b>${tagHtml(promo, "-" + Math.round((1 - p / base) * 100) + "%")}</div>
    <span class="ds">${esc(x[1])}</span>${off ? '<span class="stock-note">Indisponível neste tamanho</span>' : ""}</div>
    <div class="row-side"><span class="pr">${promo ? `<del>${R(base)}</del>` : ""}<b>${R(p)}</b></span>${off ? "" : `<button class="add plus" data-a="pzb" data-k="${ci}-${ii}" data-size="${s}" aria-label="Montar pizza ${esc(x[0])}">+</button>`}</div></article>`;
}
const sizeBar = () => `<div class="seg sizes" role="group" aria-label="Tamanho da pizza">${SIZE_NAMES.map((n, i) => `<button class="${i === pzView ? "on" : ""}" data-a="psz" data-k="${i}"><span>${n}</span><small>${SIZE_SLICES[i]}</small></button>`).join("")}</div>
  <p class="hint">Escolha o tamanho e toque no sabor · ${SIZE_NAMES[pzView]}: até ${PIZZA_LIMITS[pzView]} sabor${PIZZA_LIMITS[pzView] > 1 ? "es" : ""}</p>`;
const catRows = (ci, q = "") => MENU[ci].i.map((x, ii) => ({ x, ii })).filter(o => !q || (o.x[0] + " " + o.x[1]).toLowerCase().includes(q))
  .map(o => Array.isArray(o.x[2]) ? pizzaRow(o.x, ci, o.ii) : itemRow(by(`${ci}-${o.ii}`)));
const isPizzaCat = ci => Array.isArray(MENU[ci].i[0]?.[2]);

function homeHtml() {
  return `<div class="tiles">${viewList().map(v => `<button class="tile" data-a="go" data-k="${v.id}"><span class="ic" aria-hidden="true">${ICONS[v.id] || "🍽️"}</span><b>${v.nav}</b></button>`).join("")}</div>`;
}
function viewHtml() {
  const sec = SECTIONS.find(x => x.id === view);
  const title = view === "favs" ? "Mais pedidos" : view === "combos" ? "Combos" : sec.title;
  const subs = view === "favs" ? [] : view === "combos" ? COMBO_SUBS : sec.subs;
  if (subIdx >= subs.length) subIdx = 0;
  const seg = subs.length > 1 ? `<div class="seg" role="tablist">${subs.map((s, i) => `<button class="${i === subIdx ? "on" : ""}" data-a="sub" data-k="${i}">${s.title}</button>`).join("")}</div>` : "";
  let body;
  if (view === "favs") body = favItems().map(x => itemRow(by(x.k))).join("");
  else if (view === "combos") body = comboRows(subIdx);
  else {
    const ci = catIndex(subs[subIdx].cat);
    body = (isPizzaCat(ci) ? sizeBar() : "") + catRows(ci).join("");
  }
  return `<h2 class="vt">${title}</h2>${dealStripHtml(view)}${seg}<div class="rows">${body || '<p class="empty">Nenhum item disponível.</p>'}</div>`;
}
function searchHtml(q) {
  let out = "", pizzaBar = false;
  SECTIONS.forEach(sec => sec.subs.forEach(sub => {
    const ci = catIndex(sub.cat), rows = catRows(ci, q);
    if (!rows.length) return;
    let bar = "";
    if (isPizzaCat(ci) && !pizzaBar) { bar = sizeBar(); pizzaBar = true; }
    out += `<h3 class="grp">${sec.title}${sub.title ? " · " + sub.title : ""}</h3>${bar}<div class="rows">${rows.join("")}</div>`;
  }));
  return out || '<p class="empty">Nada encontrado. Tente outro nome.</p>';
}
function renderMenu() {
  const q = $("#q").value.toLowerCase().trim();
  $("#list").innerHTML = q ? searchHtml(q) : !view ? homeHtml() : viewHtml();
}

/* ===== Combos de lanches ===== */
const pick = (cats, re) => flat.filter(x => isAvailable(x.k) && cats.includes(MENU[x.ci].n) && (!re || re.test(x.n)));
const lanches = () => pick(["Hambúrguer Industrial", "Hambúrguer Artesanal"]);
const acomp = () => pick(["Acompanhamentos"]);
const label = x => fname(x);

/* Combos de lanche para 1 a 5 pessoas. O desconto do dia (% no painel) é aplicado sobre a soma dos itens escolhidos.
   "off" é um desconto fixo extra em R$ (opcional). */
const COMBOS = {
  solo: { n: "Combo Solo", pp: 1, t: "1 lanche + 1 acompanhamento + 1 refrigerante lata", off: 0,
    slots: () => [["Lanche", lanches()], ["Acompanhamento", acomp()], ["Bebida", pick(["Bebidas"], /lata/i)]] },
  casal: { n: "Combo Casal", pp: 2, t: "2 lanches + 1 acompanhamento + 1 refrigerante de 1 litro", off: 0,
    slots: () => [["Lanche 1", lanches()], ["Lanche 2", lanches()], ["Acompanhamento", acomp()], ["Bebida", pick(["Bebidas"], /1 litro/i)]] },
  trio: { n: "Combo Trio", pp: 3, t: "3 lanches + 2 acompanhamentos + 1 refrigerante de 2 litros", off: 0,
    slots: () => [["Lanche 1", lanches()], ["Lanche 2", lanches()], ["Lanche 3", lanches()], ["Acompanhamento 1", acomp()], ["Acompanhamento 2", acomp()], ["Bebida", pick(["Bebidas"], /2 litros/i)]] },
  familia: { n: "Combo Família", pp: 4, t: "4 lanches + 2 acompanhamentos + 1 refrigerante de 2 litros", off: 0,
    slots: () => [["Lanche 1", lanches()], ["Lanche 2", lanches()], ["Lanche 3", lanches()], ["Lanche 4", lanches()], ["Acompanhamento 1", acomp()], ["Acompanhamento 2", acomp()], ["Bebida", pick(["Bebidas"], /2 litros/i)]] },
  mega: { n: "Combo Mega", pp: 5, t: "5 lanches + 3 acompanhamentos + 2 refrigerantes de 2 litros", off: 0,
    slots: () => [["Lanche 1", lanches()], ["Lanche 2", lanches()], ["Lanche 3", lanches()], ["Lanche 4", lanches()], ["Lanche 5", lanches()], ["Acompanhamento 1", acomp()], ["Acompanhamento 2", acomp()], ["Acompanhamento 3", acomp()], ["Bebida 1", pick(["Bebidas"], /2 litros/i)], ["Bebida 2", pick(["Bebidas"], /2 litros/i)]] }
};
const PIZZA_COMBOS = [
  { id: "solo", n: "Combo Pizza Solo", pp: 1, t: "1 pizza pequena + batata tradicional + refrigerante lata", size: 0, batName: "Batata Tradicional", drink: /lata/i },
  { id: "casal", n: "Combo Pizza Casal", pp: 2, t: "1 pizza grande + batata especial + refrigerante de 1 litro", size: 2, batName: "Batata Especial", drink: /1 litro/i },
  { id: "trio", n: "Combo Pizza Trio", pp: 3, t: "1 pizza grande + Batata Big Family + refrigerante de 2 litros", size: 2, batName: "Batata Big Family", drink: /2 litros/i },
  { id: "familia", n: "Combo Pizza Família", pp: 4, t: "1 pizza família + Batata Big Family + refrigerante de 2 litros", size: 3, batName: "Batata Big Family", drink: /2 litros/i },
  { id: "mega", n: "Combo Pizza Mega", pp: 5, t: "1 pizza família + Barca de Fritas + refrigerante de 2 litros", size: 3, batName: "Barca de Fritas", drink: /2 litros/i }
];
const comboFrom = id => COMBOS[id].slots().reduce((a, s) => a + (s[1].length ? Math.min(...s[1].map(x => x.p)) : 0), 0) - COMBOS[id].off;
const basePrice = k => flat.find(v => v.k === k)?.p ?? 0;
const ppText = n => `👥 ${n} ${n === 1 ? "pessoa" : "pessoas"} · `;

function comboRows(sub) {
  const row = (n, t, side) => `<article class="row"><div class="row-main" data-a="tog"><div class="nm">${n}</div><span class="ds ds2">${t}</span></div><div class="row-side">${side}</div></article>`;
  if (sub === 0) {
    const pct = comboPct("lanche");
    return Object.keys(COMBOS).map(id => {
      const from = comboFrom(id), now = discounted(from, pct);
      return row(`<b>${COMBOS[id].n}</b>` + (pct ? `<span class="tag">🔥 -${pct}%</span>` : ""), ppText(COMBOS[id].pp) + COMBOS[id].t,
        `<span class="pr"><small>a partir de</small>${now < from ? `<del>${R(from)}</del>` : ""}<b>${R(now)}</b></span><button class="add" data-a="cbo" data-k="${id}">Montar</button>`);
    }).join("");
  }
  const pp = comboPct("pizza");
  return PIZZA_COMBOS.map(c => row(`<b>${c.n}</b>` + (pp ? `<span class="tag">🔥 -${pp}%</span>` : ""), ppText(c.pp) + c.t, `<button class="add" data-a="pzcombo" data-k="${c.id}">Montar</button>`)).join("");
}

let currentCombo = null;
const comboSelection = () => [...document.querySelectorAll("#cbs select")].map(s => by(s.value)).filter(Boolean);
function comboTotal() {
  const pct = comboPct("lanche"), sel = [...document.querySelectorAll("#cbs select")].map(s => s.value).filter(Boolean);
  let t;
  if (pct) { const sum = sel.reduce((a, k) => a + basePrice(k), 0); t = discounted(sum, pct) - COMBOS[currentCombo].off; $("#cbp").textContent = R(t); $("#cbsave").textContent = t < sum ? `Desconto do dia: de ${R(sum)} por ${R(t)}` : ""; }
  else { t = comboSelection().reduce((a, x) => a + x.p, 0) - COMBOS[currentCombo].off; $("#cbp").textContent = R(t); $("#cbsave").textContent = ""; }
  return t;
}
function openCombo(id) {
  currentCombo = id;
  const c = COMBOS[id], slots = c.slots();
  if (slots.some(s => !s[1].length)) { showToast("Alguns itens deste combo estão indisponíveis agora."); return; }
  $("#cbt").textContent = c.n;
  const pct = comboPct("lanche");
  $("#cbd").textContent = `${c.t} · ${c.pp} ${c.pp === 1 ? "pessoa" : "pessoas"}` + (pct ? ` · ${pct}% OFF hoje` : "") + (c.off ? " · desconto de " + R(c.off) : "");
  $("#cbs").innerHTML = slots.map(s => `<label>${s[0]}<select>${s[1].map(x => `<option value="${x.k}">${esc(label(x))} · ${R(pct ? basePrice(x.k) : x.p)}</option>`).join("")}</select></label>`).join("");
  comboTotal();
  openModal("#cbm");
}

/* ===== Montador de pizzas ===== */
let pzSize = 0, pzCombo = null;
const fillOptional = (sel, items) => { sel.innerHTML = '<option value="">Nenhum</option>' + items.map(x => `<option value="${x.k}">${esc(x.n)} · ${R(x.p)}</option>`).join(""); };

const flavorPrice = (ci, ii, s) => {
  const o = productOffer(`${ci}-${ii}-${s}`);
  return o && offerQuantity(o) === 1 ? Number(o.promo_price) : MENU[ci].i[ii][2][s];
};
function chosenFlavors() {
  return [...document.querySelectorAll("#pzflavors input:checked")].map(el => {
    const ci = Number(el.dataset.ci), ii = Number(el.dataset.ii), it = MENU[ci].i[ii];
    return { ci, ii, name: it[0], price: flavorPrice(ci, ii, pzSize), base: it[2][pzSize] };
  });
}
/* Regra de mistura: só tradicionais = preço do 1º sabor; só especiais = o maior; com os dois = tradicional + diferença dos especiais dividida pelo nº de sabores */
function mixPrice(chosen, get) {
  if (!chosen.length) return 0;
  const tradCi = catIndex("Pizzas Tradicionais");
  const trad = chosen.filter(x => x.ci === tradCi), spec = chosen.filter(x => x.ci !== tradCi);
  if (!trad.length) return Math.max(...spec.map(get));
  const t = get(trad[0]);
  return spec.length ? t + spec.reduce((s, x) => s + Math.max(0, get(x) - t), 0) / chosen.length : t;
}
function pizzaPrice() {
  const chosen = chosenFlavors();
  const pizza = mixPrice(chosen, x => x.price), normal = mixPrice(chosen, x => x.base);
  const bat = by($("#pzbat").value), drink = by($("#pzdrink").value);
  const pp = pzCombo ? comboPct("pizza") : 0;
  let price = Math.round((pizza + (bat ? bat.p : 0) + (drink ? drink.p : 0)) * 100) / 100, daySum = 0;
  if (pp && chosen.length) {   // desconto do dia do combo: sobre os preços normais (sem somar outras promoções)
    daySum = Math.round((normal + basePrice($("#pzbat").value) + basePrice($("#pzdrink").value)) * 100) / 100;
    price = discounted(daySum, pp);
  }
  $("#pztotal").textContent = R(price);
  const parts = [];
  if (chosen.length && (bat || drink)) {
    parts.push(`Pizza ${R(pizza)}`);
    if (bat) parts.push(`${bat.n} ${R(bat.p)}`);
    if (drink) parts.push(`${drink.n} ${R(drink.p)}`);
  }
  const saved = normal - pizza;
  if (daySum) { $("#pzbreak").textContent = `Desconto do dia (${pp}%): de ${R(daySum)} por ${R(price)}`; return { price, chosen, bat, drink }; }
  $("#pzbreak").textContent = parts.join(" + ") + (saved > 0.005 ? `${parts.length ? " · " : ""}Promoção aplicada: você economiza ${R(saved)}` : "");
  return { price, chosen, bat, drink };
}
function renderPizzaFlavors(keep = new Set()) {
  $("#pzflavors").innerHTML = ["Pizzas Tradicionais", "Pizzas Especiais"].map(cat => {
    const ci = catIndex(cat);
    return `<fieldset><legend>${cat}</legend>${MENU[ci].i.map((x, ii) => {
      const off = !isAvailable(`${ci}-${ii}-${pzSize}`), p = flavorPrice(ci, ii, pzSize), promo = p !== x[2][pzSize];
      const on = !off && keep.has(`${ci}-${ii}`);
      return `<label class="pzopt"><input type="checkbox" data-ci="${ci}" data-ii="${ii}" ${off ? "disabled" : ""} ${on ? "checked" : ""}><span><b>${esc(x[0])}</b> <small>${promo ? `<del>${R(x[2][pzSize])}</del> ` : ""}${R(p)}${off ? " · indisponível" : ""}</small><em>${esc(x[1])}</em></span></label>`;
    }).join("")}</fieldset>`;
  }).join("");
}
/* Mostra "2 de 3 sabores" e bloqueia o resto quando o limite do tamanho é atingido */
function syncFlavorLimit() {
  const n = chosenFlavors().length, max = PIZZA_LIMITS[pzSize];
  document.querySelectorAll("#pzflavors input").forEach(el => {
    const off = !isAvailable(`${el.dataset.ci}-${el.dataset.ii}-${pzSize}`);
    el.disabled = off || (!el.checked && n >= max);
  });
  $("#pzcount").textContent = `${n} de ${max} ${max === 1 ? "sabor escolhido" : "sabores escolhidos"}`;
}
function updatePizzaLimit() {
  const c = pzCombo && PIZZA_COMBOS.find(x => x.id === pzCombo);
  $("#pzlimit").textContent = c
    ? `${c.n} (${c.pp} ${c.pp === 1 ? "pessoa" : "pessoas"}): ${SIZE_NAMES[pzSize]}, até ${PIZZA_LIMITS[pzSize]} sabor(es). Batata e refrigerante incluídos.` + (comboPct("pizza") ? ` ${comboPct("pizza")}% OFF hoje.` : "")
    : `${SIZE_NAMES[pzSize]}: escolha até ${PIZZA_LIMITS[pzSize]} sabor(es).`;
}
function openPizza(size, comboId = null, pre = null) {
  pzSize = Number(size); pzCombo = comboId;
  $("#pzs").value = String(pzSize);
  $("#pzs").disabled = !!comboId;
  $("#pzt").textContent = comboId ? PIZZA_COMBOS.find(c => c.id === comboId).n : "Monte sua pizza";
  $("#pznotes").value = "";
  fillOptional($("#pzbat"), pick(["Acompanhamentos"]));
  fillOptional($("#pzdrink"), pick(["Bebidas"]));
  renderPizzaFlavors(pre ? new Set([pre]) : undefined);
  syncFlavorLimit();
  if (comboId) {
    const c = PIZZA_COMBOS.find(x => x.id === comboId);
    const drink = pick(["Bebidas"]).find(x => c.drink.test(x.n)), bat = pick(["Acompanhamentos"]).find(x => x.n === c.batName);
    if (drink) $("#pzdrink").value = drink.k;
    if (bat) $("#pzbat").value = bat.k;
  }
  updatePizzaLimit();
  openModal("#pizzam");
  pizzaPrice();
}

/* ===== Carrinho / pedido ===== */
function cartLines() {
  return Object.keys(cart).map(k => {
    const x = by(k);
    return `<div class="ln"><div class="lnhead"><div><b>${esc(fname(x))}</b>${combos[k] ? `<small>${esc(x.d)}</small>` : ""}<span>${R(lineTotal(k))}</span>${(() => { const d = qtyDeal(k); return d ? `<small class="dealtag">🎉 -${d.pct}% (leve ${d.min}+ ${d.label})</small>` : ""; })()}</div>
      <button class="rmitem" data-a="rm" data-k="${k}" aria-label="Remover ${esc(fname(x))} do carrinho" title="Remover item">✕</button></div>
      ${qtyControl(k)}
      <input data-note="${k}" value="${esc(notes[k] || "")}" placeholder="Observação (ex.: sem tomate)" maxlength="80" aria-label="Observação de ${esc(fname(x))}"></div>`;
  }).join("");
}
function buildWhatsAppLink() {
  const delivery = isDelivery(), pay = $("#pay").value, ref = $("#rf2").value.trim(), obs = $("#orderobs").value.trim();
  const lines = Object.keys(cart).map(k => {
    const x = by(k);
    const dl = qtyDeal(k);
    return `${cart[k]}x ${fname(x)} - ${R(lineTotal(k))}` + (dl ? ` (-${dl.pct}% leve ${dl.min}+)` : "") + (combos[k] ? ` (${combos[k].d})` : "") + (notes[k] ? `\n   _Obs: ${notes[k]}_` : "");
  });
  let m = `*Novo pedido – ${CFG.name}*\n\n${lines.join("\n")}\n\nSubtotal: ${R(subtotal())}\n${delivery ? "Entrega: " + R(CFG.fee) : "Retirada no local"}\n*Total: ${R(grandTotal())}*\n\n*Cliente:* ${$("#nm").value.trim()}\n*Telefone:* ${$("#ph").value.trim()}\n`;
  if (delivery) m += `*Entrega em:* ${$("#ad").value.trim()}${ref ? " (ref.: " + ref + ")" : ""}\n`;
  m += `*Pagamento:* ${pay}` + (pay === "Pix" ? " (envio o comprovante em seguida)" : "") + (pay === "Dinheiro" && $("#tr").value.trim() ? `, troco para ${$("#tr").value.trim()}` : "");
  if (obs) m += `\n*Observações do pedido:* ${obs}`;
  $("#send").href = `https://wa.me/${CFG.wa}?text=${encodeURIComponent(m)}`;
}
const DRINK_RE = /refrigerante|suco|água|agua|coca|guaraná|fanta|pepsi|baré|tuchaua/i, SIDE_RE = /batata|nugget|barca/i;
function cartHas(catName, re) {
  return Object.keys(cart).some(k => combos[k]
    ? re.test((combos[k].n || "") + " " + (combos[k].d || ""))
    : MENU[(flat.find(x => x.k === k) || {}).ci]?.n === catName);
}
function upsellHtml() {
  if (!itemCount()) return "";
  const sets = [];
  if (!cartHas("Bebidas", DRINK_RE)) sets.push(["Que tal uma bebida?", UPSELL_DRINKS]);
  if (!cartHas("Acompanhamentos", SIDE_RE)) sets.push(["Que tal uma batata ou petisco?", UPSELL_SIDES]);
  return nudgeHtml() + sets.map(([title, list]) => {
    const items = list.map(findItem).filter(x => x && isAvailable(x.k));
    if (!items.length) return "";
    return `<div class="upsell"><b>${title}</b><div class="up-row">${items.map(x => `<button type="button" class="up-btn" data-a="p" data-k="${x.k}"><span>${esc(x.n)}</span><b>+ ${R(by(x.k).p)}</b></button>`).join("")}</div></div>`;
  }).join("");
}
function renderCart() {
  const keys = Object.keys(cart);
  $("#bar").hidden = !keys.length;
  $("#bc").textContent = itemCount() + (itemCount() === 1 ? " item" : " itens");
  $("#bt").textContent = R(subtotal());
  $("#lines").innerHTML = keys.length ? cartLines() : "<p>Seu carrinho está vazio. Adicione itens do cardápio.</p>";
  $("#upsell").innerHTML = upsellHtml();
  $("#adr").hidden = !isDelivery();
  $("#rs").textContent = R(subtotal());
  $("#rf").textContent = isDelivery() ? R(CFG.fee) : "Retirada";
  $("#rt").textContent = R(grandTotal());
  const p = $("#pay").value;
  $("#troco").hidden = p !== "Dinheiro";
  $("#pixbox").hidden = !(p === "Pix" && itemCount() > 0);
  $("#closedNote").hidden = isOpenNow();
  buildWhatsAppLink();
}

const FIELDS = ["nm", "ph", "ad", "rf2"];
const persistFields = () => lsSet("ml_f", Object.fromEntries(FIELDS.map(i => [i, $("#" + i).value])));
(() => { const s = lsGet("ml_f", {}); FIELDS.forEach(i => { if (s[i]) $("#" + i).value = s[i]; }); })();
const savePrefs = () => lsSet("ml_pref", { t: $("input[name=t]:checked").value, pay: $("#pay").value });
(() => {
  const p = lsGet("ml_pref", {});
  const r = p.t && document.querySelector(`input[name=t][value="${p.t}"]`);
  if (r) r.checked = true;
  if (p.pay && [...$("#pay").options].some(o => o.value === p.pay)) $("#pay").value = p.pay;
})();
function forgetData() {
  lsSet("ml_f", {}); lsSet("ml_pref", {});
  FIELDS.forEach(i => { $("#" + i).value = ""; });
  buildWhatsAppLink();
  showToast("Seus dados foram apagados deste aparelho.");
}

/* ===== Janelas e avisos ===== */
let toastTimer;
function showToast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2400);
}
const MODALS = ["#dr", "#cbm", "#pizzam", "#okm"];
function openModal(sel) { $(sel).hidden = false; document.body.style.overflow = "hidden"; }
function closeModal(sel) {
  $(sel).hidden = true;
  if (MODALS.every(m => $(m).hidden)) document.body.style.overflow = "";
}

/* ===== Eventos ===== */
function changeCart(a, k) {
  if (a === "p") cart[k] = (cart[k] || 0) + 1;
  else if (a === "m" && cart[k]) { cart[k]--; if (cart[k] <= 0) { delete cart[k]; delete notes[k]; delete combos[k]; } }
  else if (a === "rm") { delete cart[k]; delete notes[k]; delete combos[k]; }
  else return false;
  saveCart(); renderMenu(); renderCart();
  if (a === "p") {
    const st = document.querySelector(`#list .st2 [data-k="${k}"]`)?.closest(".st2");
    if (st) { st.classList.add("pop"); setTimeout(() => st.classList.remove("pop"), 300); }
    const bar = $("#bar"); bar.classList.remove("bump"); void bar.offsetWidth; bar.classList.add("bump");
  }
  if (a === "p" && $("#dr").hidden) showToast("Adicionado ao carrinho · pode continuar escolhendo!");
  return true;
}
document.addEventListener("click", e => {
  const promo = e.target.closest("[data-promo-add]");
  if (promo) {
    const offer = promotions.find(o => o.id === promo.dataset.promoAdd);
    if (!offer || offer.promo_type !== "combo") return;
    const id = "promoCombo" + Date.now();
    combos[id] = { n: offer.title || "Combo promocional", d: comboNames(offer).join(" + "), p: Number(offer.promo_price) };
    cart[id] = 1; saveCart(); renderMenu(); renderCart();
    showToast("Combo promocional adicionado ao carrinho!");
    return;
  }
  if (MODALS.includes("#" + e.target.id)) { closeModal("#" + e.target.id); return; }
  const b = e.target.closest("[data-a]");
  if (!b) return;
  const a = b.dataset.a, k = b.dataset.k;
  switch (a) {
    case "go": setView(k === "home" ? null : k); return;
    case "sub": subIdx = Number(k); renderMenu(); return;
    case "psz": pzView = Number(k); renderMenu(); return;
    case "tog": b.closest(".row").classList.toggle("open"); return;
    case "open": openModal("#dr"); renderCart(); return;
    case "close": closeModal("#dr"); return;
    case "ck2": copyPix(b); return;
    case "cbo": openCombo(k); return;
    case "cbx": closeModal("#cbm"); return;
    case "pzb": openPizza(b.dataset.size, null, k); return;
    case "pzcombo": { const c = PIZZA_COMBOS.find(x => x.id === k); if (c) openPizza(c.size, c.id); return; }
    case "pzc": closeModal("#pizzam"); return;
    case "okx": closeModal("#okm"); return;
    case "forget": forgetData(); return;
    default: changeCart(a, k);
  }
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape") MODALS.forEach(m => { if (!$(m).hidden) closeModal(m); });
});
$("#dr").addEventListener("input", e => {
  if (e.target.dataset.note) { notes[e.target.dataset.note] = e.target.value; saveCart(); }
  e.target.classList.remove("invalid");
  persistFields(); buildWhatsAppLink();
});
$("#dr").addEventListener("change", () => { savePrefs(); renderCart(); });
$("#q").addEventListener("input", renderMenu);

async function copyPix(btn) {
  try { await navigator.clipboard.writeText(CFG.pix.key); }
  catch (e) {
    const a = document.createElement("textarea");
    a.value = CFG.pix.key; document.body.appendChild(a); a.select();
    try { document.execCommand("copy"); } catch (_) { /* ignorar */ }
    a.remove();
  }
  const old = btn.textContent;
  btn.textContent = "Chave copiada ✓";
  setTimeout(() => { btn.textContent = old; }, 1800);
}

/* Combos de lanches */
$("#cbm").addEventListener("change", comboTotal);
$("#cbadd").addEventListener("click", () => {
  const c = COMBOS[currentCombo], id = "cb" + Date.now();
  combos[id] = { n: c.n, d: comboSelection().map(label).join(" + "), p: comboTotal() };
  cart[id] = 1; saveCart(); closeModal("#cbm"); renderMenu(); renderCart();
  showToast("Combo adicionado ao carrinho. Continue escolhendo!");
});

/* Pizzas */
$("#pzs").addEventListener("change", () => {
  const keep = chosenFlavors().map(x => `${x.ci}-${x.ii}`);   // mantém os sabores já escolhidos ao trocar o tamanho
  pzSize = Number($("#pzs").value);
  updatePizzaLimit();
  renderPizzaFlavors(new Set(keep.slice(0, PIZZA_LIMITS[pzSize])));
  syncFlavorLimit(); pizzaPrice();
});
$("#pzbat").addEventListener("change", pizzaPrice);
$("#pzdrink").addEventListener("change", pizzaPrice);
$("#pzflavors").addEventListener("change", e => {
  if (chosenFlavors().length > PIZZA_LIMITS[pzSize]) {
    e.target.checked = false;
    showToast(`Este tamanho permite até ${PIZZA_LIMITS[pzSize]} sabor(es).`);
  }
  syncFlavorLimit(); pizzaPrice();
});
$("#pzadd").addEventListener("click", () => {
  const d = pizzaPrice();
  if (!d.chosen.length) { showToast("Escolha pelo menos um sabor de pizza."); return; }
  if (pzCombo) {
    const c = PIZZA_COMBOS.find(x => x.id === pzCombo);
    if (!d.drink) { showToast("Escolha o refrigerante do combo."); return; }
    if (!d.bat) { showToast(`Escolha a batata do combo (${c.batName}).`); return; }
  }
  const obs = $("#pznotes").value.trim();
  const detail = `${pzCombo ? SIZE_NAMES[pzSize] + " · " : ""}${d.chosen.length > 1 ? "Sabores" : "Sabor"}: ${d.chosen.map(x => x.name).join(" / ")}${d.bat ? " · " + d.bat.n : ""}${d.drink ? " · " + d.drink.n : ""}${obs ? " · Obs.: " + obs : ""}`;
  const id = "pz" + Date.now();
  combos[id] = { n: pzCombo ? PIZZA_COMBOS.find(x => x.id === pzCombo).n : `Pizza ${SIZE_NAMES[pzSize]}`, d: detail, p: d.price };
  cart[id] = 1; pzCombo = null;
  saveCart(); closeModal("#pizzam"); renderMenu(); renderCart();
  showToast("Pizza adicionada ao carrinho. Continue escolhendo!");
});

/* ===== Envio do pedido ===== */
let sending = false;
function validateOrder() {
  const errors = [], bad = [];
  if (!itemCount()) errors.push("Adicione itens ao carrinho.");
  if (!$("#nm").value.trim()) { errors.push("Informe seu nome."); bad.push("#nm"); }
  if ($("#ph").value.replace(/\D/g, "").length < 10) { errors.push("Informe um telefone válido com DDD."); bad.push("#ph"); }
  if (isDelivery() && !$("#ad").value.trim()) { errors.push("Informe o endereço de entrega."); bad.push("#ad"); }
  document.querySelectorAll("#dr input.invalid").forEach(i => i.classList.remove("invalid"));
  bad.forEach(s => $(s).classList.add("invalid"));
  if (bad.length) $(bad[0]).focus();
  return errors;
}
function afterOrderSent(info) {
  cart = {}; notes = {}; combos = {};
  $("#orderobs").value = ""; $("#tr").value = "";
  saveCart(); renderMenu(); renderCart(); closeModal("#dr");
  if (info) showConfirm(info);
}
function showConfirm(i) {
  const first = String(i.name || "").trim().split(/\s+/)[0];
  $("#okmsg").textContent = `${first ? first + ", seu" : "Seu"} pedido de ${R(i.total)} (${i.delivery ? "entrega" : "retirada no local"}) foi registrado. Falta só um passo: envie a mensagem pelo WhatsApp, que já vai pronta.`;
  $("#okwa").href = i.waUrl;
  const notesTxt = [];
  if (i.pay === "Pix") notesTxt.push("Pagamento no Pix: faça o pagamento e envie o comprovante na conversa.");
  if (!isOpenNow() && CFG.hours) notesTxt.push(`Estamos fechados agora: seu pedido será atendido a partir das ${fmtHour(CFG.hours[0])}.`);
  $("#oknote").textContent = notesTxt.join(" ");
  $("#oknote").hidden = !notesTxt.length;
  openModal("#okm");
}
$("#send").addEventListener("click", async e => {
  if (sending) { e.preventDefault(); return; }
  const errors = validateOrder(), box = $("#err");
  if (errors.length) { e.preventDefault(); box.textContent = errors.join(" "); box.hidden = false; return; }
  box.hidden = true;
  const info = { name: $("#nm").value.trim(), total: grandTotal(), delivery: isDelivery(), pay: $("#pay").value, waUrl: $("#send").href };
  if (!db) { showToast("Pedido seguirá pelo WhatsApp."); setTimeout(() => afterOrderSent(info), 1500); return; }

  e.preventDefault();
  sending = true;
  const waUrl = $("#send").href;
  const win = window.open("about:blank", "_blank");
  if (win) win.document.write("<title>Registrando pedido…</title><p style='font:16px sans-serif;padding:24px'>Registrando seu pedido…</p>");
  const items = Object.keys(cart).map(k => {
    const p = by(k);
    const dl = qtyDeal(k);
    return { product_key: k, name: fname(p), quantity: cart[k], unit_price: dl ? dl.unit : p.p, line_total: lineTotal(k), details: combos[k]?.d || (dl ? `Desconto ${dl.pct}% (leve ${dl.min}+ ${dl.label})` : null), notes: notes[k] || null };
  });
  try {
    const delivery = isDelivery();
    const { error } = await db.from("orders").insert({
      customer_name: $("#nm").value.trim(),
      customer_phone: $("#ph").value.trim(),
      fulfillment: delivery ? "delivery" : "pickup",
      address: delivery ? $("#ad").value.trim() : null,
      reference: delivery ? $("#rf2").value.trim() : null,
      payment_method: $("#pay").value,
      payment_change: $("#pay").value === "Dinheiro" ? $("#tr").value.trim() : null,
      customer_notes: $("#orderobs").value.trim() || null,
      items,
      subtotal: Number(subtotal().toFixed(2)),
      delivery_fee: delivery ? CFG.fee : 0,
      total: Number(grandTotal().toFixed(2)),
      status: "received"
    });
    if (error) throw error;
    if (win) win.location = waUrl; else location.href = waUrl;
    afterOrderSent(info);
  } catch (err) {
    if (win) win.close();
    box.textContent = "Não foi possível registrar o pedido agora. Verifique sua conexão e tente novamente, ou chame a gente direto no WhatsApp.";
    box.hidden = false;
    console.error(err);
  } finally {
    sending = false;
  }
});

/* ===== Inicialização ===== */
$("#pk").textContent = CFG.pix.key;
function renderTabs() {
  const bar = $("#tabs");
  bar.hidden = !view;
  bar.innerHTML = view ? [`<button data-a="go" data-k="home">← Início</button>`, ...viewList().map(v => `<button class="${v.id === view ? "on" : ""}" data-a="go" data-k="${v.id}">${v.nav}</button>`)].join("") : "";
  const on = bar.querySelector(".on");
  if (on) bar.scrollTo({ left: on.offsetLeft - 60, behavior: "auto" });
}
renderTabs();
$("#waTop").href = `https://wa.me/${CFG.wa}?text=` + encodeURIComponent("Olá! Vim pelo site e gostaria de fazer um pedido.");
function fmtHour(h) {
  const hh = String(Math.floor(h) % 24).padStart(2, "0"), mm = Math.round((h % 1) * 60);
  return mm ? `${hh}h${String(mm).padStart(2, "0")}` : `${hh}h`;
}
function updateStatus() {
  const s = $("#st"), on = isOpenNow(), h = CFG.hours;
  s.hidden = false;
  s.textContent = !h ? (on ? "Aberto agora" : "Fechado") : on ? `Aberto · até ${fmtHour(h[1])}` : `Fechado · abre ${fmtHour(h[0])}`;
  s.classList.toggle("off", !on);
  const n = $("#openNote");
  n.hidden = on;
  if (!on && h) n.textContent = `Estamos fechados agora. Você já pode montar o pedido e enviar: ele será atendido a partir das ${fmtHour(h[0])}.`;
}
updateStatus();
setInterval(updateStatus, 60000);
if (db) {   // esqueleto enquanto as ofertas carregam
  $("#promoBanner").hidden = false; $("#promoBanner").classList.add("loading");
  $("#promoList").innerHTML = '<div class="promo-item skel"></div><div class="promo-item skel"></div>';
}
renderMenu();
renderCart();
syncAvailability();
setInterval(syncAvailability, 120000); // atualiza disponibilidade e promoções a cada 2 min
