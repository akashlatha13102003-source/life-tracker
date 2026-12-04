// Life Tracker admin dashboard. Same login and database as the app (store.js), laid out for a laptop.
// Super admin: everyone, plus admins and super admins. Admin: only the members assigned to them.
// Money (expenses) is never loaded here: the database rules don't allow it.
import { createStore } from '../store.js';

const DAY = 864e5;
const IDLE_DAYS = 5;
const app = document.getElementById('app');
let store;
let role = null; // 'super' | 'admin'
let roles = null; // access/roles (super admin only; null = rules not live yet)
let members = []; // [{ uid, email, lastSeen, coach, d, s }]
const state = { view: 'overview', detail: null, q: '', filter: 'all', coach: '', sort: { key: 'lastWorkout', dir: -1 }, selected: new Set(), loading: true, error: null };

/* ---------------- small helpers ---------------- */
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const titleCase = (n) => String(n ?? '').toLowerCase().replace(/\b\w/g, (ch) => ch.toUpperCase());
const memberName = (email) => titleCase(String(email || 'Member').split('@')[0].replace(/[._-]+/g, ' ').trim()) || 'Member';
const startOfDay = (t = Date.now()) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d; };
const startOfWeek = (t = Date.now()) => { const d = startOfDay(t); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; };
const sum = (list, f) => list.reduce((a, x) => a + (Number(f(x)) || 0), 0);
const fmtDate = (t) => new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const fmtKg = (v) => `${Math.round(v * 10) / 10}`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const makeId = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 20) : `${Date.now()}${Math.random().toString(36).slice(2, 10)}`);
function ago(t) {
  if (!t) return 'never';
  const min = Math.round((Date.now() - t) / 60000);
  if (min < 2) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 1440) return `${Math.round(min / 60)} h ago`;
  const days = Math.round((startOfDay().getTime() - startOfDay(t).getTime()) / DAY);
  return days <= 1 ? 'yesterday' : days < 30 ? `${days} days ago` : fmtDate(t);
}
const workSets = (e) => (Array.isArray(e.sets) ? e.sets.filter((s) => !s.warm) : []);
function toast(msg, bad = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.toggle('bad', bad);
  el.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show'), bad ? 5000 : 2600);
}
async function mapLimit(list, n, fn) {
  const out = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k], k); } }));
  return out;
}
/* ---------------- muscle groups (same six groups as the app's "This week" strip) ---------------- */
const MUSCLES = ['Chest', 'Back', 'Biceps', 'Triceps', 'Shoulders', 'Legs', 'Abs', 'Forearms', 'Cardio'];
const GROUPS = ['Chest', 'Back', 'Shoulders', 'Arms', 'Legs', 'Abs'];
const GROUP_SHORT = { Chest: 'Ch', Back: 'Ba', Shoulders: 'Sh', Arms: 'Ar', Legs: 'Le', Abs: 'Ab' };
const GROUP_OF = { Chest: 'Chest', Back: 'Back', Shoulders: 'Shoulders', Biceps: 'Arms', Triceps: 'Arms', Forearms: 'Arms', Legs: 'Legs', Abs: 'Abs' };
const GUESS = [
  [/bench|chest|pec|push-?up|fly|flye|dips?\b/i, 'Chest'], [/curl|tricep|pushdown|skull|extension.*(arm|elbow)|wrist/i, 'Arms'],
  [/squat|lunge|leg |legs|deadlift|calf|glute|hip thrust|hamstring|quad|step-?up|adduct/i, 'Legs'],
  [/row|pull-?up|pulldown|chin-?up|lat |lats|shrug|back ext/i, 'Back'], [/shoulder|overhead|military|lateral|delt|raise|arnold|face pull/i, 'Shoulders'],
  [/crunch|plank|abs?\b|sit-?up|oblique|twist|leg raise|core/i, 'Abs'],
];
const groupOf = (e) => (e.muscle === 'Cardio' ? null : GROUP_OF[e.muscle] ?? GUESS.find(([re]) => re.test(e.name ?? ''))?.[1] ?? null);
const TRAINED_SETS = 2; // a group counts as trained once it has 2+ working sets this week
/** Working sets per group in finished workouts since `from`. */
function groupSets(done, from) {
  const out = Object.fromEntries(GROUPS.map((g) => [g, 0]));
  for (const w of done) {
    if (w.at < from) continue;
    for (const e of w.exercises ?? []) { const g = groupOf(e); if (g) out[g] += workSets(e).filter((x) => (x.reps || 0) > 0).length; }
  }
  return out;
}

const coachOf = (m) => m.coach?.name ?? Object.values(roles?.admins ?? {}).find((a) => (a.members ?? []).includes(m.uid))?.name ?? null;
const myName = () => String(store.data?.settings?.name ?? '').trim().slice(0, 30) || roles?.admins?.[store.user?.uid]?.name || memberName(store.user?.email);

/* ---------------- numbers for one member ---------------- */
function summarize(m, d) {
  const weekStart = startOfWeek().getTime();
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const done = (d.workouts ?? []).filter((w) => w.status !== 'active').sort((a, b) => b.at - a.at);
  const last = done[0] ?? null;
  const daysSince = last ? Math.round((startOfDay().getTime() - startOfDay(last.at).getTime()) / DAY) : null;
  const weights = [...(d.weights ?? [])].sort((a, b) => b.at - a.at);
  const avgKg = (from, to) => { const w = weights.filter((x) => x.at >= from && x.at < to); return w.length ? sum(w, (x) => x.kg) / w.length : null; };
  const t = Date.now();
  const a1 = avgKg(t - 7 * DAY, t + 1); const a0 = avgKg(t - 14 * DAY, t - 7 * DAY);
  const sleeps = (d.checkins ?? []).filter((c) => (c.at ?? 0) >= t - 7 * DAY && Number.isFinite(Number(c.sleep)));
  const whoop = [...(d.whoop ?? [])].filter((w) => Number.isFinite(w.recovery)).sort((a, b) => (a.day < b.day ? 1 : -1))[0] ?? null;
  const weeks = Array.from({ length: 12 }, (_, i) => {
    const s = startOfWeek(); s.setDate(s.getDate() - (11 - i) * 7);
    const e = new Date(s); e.setDate(e.getDate() + 7);
    return { start: s.getTime(), n: done.filter((w) => w.at >= s.getTime() && w.at < e.getTime()).length };
  });
  const groups = groupSets(done, weekStart);
  return {
    done, last, daysSince, groups,
    muscles: GROUPS.filter((g) => groups[g] >= TRAINED_SETS).length,
    lastWorkout: last?.at ?? 0,
    week: done.filter((w) => w.at >= weekStart).length,
    month: done.filter((w) => w.at >= monthStart).length,
    minutesWeek: sum(done.filter((w) => w.at >= weekStart), (w) => w.minutes),
    sets30: sum(done.filter((w) => w.at >= t - 30 * DAY), (w) => sum(w.exercises ?? [], (e) => workSets(e).length)),
    kg: weights[0]?.kg ?? null,
    kgChange: a1 != null && a0 != null ? Math.round((a1 - a0) * 10) / 10 : null,
    sleep: sleeps.length ? Math.round((sum(sleeps, (c) => c.sleep) / sleeps.length) * 10) / 10 : null,
    whoop: whoop?.recovery ?? null,
    notesUnseen: (d.notes ?? []).filter((n) => !n.seen).length,
    idle: last ? daysSince >= IDLE_DAYS : false,
    never: !last,
    weeks,
  };
}

/* ---------------- loading ---------------- */
async function loadAll() {
  state.loading = true; state.error = null; render();
  let list;
  try { list = await store.listMembers(); } catch { state.loading = false; state.error = 'noaccess'; render(); return; }
  role = list.scope === 'assigned' ? 'admin' : 'super';
  roles = role === 'super' ? await store.getRoles().catch(() => null) : null;
  members = await mapLimit(list, 4, async (m) => {
    try { const d = await store.loadMember(m.uid); return { ...m, d, s: summarize(m, d) }; } catch (err) { return { ...m, d: null, s: null, err: String(err?.message ?? err) }; }
  });
  state.loading = false;
  render();
}

/* ---------------- routing (#overview, #members, #member=uid, #admins) ---------------- */
function readHash() {
  const h = location.hash.slice(1);
  if (h.startsWith('member=')) { state.view = 'detail'; state.detail = decodeURIComponent(h.slice(7)); }
  else { state.view = ['members', 'admins'].includes(h) ? h : 'overview'; state.detail = null; }
}
const go = (h) => { if (location.hash !== `#${h}`) location.hash = h; else { readHash(); render(); } };
window.addEventListener('hashchange', () => { readHash(); render(); window.scrollTo(0, 0); });

