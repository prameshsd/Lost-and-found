"use strict";
/* Lost & Found Hub — plain JavaScript + Supabase. No build step needed. */

const CFG = window.APP_CONFIG || {};
const CATEGORIES = ["Electronics", "Documents", "Keys", "Accessories", "Bags", "Books", "Other"];
const ZONES = ["Library", "Main Block", "Cafeteria", "Parking Zone", "Hostel", "Sports Ground", "Auditorium", "Other"];
const STATUS = { open: "Open", claim_pending: "Claim pending", returned: "Returned" };

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const opts = (list, first) => (first ? `<option value="">${first}</option>` : "") + list.map(v => `<option>${v}</option>`).join("");
const fmtDate = d => new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const meta = it => `<div class="meta"><span>${esc(it.zone)}</span><span>${esc(it.category)}</span><span>${fmtDate(it.event_date)}</span></div>`;

let sb;
const S = { user: null, profile: null, view: "feed", tab: "lost" };
const main = $("#main");

/* ---------- small UI helpers ---------- */
function toast(msg, bad) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "show" + (bad ? " bad" : "");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = ""), 3500);
}
function openModal(html) { $("#modal-body").innerHTML = html; $("#modal").hidden = false; }
function closeModal() { $("#modal").hidden = true; $("#modal-body").innerHTML = ""; }

/* ---------- matching engine (category + keywords + zone + date) ---------- */
const tokens = s => new Set(String(s || "").toLowerCase().match(/[a-z0-9]{3,}/g) || []);
function score(a, b) {
  if (a.category !== b.category) return 0;
  let s = 40;
  const ta = tokens(a.title + " " + a.description), tb = tokens(b.title + " " + b.description);
  const common = [...ta].filter(w => tb.has(w)).length;
  s += Math.round((common / Math.max(1, Math.min(ta.size, tb.size))) * 30);
  if (a.zone === b.zone) s += 15;
  const days = Math.abs(new Date(a.event_date) - new Date(b.event_date)) / 864e5;
  s += days <= 3 ? 15 : days <= 14 ? 8 : 0;
  return s;
}

/* ---------- navigation ---------- */
function renderNav() {
  const link = (v, l) => `<button class="nl ${S.view === v ? "on" : ""}" data-view="${v}">${l}</button>`;
  $("#nav").innerHTML =
    link("feed", "Browse") + link("report", "Report an item") +
    (S.user ? link("mine", "My items") : "") +
    (S.profile?.role === "admin" ? link("admin", "Dashboard") : "") +
    (S.user ? `<button class="nl" data-act="logout">Log out</button>` : `<button class="btn sm" data-act="auth">Log in</button>`);
}
function go(v) {
  if (["report", "mine", "admin"].includes(v) && !S.user) { toast("Please log in first"); return openAuth(); }
  S.view = v;
  closeModal();
  renderNav();
  ({ feed: renderFeed, report: renderReport, mine: renderMine, admin: renderAdmin })[v]();
  window.scrollTo(0, 0);
}
const refresh = () => go(S.view);

/* ---------- auth ---------- */
function openAuth(mode = "login") {
  const su = mode === "signup";
  openModal(`<h2>${su ? "Create your account" : "Log in"}</h2>
    <form id="authf" class="form">
      ${su ? `<label>Full name<input name="name" required></label>` : ""}
      <label>Email<input name="email" type="email" required autocomplete="email"></label>
      <label>Password<input name="password" type="password" minlength="6" required autocomplete="${su ? "new-password" : "current-password"}"></label>
      <button class="btn">${su ? "Create account" : "Log in"}</button>
      <p class="muted">${su ? "Already registered?" : "New here?"} <a href="#" data-act="auth" data-mode="${su ? "login" : "signup"}">${su ? "Log in" : "Create an account"}</a></p>
    </form>`);
  $("#authf").onsubmit = async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const btn = e.target.querySelector("button");
    btn.disabled = true;
    const res = su
      ? await sb.auth.signUp({ email: f.email, password: f.password, options: { data: { full_name: f.name } } })
      : await sb.auth.signInWithPassword({ email: f.email, password: f.password });
    btn.disabled = false;
    if (res.error) return toast(res.error.message, true);
    closeModal();
    if (su && !res.data.session) return toast("Account created. Check your email to confirm, then log in.");
    toast("Welcome!");
  };
}
async function setUser(u) {
  S.user = u;
  S.profile = null;
  if (u) {
    const { data } = await sb.from("profiles").select("*").eq("id", u.id).maybeSingle();
    S.profile = data;
  }
  renderNav();
  refresh();
}

/* ---------- browse feed ---------- */
function card(it) {
  const blur = it.blur_image && S.user?.id !== it.user_id;
  return `<article class="card" data-open="${it.id}" tabindex="0">
    <div class="ph">${it.image_url ? `<img src="${esc(it.image_url)}" alt="" loading="lazy" class="${blur ? "blur" : ""}">` : `<span>${it.type === "lost" ? "🔎" : "📦"}</span>`}
      <b class="tag ${it.type}">${it.type}</b></div>
    <div class="cb"><h3>${esc(it.title)}</h3>${meta(it)}${it.status !== "open" ? `<span class="chip">${STATUS[it.status]}</span>` : ""}</div></article>`;
}
function renderFeed() {
  main.innerHTML = `
    <section class="hero"><h1>Tag it. Find it. Hand it back.</h1>
      <p>One searchable board for everything lost and found on campus. Report in under a minute and verify ownership without sharing your phone number.</p>
      <button class="btn" data-view="report">Report an item</button></section>
    <div class="tabs">
      <button class="tab ${S.tab === "lost" ? "on" : ""}" data-tab="lost">Lost items</button>
      <button class="tab ${S.tab === "found" ? "on" : ""}" data-tab="found">Found items</button></div>
    <div class="filters"><input id="q" placeholder="Search, for example black wallet" aria-label="Search">
      <select id="fcat" aria-label="Category">${opts(CATEGORIES, "All categories")}</select>
      <select id="fzone" aria-label="Zone">${opts(ZONES, "All zones")}</select></div>
    <div id="grid" class="grid"><p class="muted">Loading…</p></div>`;
  ["#q", "#fcat", "#fzone"].forEach(s => $(s).addEventListener("input", loadFeed));
  loadFeed();
}
async function loadFeed() {
  let q = sb.from("items").select("*").eq("type", S.tab).neq("status", "returned").order("created_at", { ascending: false }).limit(200);
  if ($("#fcat").value) q = q.eq("category", $("#fcat").value);
  if ($("#fzone").value) q = q.eq("zone", $("#fzone").value);
  const { data, error } = await q;
  if (error) return ($("#grid").innerHTML = `<p class="empty">Could not load items: ${esc(error.message)}</p>`);
  const term = $("#q").value.trim().toLowerCase();
  const list = term ? data.filter(i => (i.title + " " + (i.description || "")).toLowerCase().includes(term)) : data;
  $("#grid").innerHTML = list.map(card).join("") ||
    `<p class="empty">Nothing here yet. Be the first to report an item.</p>`;
}

/* ---------- item details + claim flow ---------- */
function claimStatusHtml(c, it) {
  if (c.status === "pending") return `<p class="note">Your answer was sent. The poster is reviewing it.</p>`;
  if (c.status === "rejected") return `<p class="note">Your answer did not match, so this claim was declined.</p>`;
  return `<button class="btn" data-act="chat" data-claim="${c.id}" data-item="${it.id}">Open private chat</button>`;
}
async function openItem(id) {
  const { data: it } = await sb.from("items").select("*").eq("id", id).maybeSingle();
  if (!it) return toast("Item not found", true);
  const own = S.user?.id === it.user_id;
  let action;
  if (own) action = `<p class="muted">This is your report. Manage it in <a href="#" data-view="mine">My items</a>.</p>`;
  else if (it.status === "returned") action = `<p class="muted">This item has already been returned.</p>`;
  else if (!S.user) action = `<button class="btn" data-act="auth">Log in to ${it.type === "found" ? "claim this item" : "say you found it"}</button>`;
  else {
    const { data: c } = await sb.from("claims").select("*").eq("item_id", id).eq("claimant_id", S.user.id).maybeSingle();
    action = c ? claimStatusHtml(c, it) : `<button class="btn" data-act="startClaim" data-id="${id}">${it.type === "found" ? "This is mine" : "I found this"}</button>`;
  }
  openModal(`${it.image_url ? `<img class="big ${it.blur_image && !own ? "blur" : ""}" src="${esc(it.image_url)}" alt="">` : ""}
    <div class="pills"><span class="tag ${it.type} inl">${it.type}</span><span class="chip">${STATUS[it.status]}</span></div>
    <h2>${esc(it.title)}</h2>${meta(it)}
    <p>${esc(it.description) || "<i class='muted'>No description provided.</i>"}</p>
    ${it.blur_image && !own && it.image_url ? `<p class="note">The photo is blurred to protect private details.</p>` : ""}
    <div id="act">${action}</div>`);
}
async function startClaim(d) {
  const { data: q, error } = await sb.rpc("get_question", { p_item: d.id });
  if (error || !q) throw new Error("Could not load the verification question.");
  $("#act").innerHTML = `<form id="claimf" class="form">
    <p><b>Verification question</b><br>${esc(q)}</p>
    <label>Your answer<textarea name="answer" required maxlength="300"></textarea></label>
    <button class="btn">Send answer</button></form>`;
  $("#claimf").onsubmit = async e => {
    e.preventDefault();
    const answer = new FormData(e.target).get("answer").trim();
    const { error } = await sb.from("claims").insert({ item_id: d.id, answer });
    if (error) return toast(error.code === "23505" ? "You already sent an answer for this item." : error.message, true);
    toast("Answer sent. The poster will review it.");
    refresh();
  };
}