/* ---------------- views ---------------- */
function render() {
  if (!store) return;
  if (!store.user) { renderLogin(); return; }
  if (state.error === 'noaccess') {
    app.innerHTML = `<div class="login"><div class="card" style="max-width:420px">
      <h1 style="margin:0 0 6px;font-size:20px">This dashboard is for admins</h1>
      <p class="muted">You’re signed in as ${esc(store.user.email)}, which isn’t an admin. Ask the owner to make you one.</p>
      ${store.mode === 'cloud' ? '<button class="btn" data-act="signout">Sign out</button>' : ''} <a class="btn" href="../">Open the app</a></div></div>`;
    return;
  }
  const idle = members.filter((m) => m.s?.idle).length;
  const draft = document.querySelector('#dchat-form textarea')?.value ?? '';
  const unreadAll = sum(members, (m) => unreadOf(m));
  const nav = (id, label, count = '') => `<button class="nav-btn" data-go="${id}" ${state.view === id || (id === 'members' && state.view === 'detail') ? 'aria-current="page"' : ''}>${label}${count !== '' ? `<span class="count">${count}</span>` : ''}</button>`;
  app.innerHTML = `<div class="shell">
    <aside class="side">
      <div class="brand"><img src="../icons/icon.svg" alt=""><div>Life Tracker<small>Admin</small></div></div>
      ${nav('overview', 'Overview')}
      ${nav('members', unreadAll ? `Members <span class="chip new" style="margin-left:6px">💬 ${unreadAll}</span>` : 'Members', members.length || '')}
      ${role === 'super' ? nav('admins', 'Admins', Object.keys(roles?.admins ?? {}).length || '') : ''}
      <a class="nav-btn" href="../" target="_blank" rel="noopener">Open the app ↗</a>
      <div class="side-foot"><span class="role">${role === 'super' ? 'Super admin' : 'Admin'}</span><br>${esc(store.user.email)}
        <br><button class="link" data-act="refresh">Refresh data</button>${store.mode === 'cloud' ? ' · <button class="link" data-act="signout">Sign out</button>' : ''}
        ${idle ? `<br><span style="color:#ff7b7b">${plural(idle, 'member')} inactive ${IDLE_DAYS}+ days</span>` : ''}</div>
    </aside>
    <main class="main">${state.loading ? '<div class="empty">Loading members…</div>' : state.view === 'members' ? membersView() : state.view === 'detail' ? detailView() : state.view === 'admins' && role === 'super' ? adminsView() : overviewView()}</main>
  </div>`;
  syncDashChat();
  const ta = document.querySelector('#dchat-form textarea');
  if (ta && draft) ta.value = draft;
}

const svg = (p) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const EYE = svg('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>');
const EYE_OFF = svg('<path d="M3 3l18 18M10.6 6.1A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3 3.7M6.5 7.6A16.5 16.5 0 0 0 2.5 12s3.5 6 9.5 6a9 9 0 0 0 4.3-1.1M9.9 9.9a3 3 0 0 0 4.2 4.2"/>');

function renderLogin(message = '') {
  app.innerHTML = `<div class="login"><form id="login-form" novalidate>
    <h1>Life Tracker Admin</h1><p class="muted" style="margin:0 0 8px">Sign in with your Life Tracker account.</p>
    <input name="email" type="email" autocomplete="username" placeholder="Email" required>
    <div class="pw-wrap"><input name="password" type="password" autocomplete="current-password" placeholder="Password" required>
      <button type="button" class="pw-eye" aria-label="Show password" aria-pressed="false">${EYE}</button></div>
    <p class="error">${esc(message)}</p>
    <button class="btn primary" type="submit">Sign in</button></form></div>`;
  const form = document.getElementById('login-form');
  const eye = form.querySelector('.pw-eye');
  eye.addEventListener('click', () => {
    const show = form.password.type === 'password';
    form.password.type = show ? 'text' : 'password';
    eye.innerHTML = show ? EYE_OFF : EYE;
    eye.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    eye.setAttribute('aria-pressed', String(show));
    form.password.focus();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await store.signIn(form.email.value.trim(), form.password.value); } catch (err) { renderLogin(/password|credential|user/i.test(err?.code ?? '') ? 'Wrong email or password.' : String(err?.message ?? err)); }
  });
}

function bars(weeks) {
  const max = Math.max(1, ...weeks.map((w) => w.n));
  return `<div class="bars" style="grid-template-columns:repeat(${weeks.length},1fr)">${weeks.map((w, i) => `<div class="bar ${i === weeks.length - 1 ? 'now' : ''}" title="Week of ${esc(fmtDate(w.start))}: ${w.n}"><em>${w.n || ''}</em><i style="height:${(w.n / max) * 100}%"></i></div>`).join('')}</div>
    <div class="bar-labels" style="grid-template-columns:repeat(${weeks.length},1fr)">${weeks.map((w, i) => `<span>${i % 2 === weeks.length % 2 ? '' : esc(fmtDate(w.start))}</span>`).join('')}</div>`;
}

function whoRow(m, sub) {
  return `<div class="who"><div class="avatar">${esc(memberName(m.email)[0])}</div><div style="min-width:0"><b>${esc(memberName(m.email))}</b><small>${esc(sub ?? m.email)}</small></div></div>`;
}

function overviewView() {
  const ok = members.filter((m) => m.s);
  const trained = ok.filter((m) => m.s.week > 0).length;
  const idle = ok.filter((m) => m.s.idle);
  const never = ok.filter((m) => m.s.never);
  const noCoach = role === 'super' ? members.filter((m) => !coachOf(m)) : [];
  const weeks = Array.from({ length: 12 }, (_, i) => ({ start: ok[0]?.s.weeks[i]?.start ?? 0, n: sum(ok, (m) => m.s.weeks[i]?.n ?? 0) }));
  if (!ok.length) weeks.forEach((w, i) => { const s = startOfWeek(); s.setDate(s.getDate() - (11 - i) * 7); w.start = s.getTime(); });
  const attention = [...idle.sort((a, b) => b.s.daysSince - a.s.daysSince), ...never].slice(0, 8);
  const active = [...ok].filter((m) => m.s.week > 0).sort((a, b) => b.s.week - a.s.week || b.s.minutesWeek - a.s.minutesWeek).slice(0, 6);
  return `<div class="page-head"><div><h1>Overview</h1><p>${role === 'super' ? 'Everyone in Life Tracker' : 'Your members'} · this week since Monday</p></div></div>
    ${role === 'super' && roles === null ? '<div class="notice">⚠ The admin rules aren’t live in Firebase yet, so admins can’t be managed here.</div>' : ''}
    <div class="grid stats">
      <div class="card stat click" data-filter="all"><b class="num">${members.length}</b><span>Members</span></div>
      <div class="card stat"><b class="num">${trained}</b><span>Trained this week</span></div>
      <div class="card stat click ${idle.length ? 'bad' : ''}" data-filter="idle"><b class="num">${idle.length}</b><span>No workout ${IDLE_DAYS}+ days</span></div>
      <div class="card stat click ${never.length ? 'warn' : ''}" data-filter="never"><b class="num">${never.length}</b><span>Never trained</span></div>
      ${role === 'super' ? `<div class="card stat click ${noCoach.length ? 'warn' : ''}" data-filter="nocoach"><b class="num">${noCoach.length}</b><span>No coach</span></div>` : ''}
      <div class="card stat"><b class="num">${sum(ok, (m) => m.s.week)}</b><span>Workouts this week</span></div>
    </div>
    <div class="grid two">
      <div class="card"><h2>Needs a nudge</h2>${attention.length ? attention.map((m) => `<div class="list-row click" data-member="${esc(m.uid)}"><div class="grow">${whoRow(m, m.s.never ? 'No workouts yet' : `Last workout ${ago(m.s.lastWorkout)}`)}</div>${m.s.never ? '<span class="chip">Never</span>' : `<span class="chip bad">${m.s.daysSince} days</span>`}</div>`).join('') : '<div class="empty">Everyone trained in the last 5 days 🎉</div>'}</div>
      <div class="card"><h2>Most active this week</h2>${active.length ? active.map((m) => `<div class="list-row click" data-member="${esc(m.uid)}"><div class="grow">${whoRow(m, `${m.s.minutesWeek} min`)}</div><span class="chip ok">${plural(m.s.week, 'workout')}</span></div>`).join('') : '<div class="empty">No workouts yet this week.</div>'}</div>
    </div>
    ${repliesCard(ok)}
    ${missedCard(ok)}
    <div class="card" style="margin-top:14px"><h2>Workouts per week · all your members</h2>${bars(weeks)}</div>`;
}
/** Members who sent messages you haven't read, newest first. */
function repliesCard(ok) {
  const list = ok.map((m) => ({ m, un: unreadOf(m), last: chatThread(m.d).filter((x) => x.role === 'member').at(-1) }))
    .filter((x) => x.un > 0 && x.last).sort((a, b) => b.last.at - a.last.at).slice(0, 8);
  if (!list.length) return '';
  return `<div class="card" style="margin-top:14px"><h2>New messages</h2>
    ${list.map(({ m, un, last }) => `<div class="list-row click reply-row" data-member="${esc(m.uid)}"><div class="grow">${whoRow(m, `${ago(last.at)}${un > 1 ? ` · ${un} new` : ''}`)}<div class="reply-text">${esc(last.text)}</div></div><span class="chip new">Reply</span></div>`).join('')}</div>`;
}