/* ---------- private chat (opens only after approval) ---------- */
async function openChat(claimId, itemId) {
  const [{ data: msgs }, { data: contact }] = await Promise.all([
    sb.from("messages").select("*").eq("claim_id", claimId).order("created_at"),
    sb.rpc("get_contact", { p_item: itemId })
  ]);
  openModal(`<h2>Private chat</h2>
    ${contact ? `<p class="note">Contact shared for handover: <b>${esc(contact)}</b></p>` : ""}
    <div class="chat" id="chatlog">${(msgs || []).map(m => `<div class="msg ${m.sender_id === S.user.id ? "me" : ""}">${esc(m.body)}<small>${new Date(m.created_at).toLocaleString()}</small></div>`).join("") ||
      `<p class="muted">No messages yet. Say hello and agree on a safe public place to meet.</p>`}</div>
    <form id="chatf" class="row"><input name="body" placeholder="Type a message" required maxlength="1000" autocomplete="off"><button class="btn sm">Send</button></form>
    <button class="link" data-act="chat" data-claim="${claimId}" data-item="${itemId}">Refresh messages</button>`);
  const log = $("#chatlog");
  log.scrollTop = log.scrollHeight;
  $("#chatf").onsubmit = async e => {
    e.preventDefault();
    const body = new FormData(e.target).get("body").trim();
    if (!body) return;
    const { error } = await sb.from("messages").insert({ claim_id: claimId, body });
    if (error) return toast(error.message, true);
    openChat(claimId, itemId);
  };
}

/* ---------- report form ---------- */
function renderReport() {
  const today = new Date().toISOString().slice(0, 10);
  main.innerHTML = `<div class="panel"><h1 style="font-size:2.2rem">Report an item</h1>
    <form id="rf" class="form">
      <div class="seg"><label><input type="radio" name="type" value="lost" checked><span>I lost something</span></label>
        <label><input type="radio" name="type" value="found"><span>I found something</span></label></div>
      <label>Item title<input name="title" required maxlength="80" placeholder="Black Casio calculator"></label>
      <div class="two"><label>Category<select name="category" required>${opts(CATEGORIES)}</select></label>
        <label>Zone<select name="zone" required>${opts(ZONES)}</select></label></div>
      <label>Date it was lost or found<input type="date" name="event_date" required value="${today}" max="${today}"></label>
      <label>Public description<textarea name="description" maxlength="400" placeholder="Colour, brand, stickers, anything that helps. Keep secret details for the private section below."></textarea></label>
      <label>Photo (optional)<input type="file" name="photo" accept="image/*"></label>
      <label class="check"><input type="checkbox" name="blur"> Blur my photo until ownership is verified</label>
      <fieldset><legend>Private verification</legend>
        <p class="muted">Never shown publicly. Ask something only the real owner would know, such as the phone wallpaper or a serial number ending.</p>
        <label>Verification question<input name="vq" required maxlength="150"></label>
        <label>Correct answer<input name="va" required maxlength="150"></label>
        <label>Contact details (optional, shared only after you approve a claim)<input name="contact" maxlength="100"></label></fieldset>
      <button class="btn">Submit report</button></form></div>`;
  $("#rf").onsubmit = submitReport;
}
async function compress(file) {
  const bmp = await createImageBitmap(file);
  const r = Math.min(1, 800 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * r);
  c.height = Math.round(bmp.height * r);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(res, "image/jpeg", 0.8));
}
async function submitReport(e) {
  e.preventDefault();
  const btn = e.target.querySelector("button.btn");
  const f = new FormData(e.target);
  btn.disabled = true;
  try {
    let image_url = null;
    const file = f.get("photo");
    if (file && file.size) {
      const blob = await compress(file);
      const path = `${S.user.id}/${Date.now()}.jpg`;
      const up = await sb.storage.from("item-images").upload(path, blob, { contentType: "image/jpeg" });
      if (up.error) throw up.error;
      image_url = sb.storage.from("item-images").getPublicUrl(path).data.publicUrl;
    }
    const { data: item, error } = await sb.from("items").insert({
      type: f.get("type"), title: f.get("title").trim(), category: f.get("category"), zone: f.get("zone"),
      event_date: f.get("event_date"), description: f.get("description").trim(), image_url, blur_image: f.get("blur") === "on"
    }).select().single();
    if (error) throw error;
    const sec = await sb.from("item_secrets").insert({
      item_id: item.id, verification_question: f.get("vq").trim(), verification_answer: f.get("va").trim(), contact: f.get("contact").trim() || null
    });
    if (sec.error) { await sb.from("items").delete().eq("id", item.id); throw sec.error; }
    toast("Report published");
    go("mine");
  } catch (err) {
    toast(err.message || "Could not save the report", true);
    btn.disabled = false;
  }
}

/* ---------- my items ---------- */
async function renderMine() {
  main.innerHTML = `<div class="panel wide"><h1 style="font-size:2.2rem">My items</h1><div id="mine"><p class="muted">Loading…</p></div></div>`;
  const uid = S.user.id;
  const [a, b, c, d] = await Promise.all([
    sb.from("items").select("*").eq("user_id", uid).order("created_at", { ascending: false }),
    sb.from("item_secrets").select("*").eq("user_id", uid),
    sb.from("claims").select("*, items(title, type, user_id)").order("created_at", { ascending: false }),
    sb.from("items").select("*").neq("status", "returned").neq("user_id", uid).limit(500)
  ]);
  const items = a.data || [], pool = d.data || [], claims = c.data || [];
  const sec = Object.fromEntries((b.data || []).map(s => [s.item_id, s]));
  const incoming = claims.filter(x => x.items?.user_id === uid);
  const mine = claims.filter(x => x.claimant_id === uid);
  let matchTotal = 0;

  const itemHtml = it => {
    const cl = incoming.filter(x => x.item_id === it.id);
    const ms = it.status === "returned" ? [] :
      pool.filter(p => p.type !== it.type).map(p => ({ p, s: score(it, p) })).filter(x => x.s >= 55).sort((x, y) => y.s - x.s).slice(0, 3);
    matchTotal += ms.length;
    return `<article class="row-card"><div class="rc-head"><div><span class="tag ${it.type} inl">${it.type}</span> <b>${esc(it.title)}</b>${meta(it)}</div><span class="chip" style="align-self:start">${STATUS[it.status]}</span></div>
      ${cl.map(x => `<div class="claim"><p><b>Claim received</b> (${x.status})</p>
        <p class="muted">Your question: ${esc(sec[it.id]?.verification_question)}</p>
        <p>Their answer: <b>${esc(x.answer)}</b></p><p class="muted">Your correct answer: ${esc(sec[it.id]?.verification_answer)}</p>
        ${x.status === "pending" ? `<div class="acts"><button class="btn sm" data-act="decide" data-id="${x.id}" data-v="approved">Approve</button><button class="btn sm ghost" data-act="decide" data-id="${x.id}" data-v="rejected">Reject</button></div>` : ""}
        ${x.status === "approved" ? `<div class="acts"><button class="btn sm" data-act="chat" data-claim="${x.id}" data-item="${it.id}">Open chat</button></div>` : ""}</div>`).join("")}
      ${ms.length ? `<div class="matches"><b>Possible matches</b>${ms.map(m => `<span><a href="#" data-open="${m.p.id}">${esc(m.p.title)}</a><i>${Math.min(100, m.s)}% match</i></span>`).join("")}</div>` : ""}
      <div class="acts">${it.status !== "returned" ? `<button class="btn sm ghost" data-act="returned" data-id="${it.id}">Mark as returned</button>` : ""}
        <button class="btn sm ghost danger" data-act="del" data-id="${it.id}">Delete</button></div></article>`;
  };
  const itemsHtml = items.map(itemHtml).join("") || `<p class="empty">You have not reported anything yet.</p>`;
  const claimsHtml = mine.map(x => `<article class="row-card rc-head"><div><b>${esc(x.items?.title)}</b><p class="muted">Claim ${x.status}</p></div>
    ${x.status === "approved" ? `<button class="btn sm" data-act="chat" data-claim="${x.id}" data-item="${x.item_id}">Open chat</button>` : ""}</article>`).join("");
  $("#mine").innerHTML = (matchTotal ? `<p class="banner">${matchTotal} possible match${matchTotal > 1 ? "es" : ""} found for your reports</p>` : "") +
    `<h2>My reports</h2>${itemsHtml}` + (claimsHtml ? `<h2 style="margin-top:1.5rem">Claims I made</h2>${claimsHtml}` : "");
}