/* ---------------- chat (same thread as the app: messages + older notes and replies) ---------------- */
function chatThread(d) {
  const items = (d?.messages ?? []).map((m) => ({ id: m.id, kind: 'msg', text: m.text, at: m.at ?? 0, role: m.role === 'coach' ? 'coach' : 'member', name: m.name, by: m.by, seen: !!m.seen }));
  for (const n of d?.notes ?? []) {
    items.push({ id: `note-${n.id}`, kind: 'note', text: n.text, at: n.at ?? 0, role: 'coach', name: n.from, seen: !!n.seen });
    if (n.reply) items.push({ id: `reply-${n.id}`, kind: 'reply', text: n.reply, at: n.replyAt ?? 0, role: 'member', seen: true });
  }
  return items.sort((a, b) => a.at - b.at);
}
const chatReadAt = (uid) => store.data.settings?.chatRead?.[uid] ?? store.data.settings?.repliesSeenAt ?? 0;
const unreadOf = (m) => (m.d ? chatThread(m.d).filter((x) => x.role === 'member' && (x.kind === 'msg' ? !x.seen : x.at > chatReadAt(m.uid))).length : 0);
const unreadChip = (m) => { const n = unreadOf(m); return n ? `<span class="chip new" title="Unread messages">💬 ${n}</span>` : ''; };