/* ---------- admin dashboard ---------- */
async function renderAdmin() {
  if (S.profile?.role !== "admin") {
    main.innerHTML = `<div class="panel"><h1 style="font-size:2rem">Admins only</h1><p class="muted">Your account does not have the admin role.</p></div>`;
    return;
  }
  const { data = [] } = await sb.from("items").select("*").order("created_at", { ascending: false });
  const n = s => data.filter(i => i.status === s).length;
  const rate = data.length ? Math.round((n("returned") / data.length) * 100) : 0;
  const cats = CATEGORIES.map(c => [c, data.filter(i => i.category === c).length]);
  const max = Math.max(1, ...cats.map(x => x[1]));
  main.innerHTML = `<div class="panel wide"><h1 style="font-size:2.2rem">Recovery dashboard</h1>
    <div class="stats"><div class="stat"><b>${data.length}</b>Total reports</div><div class="stat"><b>${n("open")}</b>Open</div>
      <div class="stat"><b>${n("claim_pending")}</b>Claim pending</div><div class="stat"><b>${n("returned")}</b>Returned</div><div class="stat"><b>${rate}%</b>Recovery rate</div></div>
    <h2>Reports by category</h2>${cats.map(([c, v]) => `<div class="bar"><span>${c}</span><div style="width:${(v / max) * 100}%"></div><span>${v}</span></div>`).join("")}
    <h2 style="margin-top:1.5rem">All reports</h2><div class="scroll"><table><tr><th>Type</th><th>Title</th><th>Zone</th><th>Status</th><th></th></tr>
    ${data.map(i => `<tr><td>${i.type}</td><td>${esc(i.title)}</td><td>${esc(i.zone)}</td><td>${STATUS[i.status]}</td>
      <td>${i.status !== "returned" ? `<button class="btn sm ghost" data-act="returned" data-id="${i.id}">Returned</button> ` : ""}<button class="btn sm ghost danger" data-act="del" data-id="${i.id}">Delete</button></td></tr>`).join("")}</table></div></div>`;
}

/* ---------- button actions ---------- */
const ACTIONS = {
  auth: d => openAuth(d.mode || "login"),
  logout: async () => { await sb.auth.signOut(); S.view = "feed"; toast("Logged out"); },
  startClaim,
  chat: d => openChat(d.claim, d.item),
  decide: async d => {
    const { error } = await sb.from("claims").update({ status: d.v }).eq("id", d.id);
    if (error) throw error;
    toast(d.v === "approved" ? "Approved. A private chat is now open." : "Claim declined");
    refresh();
  },
  returned: async d => {
    const { error } = await sb.from("items").update({ status: "returned" }).eq("id", d.id);
    if (error) throw error;
    toast("Marked as returned");
    refresh();
  },
  del: async d => {
    if (!confirm("Delete this report permanently?")) return;
    const { error } = await sb.from("items").delete().eq("id", d.id);
    if (error) throw error;
    toast("Deleted");
    refresh();
  }
};

document.addEventListener("click", async e => {
  const el = e.target.closest("[data-close],[data-view],[data-tab],[data-open],[data-act]");
  if (!el) return;
  if (el.tagName === "A") e.preventDefault();
  const d = el.dataset;
  if ("close" in d) return closeModal();
  if (d.view) return go(d.view);
  if (d.tab) { S.tab = d.tab; return renderFeed(); }
  if (d.open) return openItem(d.open);
  const fn = ACTIONS[d.act];
  if (!fn) return;
  try { await fn(d); } catch (err) { toast(err.message || "Something went wrong", true); }
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape") closeModal();
  if (e.key === "Enter" && e.target.matches(".card")) openItem(e.target.dataset.open);
});

/* ---------- start ---------- */
async function init() {
  renderNav();
  if (!CFG.SUPABASE_URL || CFG.SUPABASE_URL.startsWith("PASTE")) {
    main.innerHTML = `<div class="panel"><h1 style="font-size:2rem">Almost there</h1>
      <p>Open <b>config.js</b> and paste your Supabase Project URL and anon key, then refresh this page.</p></div>`;
    return;
  }
  sb = supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
  const { data: { session } } = await sb.auth.getSession();
  sb.auth.onAuthStateChange((_event, s) => {
    // setTimeout avoids a known Supabase deadlock when calling the database inside this callback
    if ((s?.user?.id || null) !== (S.user?.id || null)) setTimeout(() => setUser(s?.user ?? null), 0);
  });
  await setUser(session?.user ?? null);
}
init();