let dchat = null; // { uid, unsubs } live chat on a member page
function chatPanel(m) {
  return `<div class="card chat-card" id="chat"><div class="card-head"><h2>Chat with ${esc(memberName(m.email))}</h2><span class="faint small">Live · they see it in their app</span></div>
    <div class="dchat-list" id="dchat-list"></div>
    <form class="dchat-form" id="dchat-form"><textarea name="text" rows="2" maxlength="1000" placeholder="Message ${esc(memberName(m.email))}… (Enter to send, Shift+Enter for a new line)"></textarea><button class="btn primary" type="submit">Send</button></form></div>`;
}
function drawDashChat(toBottom = false) {
  const list = document.getElementById('dchat-list');
  const m = members.find((x) => x.uid === dchat?.uid);
  if (!list || !m?.d) return;
  const items = chatThread(m.d);
  const near = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  const lastMine = [...items].reverse().find((x) => x.role === 'coach');
  let day = '';
  list.innerHTML = items.map((x) => {
    const d = new Date(x.at).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
    const sep = d !== day ? `<div class="dchat-day">${esc(d)}</div>` : ''; day = d;
    const time = new Date(x.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
    const who = x.role === 'coach' && x.name && x.by !== store.user?.uid ? `<div class="dchat-name">${esc(x.name)}</div>` : '';
    return `${sep}<div class="dchat-msg ${x.role === 'coach' ? 'mine' : 'theirs'}">${who}<div class="dchat-bubble">${esc(x.text)}</div><div class="dchat-meta">${esc(time)}${x === lastMine && x.kind !== 'reply' ? (x.seen ? ' · Seen' : ' · Sent') : ''}</div></div>`;
  }).join('') || `<div class="empty">No messages yet. Say hi to ${esc(memberName(m.email))}.</div>`;
  if (toBottom || near) list.scrollTop = list.scrollHeight;
}
/** Starts (or stops) the live chat for the member page on screen, and marks their messages read. */
function syncDashChat() {
  const uid = state.view === 'detail' ? state.detail : null;
  if (dchat && dchat.uid !== uid) { dchat.unsubs.forEach((u) => u()); dchat = null; }
  const m = members.find((x) => x.uid === uid);
  if (!uid || !m?.d) return;
  if (!dchat) {
    dchat = { uid, unsubs: [] };
    if (store.watchMemberCol) for (const col of ['messages', 'notes']) {
      dchat.unsubs.push(store.watchMemberCol(uid, col, (list) => {
        if (dchat?.uid !== uid) return;
        m.d[col] = list;
        drawDashChat();
        markDashRead(m);
      }, (err) => { if (col === 'messages') toast(/permission/i.test(String(err?.code ?? err?.message)) ? 'Chat needs the new Firebase rule. Paste the updated rules in Firebase.' : `Chat couldn’t load: ${err?.message ?? err}`, true); }));
    }
  }
  drawDashChat(true);
  markDashRead(m);
}
function markDashRead(m) {
  if (document.visibilityState !== 'visible' || dchat?.uid !== m.uid) return;
  const now = Date.now();
  const had = unreadOf(m);
  for (const x of m.d.messages ?? []) if (x.role === 'member' && !x.seen) { x.seen = true; x.seenAt = now; store.memberWrite(m.uid, 'update', 'messages', x.id, { seen: true, seenAt: now }).catch(() => {}); }
  if (had) setTimeout(render, 0); // clear the unread badges
  if (chatReadAt(m.uid) < now - 5000) {
    const read = { ...(store.data.settings?.chatRead ?? {}), [m.uid]: now };
    if (store.data.settings) store.data.settings.chatRead = read;
    store.saveSettings({ chatRead: read }).catch(() => {});
  }
}
document.addEventListener('visibilitychange', () => { const m = members.find((x) => x.uid === dchat?.uid); if (m) markDashRead(m); });
async function sendDash(uid, text) {
  const m = members.find((x) => x.uid === uid);
  if (!m?.d) return;
  const id = makeId();
  const msg = { text, at: Date.now(), by: store.user?.uid ?? '', name: myName(), role: 'coach', seen: false };
  m.d.messages = [...(m.d.messages ?? []), { id, ...msg }];
  drawDashChat(true);
  try { await store.memberWrite(uid, 'set', 'messages', id, msg); } catch (err) {
    m.d.messages = m.d.messages.filter((x) => x.id !== id); drawDashChat();
    toast(/permission|insufficient/i.test(String(err?.code ?? err?.message)) ? 'Couldn’t send: paste the updated rules in Firebase first.' : `Couldn’t send: ${err?.message ?? err}`, true);
  }
}
document.addEventListener('submit', (e) => {
  if (e.target.id !== 'dchat-form') return;
  e.preventDefault();
  const text = e.target.text.value.trim().slice(0, 1000);
  if (!text || !dchat) return;
  e.target.text.value = '';
  sendDash(dchat.uid, text);
});
document.addEventListener('keydown', (e) => { if (e.target.matches?.('#dchat-form textarea') && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.target.form.requestSubmit(); } });
/** Which muscle groups the members who trained this week haven't hit yet. */
function missedCard(ok) {
  const trainedWeek = ok.filter((m) => m.s.week > 0);
  if (!trainedWeek.length) return '';
  const rows = GROUPS.map((g) => ({ g, who: trainedWeek.filter((m) => m.s.groups[g] < TRAINED_SETS) }))
    .filter((r) => r.who.length).sort((a, b) => b.who.length - a.who.length);
  return `<div class="card" style="margin-top:14px"><h2>Muscles missed this week</h2>
    <p class="faint small" style="margin:-4px 0 8px">Of the ${plural(trainedWeek.length, 'member')} who trained since Monday. A group counts after ${TRAINED_SETS} working sets.</p>
    ${rows.map((r) => `<div class="list-row miss-row"><b class="miss-g">${r.g}</b><div class="grow small">${r.who.slice(0, 6).map((m) => `<button class="link" data-member="${esc(m.uid)}">${esc(memberName(m.email))}</button>`).join(', ')}${r.who.length > 6 ? ` <span class="faint">+${r.who.length - 6}</span>` : ''}</div><span class="chip ${r.who.length === trainedWeek.length ? 'bad' : 'warn'}">${r.who.length} of ${trainedWeek.length}</span></div>`).join('') || '<div class="empty">Everyone hit every group 💪</div>'}</div>`;
}

/** Six small pills, lit for the groups trained this week (2+ working sets). */
const musclePills = (groups) => `<span class="mg" title="${esc(GROUPS.map((g) => `${g}: ${plural(groups[g], 'set')}`).join(' · '))}">${GROUPS.map((g) => `<i class="${groups[g] >= TRAINED_SETS ? 'on' : ''}" aria-label="${g} ${groups[g] >= TRAINED_SETS ? 'trained' : 'not trained'}">${GROUP_SHORT[g]}</i>`).join('')}</span>`;

/* ---------------- members table ---------------- */
const COLS = [
  ['name', 'Member'], ['coach', 'Coach'], ['lastSeen', 'Opened app'], ['lastWorkout', 'Last workout'], ['week', 'This week'], ['muscles', 'Muscles (week)'],
  ['month', 'This month'], ['minutesWeek', 'Minutes (week)'], ['kg', 'Weight'], ['sleep', 'Sleep (7 d)'], ['whoop', 'WHOOP'],
];
const sortVal = (m, k) => (k === 'name' ? memberName(m.email).toLowerCase() : k === 'coach' ? (coachOf(m) ?? '~').toLowerCase() : k === 'lastSeen' ? m.lastSeen || 0 : m.s?.[k] ?? -1);
function filtered() {
  const q = state.q.trim().toLowerCase();
  return members.filter((m) => {
    if (q && !`${memberName(m.email)} ${m.email}`.toLowerCase().includes(q)) return false;
    if (state.filter === 'idle' && !m.s?.idle) return false;
    if (state.filter === 'never' && !m.s?.never) return false;
    if (state.filter === 'nocoach' && coachOf(m)) return false;
    if (state.coach && coachOf(m) !== state.coach) return false;
    return true;
  }).sort((a, b) => { const x = sortVal(a, state.sort.key); const y = sortVal(b, state.sort.key); return (x < y ? -1 : x > y ? 1 : 0) * state.sort.dir; });
}
function membersView() {
  const rows = filtered();
  const cols = COLS.filter(([k]) => role === 'super' || k !== 'coach');
  const coaches = [...new Set(Object.values(roles?.admins ?? {}).map((a) => a.name))];
  const chip = (f, label) => `<button class="fchip" data-filter="${f}" aria-pressed="${state.filter === f}">${label}</button>`;
  const sel = state.selected.size;
  return `<div class="page-head"><div><h1>Members</h1><p>${plural(rows.length, 'member')} shown · click a row for details · Money is never shown</p></div>
      <button class="btn" data-act="csv">⬇ Export CSV</button></div>
    <div class="toolbar">
      <input class="search" id="q" type="search" placeholder="Search name or email" value="${esc(state.q)}">
      ${chip('all', 'All')}${chip('idle', `No workout ${IDLE_DAYS}+ days`)}${chip('never', 'Never trained')}${role === 'super' ? chip('nocoach', 'No coach') : ''}
      ${role === 'super' && coaches.length ? `<select class="fchip" id="coach-filter"><option value="">All coaches</option>${coaches.map((c) => `<option ${state.coach === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>` : ''}
    </div>
    ${sel ? `<div class="bulk"><b>${plural(sel, 'member')} selected</b>
      <button class="btn" data-act="bulk-note">💬 Send a message</button><button class="btn" data-act="bulk-routine">⇪ Share a routine</button>
      <button class="link" data-act="clear-sel">Clear</button></div>` : ''}
    <div class="table-wrap"><table>
      <thead><tr><th><input type="checkbox" data-sel="all" ${rows.length && rows.every((m) => state.selected.has(m.uid)) ? 'checked' : ''} aria-label="Select all shown"></th>
        ${cols.map(([k, l]) => `<th class="${['week', 'month', 'minutesWeek', 'kg', 'sleep', 'whoop'].includes(k) ? 'right' : ''}"><button data-sort="${k}" ${state.sort.key === k ? `aria-sort="${state.sort.dir > 0 ? 'ascending' : 'descending'}"` : ''}>${l}${state.sort.key === k ? (state.sort.dir > 0 ? ' ↑' : ' ↓') : ''}</button></th>`).join('')}</tr></thead>
      <tbody>${rows.map((m) => {
        const s = m.s;
        const cell = {
          name: `<div class="name-cell">${whoRow(m)}${unreadChip(m)}</div>`,
          coach: coachOf(m) ? `<span class="chip coach">${esc(coachOf(m))}</span>` : '<span class="faint">No coach</span>',
          lastSeen: esc(ago(m.lastSeen)),
          lastWorkout: !s ? '<span class="faint">couldn’t load</span>' : s.never ? '<span class="faint">Never</span>' : s.idle ? `<span class="chip bad">${s.daysSince} days ago</span>` : esc(ago(s.lastWorkout)),
          muscles: s ? musclePills(s.groups) : '–',
          week: s?.week ?? '–', month: s?.month ?? '–', minutesWeek: s?.minutesWeek ?? '–',
          kg: s?.kg != null ? `${fmtKg(s.kg)} kg${s.kgChange != null ? ` <span class="faint">${s.kgChange > 0 ? '+' : ''}${s.kgChange}</span>` : ''}` : '–',
          sleep: s?.sleep != null ? `${s.sleep} h` : '–',
          whoop: s?.whoop != null ? `${s.whoop}%` : '–',
        };
        return `<tr class="${s?.idle ? 'idle' : ''}" data-member="${esc(m.uid)}"><td><input type="checkbox" data-sel="${esc(m.uid)}" ${state.selected.has(m.uid) ? 'checked' : ''} aria-label="Select ${esc(memberName(m.email))}"></td>
          ${cols.map(([k]) => `<td class="${['week', 'month', 'minutesWeek', 'kg', 'sleep', 'whoop'].includes(k) ? 'right num' : ''}">${cell[k]}</td>`).join('')}</tr>`;
      }).join('') || `<tr><td colspan="${cols.length + 1}"><div class="empty">No members match.</div></td></tr>`}</tbody>
    </table></div>`;
}

/* ---------------- one member ---------------- */
function detailView() {
  const m = members.find((x) => x.uid === state.detail);
  if (!m) return '<button class="btn back" data-go="members">← Members</button><div class="empty">Member not found.</div>';
  const s = m.s; const d = m.d;
  if (!s) return `<button class="btn back" data-go="members">← Members</button><div class="empty">Couldn’t load ${esc(memberName(m.email))}: ${esc(m.err)}</div>`;
  return `<button class="btn back" data-go="members">← Members</button>
    <div class="detail-head"><div class="avatar">${esc(memberName(m.email)[0])}</div>
      <div><h1>${esc(memberName(m.email))}</h1><div class="muted">${esc(m.email)} · opened the app ${esc(ago(m.lastSeen))}${role === 'super' ? ` · ${coachOf(m) ? `<span class="chip coach">Coach: ${esc(coachOf(m))}</span>` : '<span class="chip">No coach</span>'}` : ''}</div></div>
      <div class="actions"><button class="btn primary" data-act="chat-focus">💬 Chat${unreadOf(m) ? ` (${unreadOf(m)} new)` : ''}</button><button class="btn" data-act="routine-one" data-uid="${esc(m.uid)}">⇪ Share a routine</button></div></div>
    <div class="grid stats">
      <div class="card stat ${s.idle ? 'bad' : ''}"><b>${s.never ? 'Never' : esc(ago(s.lastWorkout))}</b><span>Last workout</span></div>
      <div class="card stat"><b class="num">${s.week}</b><span>Workouts this week</span></div>
      <div class="card stat"><b class="num">${s.month}</b><span>Workouts this month</span></div>
      <div class="card stat"><b class="num">${s.sets30}</b><span>Working sets (30 days)</span></div>
      <div class="card stat"><b class="num">${s.kg != null ? `${fmtKg(s.kg)} kg` : '–'}</b><span>Weight${s.kgChange != null ? ` · ${s.kgChange > 0 ? '+' : ''}${s.kgChange} kg this week` : ''}</span></div>
      <div class="card stat"><b class="num">${s.sleep != null ? `${s.sleep} h` : '–'}</b><span>Sleep (7-day average)</span></div>
      ${s.whoop != null ? `<div class="card stat"><b class="num">${s.whoop}%</b><span>WHOOP recovery</span></div>` : ''}
    </div>
    <div class="grid two" style="margin-bottom:14px">
      <div class="card"><h2>Workouts per week</h2>${bars(s.weeks)}</div>
      <div class="card"><h2>Muscles this week</h2>${muscleBars(s.groups)}</div>
    </div>
    <div class="grid two" style="margin-bottom:14px">${weightChart(d)}${sleepChart(d)}</div>
    <div style="margin-bottom:14px">${recordsCard(s.done)}</div>
    <div class="grid two" style="margin-bottom:14px">
      <div class="card"><div class="card-head"><h2>Plan</h2><button class="btn" data-act="plan-edit" data-uid="${esc(m.uid)}">✎ Edit plan</button></div>${planSummary(d)}</div>
      <div class="card"><div class="card-head"><h2>Routines</h2><button class="btn" data-act="rt-new" data-uid="${esc(m.uid)}">+ New routine</button></div>
        ${sortedOf(d).map((r) => `<div class="list-row click" data-act="rt-edit" data-uid="${esc(m.uid)}" data-rid="${esc(r.id)}"><div class="grow"><b>${esc(r.name)}</b><div class="faint small">${esc((r.exercises ?? []).map((e) => `${e.name} ${e.sets}×${repsText(e)}`).join(' · ') || 'No exercises')}</div></div><span class="btn small">Edit</span></div>`).join('') || '<div class="faint">No routines yet. Make one with + New routine, or share one of yours.</div>'}</div>
    </div>
    <div class="grid two">
      <div class="card"><h2>Recent workouts</h2>${s.done.slice(0, 10).map((w) => `<div class="list-row"><div class="grow"><b>${esc(w.routine || (w.muscles ?? []).join(' · ') || w.type)}</b><div class="faint small">${esc(new Date(w.at).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }))}</div></div>
          <span class="muted num">${w.minutes ?? 0} min${w.type === 'Gym' ? ` · ${plural(sum(w.exercises ?? [], (e) => workSets(e).length), 'set')}` : ''}</span></div>`).join('') || '<div class="empty">No workouts yet.</div>'}</div>
      <div class="grid" style="align-content:start">
        ${chatPanel(m)}
      </div>
    </div>`;
}

/* ---------------- a member's muscles, plan and routines ---------------- */
function muscleBars(groups) {
  const max = Math.max(10, ...GROUPS.map((g) => groups[g]));
  return `<div class="mbars">${GROUPS.map((g) => {
    const n = groups[g]; const on = n >= TRAINED_SETS;
    return `<div class="mbar"><span>${g}</span><div class="track"><i class="${on ? 'on' : ''}" style="width:${(n / max) * 100}%"></i></div><b class="num ${on ? '' : 'miss'}">${n ? plural(n, 'set') : 'Missed'}</b></div>`;
  }).join('')}</div><p class="faint small" style="margin:8px 0 0">Working sets since Monday. Green = trained (${TRAINED_SETS}+ sets).</p>`;
}
/* ---------- personal records and progress ---------- */
const TIMED_RE = /\b(planks?|wall sits?|dead hangs?|holds?|carry|carries|farmer'?s?|l-sits?|hollow|isometric)\b/i;
const isTimedEx = (e) => e.muscle !== 'Cardio' && (typeof e.timed === 'boolean' ? e.timed : TIMED_RE.test(e.name ?? ''));
// Epley estimate; sets above 12 reps aren't used (the estimate gets unreliable there). Same as the app.
const est1RM = (kg, reps) => (kg > 0 && reps >= 1 && reps <= 12 ? (reps === 1 ? kg : kg * (1 + reps / 30)) : 0);
const normName = (n) => String(n ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Each lift's best set, best estimated 1RM, and how that 1RM moved: best in the last 4 weeks vs best before that. */
function liftRecords(done) {
  const cut = Date.now() - 28 * DAY;
  const byEx = new Map();
  for (const w of done) {
    for (const e of w.exercises ?? []) {
      if (e.muscle === 'Cardio' || isTimedEx(e)) continue;
      const key = normName(e.name);
      const x = byEx.get(key) ?? { name: e.name, kg: 0, reps: 0, kgAt: 0, e1: 0, recent: 0, before: 0, sessions: new Set(), lastAt: 0 };
      for (const s of workSets(e)) {
        const kg = Number(s.kg) || 0; const reps = Number(s.reps) || 0;
        if (kg <= 0 || reps <= 0) continue;
        const at = s.at ?? w.at;
        if (kg > x.kg || (kg === x.kg && reps > x.reps)) { x.kg = kg; x.reps = reps; x.kgAt = at; }
        const e1 = est1RM(kg, reps);
        x.e1 = Math.max(x.e1, e1);
        if (at >= cut) x.recent = Math.max(x.recent, e1); else x.before = Math.max(x.before, e1);
        x.sessions.add(w.id ?? w.at); x.lastAt = Math.max(x.lastAt, at);
      }
      if (x.kg > 0) byEx.set(key, x);
    }
  }
  return [...byEx.values()].sort((a, b) => b.sessions.size - a.sessions.size || b.lastAt - a.lastAt);
}
function recordsCard(done) {
  const list = liftRecords(done).slice(0, 10);
  return `<div class="card"><h2>Personal records</h2>
    ${list.length ? `<table class="mini"><thead><tr><th>Lift</th><th class="right">Best set</th><th class="right">Est. 1RM</th><th class="right">Last 4 weeks</th></tr></thead><tbody>
      ${list.map((x) => {
        const ch = x.recent && x.before ? Math.round(((x.recent - x.before) / x.before) * 100) : null;
        const trend = ch === null ? `<span class="faint">${x.recent ? 'new' : 'not trained'}</span>` : ch > 0 ? `<span class="up">▲ ${ch}%</span>` : ch < 0 ? `<span class="down">▼ ${-ch}%</span>` : '<span class="faint">same</span>';
        return `<tr><td><b>${esc(x.name)}</b><div class="faint small">${plural(x.sessions.size, 'session')} · best on ${esc(fmtDate(x.kgAt))}</div></td><td class="right num">${fmtKg(x.kg)} kg × ${x.reps}</td><td class="right num">${x.e1 ? `${Math.round(x.e1)} kg` : '–'}</td><td class="right">${trend}</td></tr>`;
      }).join('')}</tbody></table>
      <p class="faint small" style="margin:8px 0 0">Last 4 weeks compares their best estimated 1RM in the last 28 days with their best before that.</p>`
    : '<div class="faint">No weighted sets logged yet.</div>'}</div>`;
}

/* ---------- weight and sleep charts ---------- */
const dayKeyOf = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** Hours slept per night (YYYY-MM-DD → h): WHOOP first, the app's own sleep log wins when both exist. Same as the app. */
function sleepByDay(d) {
  const out = {};
  for (const w of d.whoop ?? []) if (Number(w.sleepH) > 0) out[w.day] = Number(w.sleepH);
  for (const c of d.checkins ?? []) if (Number(c.sleep) > 0 && c.day) out[c.day] = Number(c.sleep);
  return out;
}
function weightChart(d) {
  const from = Date.now() - 90 * DAY;
  const pts = (d.weights ?? []).filter((w) => w.at >= from && Number(w.kg) > 0).sort((a, b) => a.at - b.at);
  if (pts.length < 2) return `<div class="card"><h2>Weight · 90 days</h2><div class="faint">${pts.length ? `One weigh-in so far: ${fmtKg(pts[0].kg)} kg.` : 'No weigh-ins in the last 90 days.'}</div></div>`;
  const W = 520; const H = 150; const P = 8;
  const lo = Math.min(...pts.map((p) => p.kg)); const hi = Math.max(...pts.map((p) => p.kg));
  const pad = Math.max(0.5, (hi - lo) * 0.15);
  const y0 = lo - pad; const y1 = hi + pad;
  const t0 = pts[0].at; const t1 = Math.max(pts.at(-1).at, t0 + DAY);
  const x = (t) => P + ((t - t0) / (t1 - t0)) * (W - 2 * P);
  const y = (kg) => P + (1 - (kg - y0) / (y1 - y0)) * (H - 2 * P);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.at).toFixed(1)},${y(p.kg).toFixed(1)}`).join('');
  const change = Math.round((pts.at(-1).kg - pts[0].kg) * 10) / 10;
  return `<div class="card"><div class="card-head"><h2>Weight · 90 days</h2><span class="muted small">${fmtKg(pts.at(-1).kg)} kg now · <b>${change > 0 ? '+' : ''}${change} kg</b> since ${esc(fmtDate(pts[0].at))}</span></div>
    <svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Weight from ${fmtKg(pts[0].kg)} to ${fmtKg(pts.at(-1).kg)} kg">
      <path d="${line}" fill="none" stroke="var(--train)" stroke-width="2" vector-effect="non-scaling-stroke"/>
      ${pts.map((p) => `<circle cx="${x(p.at).toFixed(1)}" cy="${y(p.kg).toFixed(1)}" r="2.6" fill="var(--train)"><title>${fmtDate(p.at)}: ${fmtKg(p.kg)} kg</title></circle>`).join('')}
    </svg>
    <div class="chart-axis"><span>${esc(fmtDate(pts[0].at))}</span><span>${fmtKg(lo)}–${fmtKg(hi)} kg</span><span>${esc(fmtDate(pts.at(-1).at))}</span></div></div>`;
}
function sleepChart(d) {
  const by = sleepByDay(d);
  const days = Array.from({ length: 30 }, (_, i) => { const t = startOfDay().getTime() - (29 - i) * DAY; return { t, h: by[dayKeyOf(t)] ?? null }; });
  const logged = days.filter((x) => x.h != null);
  if (!logged.length) return '<div class="card"><h2>Sleep · 30 days</h2><div class="faint">No sleep logged in the last 30 days.</div></div>';
  const avg = Math.round((sum(logged, (x) => x.h) / logged.length) * 10) / 10;
  const max = Math.max(10, ...logged.map((x) => x.h));
  return `<div class="card"><div class="card-head"><h2>Sleep · 30 days</h2><span class="muted small">${avg} h average · ${plural(logged.length, 'night')} logged</span></div>
    <div class="sleep-bars">${days.map((x) => `<div class="sb" title="${esc(fmtDate(x.t))}: ${x.h != null ? `${Math.round(x.h * 10) / 10} h` : 'not logged'}"><i class="${x.h == null ? 'none' : x.h < 6 ? 'low' : x.h >= 7 ? 'good' : ''}" style="height:${x.h != null ? Math.max(4, (x.h / max) * 100) : 4}%"></i></div>`).join('')}
      <div class="sb-line" style="bottom:${(7 / max) * 100}%"><span>7 h</span></div></div>
    <div class="chart-axis"><span>${esc(fmtDate(days[0].t))}</span><span>Green 7 h+ · red under 6 h</span><span>Today</span></div></div>`;
}

const DAY_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const sortedOf = (d) => [...(d.routines ?? [])].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
const setCount = (e) => Math.min(10, Math.max(1, Math.round(Number(e.sets)) || 1));
function repsPerSet(e) {
  const list = Array.isArray(e.repsList) ? e.repsList : [];
  return Array.from({ length: setCount(e) }, (_, j) => list[j] ?? list[list.length - 1] ?? e.reps ?? 10);
}
const repsText = (e) => { const l = repsPerSet(e).map((r) => Math.round(Number(r)) || 0); return l.every((r) => r === l[0]) ? String(l[0]) : l.join('·'); };
function planSummary(d) {
  const plan = d.settings?.plan ?? {};
  const byId = Object.fromEntries((d.routines ?? []).map((r) => [r.id, r.name]));
  if (plan.mode === 'rotation') {
    const order = (plan.order ?? []).filter((id) => byId[id]);
    return `<div class="muted small" style="margin-bottom:8px">Rotation · ${plan.perWeek ?? order.length} gym days a week, in this order:</div>
      ${order.map((id, i) => `<div class="plan-line"><span class="plan-k">${String.fromCharCode(65 + i)}</span><b>${esc(byId[id])}</b></div>`).join('') || '<div class="faint">No routines in the rotation yet.</div>'}`;
  }
  return DAY_LONG.map((day, i) => {
    const v = plan.days?.[i];
    const txt = v === 'rest' ? '<span class="faint">Rest day</span>' : byId[v] ? `<b>${esc(byId[v])}</b>` : '<span class="faint">Not planned</span>';
    return `<div class="plan-line"><span class="plan-k">${day.slice(0, 3)}</span>${txt}</div>`;
  }).join('');
}

function planModal(uid) {
  const m = members.find((x) => x.uid === uid);
  if (!m?.d) return;
  const routines = sortedOf(m.d);
  if (!routines.length) { toast(`${memberName(m.email)} has no routines yet. Make one first with + New routine.`, true); return; }
  const plan = m.d.settings?.plan ?? {};
  const rot = plan.mode === 'rotation';
  const opts = (sel, extra) => `${extra}${routines.map((r) => `<option value="${esc(r.id)}" ${sel === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}`;
  const order = (plan.order ?? []).filter((id) => routines.some((r) => r.id === id));
  modal(`<h2>${esc(memberName(m.email))}’s plan</h2><p>Saved straight to their app. They see it on Today and in Plan.</p>
    <div class="seg"><label><input type="radio" name="mode" value="fixed" ${rot ? '' : 'checked'}> Same days every week</label><label><input type="radio" name="mode" value="rotation" ${rot ? 'checked' : ''}> Rotation (A → B → C)</label></div>
    <div class="plan-form" data-part="fixed" ${rot ? 'hidden' : ''}>${DAY_LONG.map((day, i) => { const v = plan.days?.[i] ?? ''; return `<label class="plan-row"><span>${day}</span><select name="d${i}">${opts(v, `<option value="" ${!v ? 'selected' : ''}>Not planned</option><option value="rest" ${v === 'rest' ? 'selected' : ''}>Rest day</option>`)}</select></label>`; }).join('')}</div>
    <div class="plan-form" data-part="rotation" ${rot ? '' : 'hidden'}>${Array.from({ length: 6 }, (_, i) => `<label class="plan-row"><span>${String.fromCharCode(65 + i)}</span><select name="o${i}">${opts(order[i] ?? '', `<option value="">${i ? '—' : 'Pick a routine'}</option>`)}</select></label>`).join('')}
      <label class="plan-row"><span>Gym days a week</span><input type="number" name="perWeek" min="1" max="7" value="${esc(plan.perWeek ?? Math.max(1, Math.min(7, order.length || 3)))}"></label></div>`, {
    label: 'Save plan',
    run: async (form) => {
      const mode = form.querySelector('input[name=mode]:checked').value;
      const days = DAY_LONG.map((_, i) => form[`d${i}`].value || null);
      const nextOrder = Array.from({ length: 6 }, (_, i) => form[`o${i}`].value).filter(Boolean);
      if (mode === 'rotation' && !nextOrder.length) { toast('Pick at least one routine for the rotation', true); return false; }
      const perWeek = Math.min(7, Math.max(1, Math.round(Number(form.perWeek.value)) || nextOrder.length || 3));
      await store.memberSettings(uid, { plan: { days, mode, order: nextOrder, perWeek } });
      toast(`${memberName(m.email)}’s plan saved`);
      await reloadSome([uid]);
      return true;
    },
  });
  const form = document.querySelector('#modal-root form');
  form.addEventListener('change', (e) => {
    if (e.target.name !== 'mode') return;
    form.querySelectorAll('[data-part]').forEach((p) => { p.hidden = p.dataset.part !== e.target.value; });
  });
}

/* Exercise names for the routine editor: the photo library plus what the member already logged. */
let libNames = null;
const LIB_GROUP = { chest: 'Chest', lats: 'Back', 'middle back': 'Back', 'lower back': 'Back', traps: 'Back', shoulders: 'Shoulders', neck: 'Shoulders', biceps: 'Biceps', triceps: 'Triceps', forearms: 'Forearms', quadriceps: 'Legs', hamstrings: 'Legs', glutes: 'Legs', calves: 'Legs', adductors: 'Legs', abductors: 'Legs', abdominals: 'Abs' };
async function loadLibNames() {
  if (libNames) return libNames;
  try {
    const db = await (await fetch('../exercises-db.json')).json();
    libNames = new Map(db.exercises.map((x) => [x.n, x.c === 'cardio' ? 'Cardio' : LIB_GROUP[x.p?.[0]] ?? 'Chest']));
  } catch { libNames = new Map(); }
  return libNames;
}
const exRow = (e = {}, i = '') => `<div class="rx-row" data-i="${i}">
  <input name="ex" list="ex-names" placeholder="Exercise" value="${esc(e.name ?? '')}" maxlength="60" aria-label="Exercise">
  <select name="grp" aria-label="Muscle group">${MUSCLES.map((g) => `<option ${(e.muscle ?? 'Chest') === g ? 'selected' : ''}>${g}</option>`).join('')}</select>
  <input name="sets" type="number" min="1" max="10" value="${setCount(e.sets ? e : { sets: 3 })}" aria-label="Sets">
  <input name="reps" placeholder="10 or 12,10,8" value="${esc(e.name ? repsText(e).replace(/·/g, ',') : '10')}" aria-label="Reps per set">
  <button type="button" class="rx-del" aria-label="Remove exercise">×</button></div>`;

async function routineEditModal(uid, rid = null) {
  const m = members.find((x) => x.uid === uid);
  if (!m?.d) return;
  const r = rid ? (m.d.routines ?? []).find((x) => x.id === rid) : null;
  if (rid && !r) return;
  const lib = await loadLibNames();
  const known = new Map(lib);
  for (const w of m.d.workouts ?? []) for (const e of w.exercises ?? []) if (e.name && MUSCLES.includes(e.muscle)) known.set(e.name, e.muscle);
  modal(`<h2>${r ? 'Edit routine' : 'New routine'} · ${esc(memberName(m.email))}</h2>
    <p>Saved straight to their app${r ? '. Their past workouts don’t change' : ''}.</p>
    <input name="name" class="rx-name" placeholder="Routine name, e.g. Push day" maxlength="40" value="${esc(r?.name ?? '')}">
    <div class="rx-head"><span>Exercise</span><span>Muscle</span><span>Sets</span><span>Reps per set</span><span></span></div>
    <div class="rx-list">${(r?.exercises ?? [{}]).map((e, i) => exRow(e, r ? i : '')).join('')}</div>
    <button type="button" class="btn" data-rx="add">+ Add exercise</button>
    ${r ? '<button type="button" class="btn danger rx-delete" data-rx="delete">Delete routine</button>' : ''}
    <datalist id="ex-names">${[...known.keys()].sort().map((n) => `<option value="${esc(n)}">`).join('')}</datalist>`, {
    label: r ? 'Save routine' : 'Create routine',
    run: async (form) => {
      const name = form.name.value.trim().slice(0, 40);
      if (!name) { toast('Give the routine a name', true); return false; }
      const rows = [...form.querySelectorAll('.rx-row')];
      const exercises = [];
      for (const row of rows) {
        const exName = row.querySelector('[name=ex]').value.trim().slice(0, 60);
        if (!exName) continue;
        const sets = Math.min(10, Math.max(1, Math.round(Number(row.querySelector('[name=sets]').value)) || 1));
        const typed = row.querySelector('[name=reps]').value.split(/[,·\s/]+/).map((x) => Math.round(Number(x))).filter((x) => x > 0).map((x) => Math.min(100, x));
        const list = Array.from({ length: sets }, (_, j) => typed[j] ?? typed[typed.length - 1] ?? 10);
        const same = list.every((x) => x === list[0]);
        const out = { name: exName, muscle: row.querySelector('[name=grp]').value, sets, reps: list[0], ...(same ? {} : { repsList: list }) };
        const old = row.dataset.i !== '' ? r?.exercises?.[Number(row.dataset.i)] : null;
        if (old && old.name === exName) {
          if (typeof old.timed === 'boolean') out.timed = old.timed;
          // Keep a superset pair only when its partner is still the next exercise.
          if (old.link && rows[rows.indexOf(row) + 1]?.dataset.i === String(Number(row.dataset.i) + 1)) out.link = true;
        }
        exercises.push(out);
      }
      if (!exercises.length) { toast('Add at least one exercise', true); return false; }
      if (exercises.at(-1).link) delete exercises.at(-1).link;
      if (r) await store.memberWrite(uid, 'update', 'routines', r.id, { name, exercises });
      else await store.memberWrite(uid, 'set', 'routines', makeId(), { name, exercises, createdAt: Date.now() });
      toast(r ? `${name} saved` : `${name} added to ${memberName(m.email)}’s routines`);
      await reloadSome([uid]);
      return true;
    },
  });
  const form = document.querySelector('#modal-root form');
  const list = form.querySelector('.rx-list');
  form.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('rx-del')) { b.closest('.rx-row').remove(); if (!list.children.length) list.insertAdjacentHTML('beforeend', exRow()); }
    else if (b.dataset.rx === 'add') { list.insertAdjacentHTML('beforeend', exRow()); list.lastElementChild.querySelector('[name=ex]').focus(); }
    else if (b.dataset.rx === 'delete') {
      if (!confirm(`Delete ${r.name} from ${memberName(m.email)}’s routines? Their past workouts stay.`)) return;
      try {
        await store.memberWrite(uid, 'delete', 'routines', r.id);
        const plan = m.d.settings?.plan;
        if (plan && ((plan.days ?? []).includes(r.id) || (plan.order ?? []).includes(r.id))) {
          await store.memberSettings(uid, { plan: { days: Array.from({ length: 7 }, (_, i) => (plan.days?.[i] === r.id ? null : plan.days?.[i] ?? null)), mode: plan.mode ?? 'fixed', order: (plan.order ?? []).filter((id) => id !== r.id), perWeek: plan.perWeek ?? 3 } });
        }
        document.getElementById('modal-root').innerHTML = '';
        toast(`${r.name} deleted`);
        await reloadSome([uid]);
      } catch (err) { toast(`Couldn’t delete: ${err?.message ?? err}`, true); }
    }
  });
  // Picking a known exercise fills in its muscle group.
  form.addEventListener('change', (e) => {
    if (e.target.name !== 'ex') return;
    const g = known.get(e.target.value.trim());
    if (g) e.target.closest('.rx-row').querySelector('[name=grp]').value = g;
  });
}

/* ---------------- admins (super admin only) ---------------- */
function adminsView() {
  if (roles === null) return '<div class="page-head"><div><h1>Admins</h1></div></div><div class="notice">⚠ The admin rules aren’t live in Firebase yet. Paste them in Firebase → Firestore → Rules, then refresh.</div>';
  const admins = Object.entries(roles.admins ?? {});
  const supers = roles.supers ?? [];
  const nameOf = (uid) => (uid === store.user.uid ? `${memberName(store.user.email)} (you)` : members.find((m) => m.uid === uid) ? memberName(members.find((m) => m.uid === uid).email) : roles.admins?.[uid]?.name ?? 'Unknown');
  return `<div class="page-head"><div><h1>Admins</h1><p>Admins see only the members you give them: read only, edit their plan, send notes, never their Money.</p></div>
      <button class="btn primary" data-act="admin-add">+ Make someone an admin</button></div>
    <div class="grid two">
      <div class="card"><h2>Admins</h2>${admins.map(([uid, a]) => `<div class="list-row"><div class="grow">${whoRow({ email: a.email ?? a.name }, plural((a.members ?? []).length, 'member'))}</div>
          <button class="btn" data-act="admin-members" data-uid="${esc(uid)}">Members</button><button class="btn danger" data-act="admin-remove" data-uid="${esc(uid)}">Remove</button></div>`).join('') || '<div class="empty">No admins yet.</div>'}</div>
      <div class="card"><h2>Super admins</h2>
        <div class="list-row"><div class="grow">${whoRow({ email: store.user.email }, 'Owner · can’t be removed')}</div><span class="chip coach">Super admin</span></div>
        ${supers.filter((u) => u !== store.user.uid).map((uid) => `<div class="list-row"><div class="grow"><b>${esc(nameOf(uid))}</b></div><button class="btn danger" data-act="super-remove" data-uid="${esc(uid)}">Remove</button></div>`).join('')}
        <p class="faint small" style="margin:12px 0">A super admin sees everyone and can change admins. Give this only to people you fully trust.</p>
        <button class="btn" data-act="super-add">+ Add a super admin</button></div>
    </div>`;
}

/* ---------------- modals ---------------- */
function modal(html, onSubmit) {
  const root = document.getElementById('modal-root');
  root.innerHTML = `<div class="modal-bg" data-close><form class="modal" novalidate>${html}<div class="row-end"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">${onSubmit.label}</button></div></form></div>`;
  const form = root.querySelector('form');
  root.querySelector('.modal-bg').addEventListener('click', (e) => { if (e.target.closest('[data-close]') && (e.target === e.currentTarget || e.target.matches('button[data-close]'))) root.innerHTML = ''; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    const ok = await onSubmit.run(form).catch((err) => { toast(String(err?.message ?? err), true); return false; });
    if (ok !== false) root.innerHTML = ''; else btn.disabled = false;
  });
  form.querySelector('textarea, select, input')?.focus();
}
const pickList = (people, checked, type = 'checkbox') => `<div class="pick-list">${people.map((m) => `<label class="pick"><input type="${type}" name="pick" value="${esc(m.uid)}" ${checked.includes(m.uid) ? 'checked' : ''}>
  <div class="grow">${m.self ? '<div class="who"><div class="avatar">Y</div><div><b>You</b><small>Your own training</small></div></div>' : whoRow(m, coachOf(m) ? `Coach: ${coachOf(m)}` : m.email)}</div></label>`).join('') || '<div class="empty">Nobody to pick.</div>'}</div>`;

function noteModal(uids) {
  modal(`<h2>Send a message</h2><p>To ${uids.length === 1 ? esc(memberName(members.find((m) => m.uid === uids[0])?.email)) : plural(uids.length, 'member')}, each in their own chat. It shows on their Today until they read it.</p>
    <textarea name="text" maxlength="1000" placeholder="e.g. Great week! Add 2.5 kg to squats on Monday."></textarea>`, {
    label: 'Send',
    run: async (form) => {
      const text = form.text.value.trim().slice(0, 1000);
      if (!text) { toast('Write the message first', true); return false; }
      const msg = { text, at: Date.now(), by: store.user?.uid ?? '', name: myName(), role: 'coach', seen: false };
      const res = await Promise.allSettled(uids.map((uid) => store.memberWrite(uid, 'set', 'messages', makeId(), msg)));
      const bad = res.filter((r) => r.status === 'rejected');
      if (bad.length) toast(`Sent to ${uids.length - bad.length} of ${uids.length}. ${/permission/i.test(String(bad[0].reason?.code ?? bad[0].reason)) ? 'The database refused some: are the new chat rules live?' : String(bad[0].reason?.message ?? '')}`, true);
      else toast(`Message sent to ${plural(uids.length, 'member')}`);
      state.selected.clear();
      await reloadSome(uids);
      return true;
    },
  });
}

function routineModal(uids) {
  const mine = [...(store.data.routines ?? [])].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  if (!mine.length) { toast('You have no routines to share yet. Make one in the app first.', true); return; }
  modal(`<h2>Share a routine</h2><p>Copies one of your routines to ${plural(uids.length, 'member')}. Sharing again later updates their copy.</p>
    <select name="rid">${mine.map((r) => `<option value="${esc(r.id)}">${esc(r.name)} · ${plural((r.exercises ?? []).length, 'exercise')}</option>`).join('')}</select>`, {
    label: 'Share',
    run: async (form) => {
      const r = mine.find((x) => x.id === form.rid.value);
      const copy = { name: r.name, exercises: r.exercises, createdAt: Date.now(), sharedAt: Date.now() };
      const res = await Promise.allSettled(uids.map((uid) => store.memberWrite(uid, 'set', 'routines', r.id, copy)));
      const bad = res.filter((x) => x.status === 'rejected').length;
      toast(bad ? `Shared with ${uids.length - bad} of ${uids.length}` : `${r.name} shared with ${plural(uids.length, 'member')}`, bad > 0);
      state.selected.clear();
      await reloadSome(uids);
      return true;
    },
  });
}

async function saveRoles(next, msg) {
  try { await store.setRoles(next); roles = next; toast(msg); return true; } catch (err) {
    toast(/permission/i.test(String(err?.code ?? err?.message)) ? 'Firebase refused: are the admin rules live?' : `Couldn’t save: ${err?.message ?? err}`, true);
    return false;
  }
}

function adminMembersModal(adminUid) {
  const a = roles.admins?.[adminUid];
  if (!a) return;
  const people = [
    ...(store.user.uid !== adminUid ? [{ uid: store.user.uid, email: store.user.email, self: true }] : []),
    ...members.filter((m) => m.uid !== adminUid),
  ];
  modal(`<h2>${esc(a.name)}’s members</h2><p>Tick who ${esc(a.name)} looks after. A member has one coach, so ticking someone moves them from their current coach.</p>${pickList(people, a.members ?? [])}`, {
    label: 'Save',
    run: async (form) => {
      const picked = [...form.querySelectorAll('input[name=pick]:checked')].map((x) => x.value);
      const before = new Set(a.members ?? []);
      const admins = {};
      for (const [uid, x] of Object.entries(roles.admins ?? {})) admins[uid] = { ...x, members: uid === adminUid ? picked : (x.members ?? []).filter((id) => !picked.includes(id)) };
      if (!(await saveRoles({ ...roles, admins }, `${a.name}: ${plural(picked.length, 'member')}`))) return false;
      const coach = { uid: adminUid, name: a.name };
      await Promise.allSettled([...picked.map((id) => store.setCoach(id, coach)), ...[...before].filter((id) => !picked.includes(id)).map((id) => store.setCoach(id, null))]);
      for (const m of members) { if (picked.includes(m.uid)) m.coach = coach; else if (before.has(m.uid)) m.coach = null; }
      render();
      return true;
    },
  });
}

function pickPersonModal(title, text, exclude, onPick) {
  const people = members.filter((m) => !exclude.includes(m.uid));
  modal(`<h2>${esc(title)}</h2><p>${esc(text)}</p>${pickList(people, [], 'radio')}`, {
    label: 'Next',
    run: async (form) => {
      const uid = form.querySelector('input[name=pick]:checked')?.value;
      const m = members.find((x) => x.uid === uid);
      if (!m) { toast('Pick someone first', true); return false; }
      return onPick(m);
    },
  });
}

/* ---------------- CSV export ---------------- */
function exportCsv() {
  const rows = filtered();
  const head = ['Name', 'Email', ...(role === 'super' ? ['Coach'] : []), 'Opened app', 'Last workout', 'Workouts this week', 'Muscles trained this week', 'Workouts this month', 'Minutes this week', 'Weight kg', 'Weight change this week', 'Sleep avg 7d (h)', 'WHOOP recovery %'];
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = rows.map((m) => [memberName(m.email), m.email, ...(role === 'super' ? [coachOf(m) ?? ''] : []), m.lastSeen ? new Date(m.lastSeen).toISOString().slice(0, 10) : '',
    m.s?.lastWorkout ? new Date(m.s.lastWorkout).toISOString().slice(0, 10) : '', m.s?.week ?? '', m.s ? GROUPS.filter((g) => m.s.groups[g] >= TRAINED_SETS).join(' ') : '', m.s?.month ?? '', m.s?.minutesWeek ?? '', m.s?.kg ?? '', m.s?.kgChange ?? '', m.s?.sleep ?? '', m.s?.whoop ?? ''].map(q).join(','));
  const blob = new Blob([[head.map(q).join(','), ...lines].join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `life-tracker-members-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(`Exported ${plural(rows.length, 'member')}`);
}

async function reloadSome(uids) {
  await Promise.all(uids.map(async (uid) => {
    const m = members.find((x) => x.uid === uid);
    if (!m) return;
    try { m.d = await store.loadMember(uid); m.s = summarize(m, m.d); } catch { /* keep the old copy */ }
  }));
  render();
}

/* ---------------- events ---------------- */
document.addEventListener('click', async (e) => {
  const t = e.target;
  if (t.closest('#modal-root')) return;
  if (t.matches('input[data-sel]')) {
    e.stopPropagation();
    const id = t.dataset.sel;
    if (id === 'all') { const rows = filtered(); if (t.checked) rows.forEach((m) => state.selected.add(m.uid)); else rows.forEach((m) => state.selected.delete(m.uid)); } else if (t.checked) state.selected.add(id); else state.selected.delete(id);
    render();
    return;
  }
  const el = t.closest('[data-go],[data-member],[data-filter],[data-sort],[data-act]');
  if (!el) return;
  if (el.dataset.go) { go(el.dataset.go); return; }
  if (el.dataset.filter) { state.filter = el.dataset.filter; state.coach = ''; go('members'); render(); return; }
  if (el.dataset.sort) { const k = el.dataset.sort; state.sort = { key: k, dir: state.sort.key === k ? -state.sort.dir : (k === 'name' || k === 'coach' ? 1 : -1) }; render(); return; }
  if (el.dataset.member && !el.dataset.act) { go(`member=${encodeURIComponent(el.dataset.member)}`); return; }
  const act = el.dataset.act;
  const uid = el.dataset.uid;
  if (act === 'refresh') loadAll();
  else if (act === 'signout') { await store.signOut(); }
  else if (act === 'csv') exportCsv();
  else if (act === 'clear-sel') { state.selected.clear(); render(); }
  else if (act === 'bulk-note') noteModal([...state.selected]);
  else if (act === 'bulk-routine') routineModal([...state.selected]);
  else if (act === 'note-one') noteModal([uid]);
  else if (act === 'chat-focus') { document.getElementById('chat')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(() => document.querySelector('#dchat-form textarea')?.focus({ preventScroll: true }), 350); }
  else if (act === 'routine-one') routineModal([uid]);
  else if (act === 'plan-edit') planModal(uid);
  else if (act === 'rt-new') routineEditModal(uid);
  else if (act === 'rt-edit') routineEditModal(uid, el.dataset.rid);
  else if (act === 'admin-members') adminMembersModal(uid);
  else if (act === 'admin-add') {
    pickPersonModal('Make an admin', 'Pick the person. Next you choose which members they look after.', Object.keys(roles?.admins ?? {}), async (m) => {
      const ok = await saveRoles({ ...roles, admins: { ...(roles.admins ?? {}), [m.uid]: { name: memberName(m.email), email: m.email, members: [] } } }, `${memberName(m.email)} is now an admin`);
      if (ok) setTimeout(() => adminMembersModal(m.uid), 50);
      render();
      return ok;
    });
  } else if (act === 'admin-remove') {
    const a = roles.admins?.[uid];
    if (!a || !confirm(`Remove ${a.name} as admin? They stop seeing their ${plural((a.members ?? []).length, 'member')}. Their own account stays as it is.`)) return;
    const admins = { ...roles.admins }; delete admins[uid];
    if (await saveRoles({ ...roles, admins }, `${a.name} is no longer an admin`)) {
      await Promise.allSettled((a.members ?? []).map((id) => store.setCoach(id, null)));
      members.forEach((m) => { if ((a.members ?? []).includes(m.uid)) m.coach = null; });
      render();
    }
  } else if (act === 'super-add') {
    pickPersonModal('Add a super admin', 'They will see everyone and can change admins. Only pick someone you fully trust.', roles?.supers ?? [], async (m) => {
      const ok = await saveRoles({ ...roles, supers: [...new Set([...(roles.supers ?? []), m.uid])] }, `${memberName(m.email)} is now a super admin`);
      render();
      return ok;
    });
  } else if (act === 'super-remove') {
    if (!confirm('Remove this super admin?')) return;
    if (await saveRoles({ ...roles, supers: (roles.supers ?? []).filter((x) => x !== uid) }, 'Super admin removed')) render();
  }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'q') {
    state.q = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const q = document.getElementById('q'); if (q) { q.focus(); q.setSelectionRange(pos, pos); }
  }
});
document.addEventListener('change', (e) => { if (e.target.id === 'coach-filter') { state.coach = e.target.value; render(); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.getElementById('modal-root').innerHTML = ''; });

/* ---------------- start ---------------- */
(async () => {
  readHash();
  try { store = await createStore(() => {}); } catch (err) { app.innerHTML = `<div class="login"><div class="card">Couldn’t start: ${esc(err?.message ?? err)}</div></div>`; return; }
  store.watchUser((user) => { if (user) loadAll(); else { members = []; renderLogin(); } });
})();
