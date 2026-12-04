// Data layer. Uses your private Firebase database when firebase-config.js is filled in,
// otherwise a local "test mode" that saves in this browser only.
import { firebaseConfig } from './firebase-config.js';

// notes: short coach notes an admin leaves for a member (shown on the member's Today).
// messages: the chat between a member and their coach ({ text, at, by, name, role: 'member' | 'coach', seen }).
const COLLECTIONS = ['workouts', 'expenses', 'water', 'goals', 'weights', 'routines', 'exercises', 'checkins', 'whoop', 'notes', 'messages'];
// What the owner can see of a member (Money stays private; the database rules enforce this too).
const MEMBER_COLLECTIONS = COLLECTIONS.filter((c) => c !== 'expenses');
const DEFAULT_SETTINGS = { budget: 20000, waterGoal: 3000, trainGoal: 45 };
const FIREBASE_VERSION = '10.12.2';

const emptyData = () => ({
  workouts: [], expenses: [], water: [], goals: [], weights: [], routines: [], exercises: [], checkins: [], whoop: [], notes: [], messages: [], coach: null, settings: { ...DEFAULT_SETTINGS },
});

// A preview running on this computer (localhost) always uses test mode,
// so trying out changes never touches the real database.
const isLocalPreview = ['localhost', '127.0.0.1'].includes(location.hostname);

export async function createStore(onChange) {
  return firebaseConfig && firebaseConfig.apiKey && !isLocalPreview ? cloudStore(onChange) : localStore(onChange);
}

/* ---------- Test mode: this browser only ---------- */

function localStore(onChange) {
  const KEY = 'life-tracker-local-v1';
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY)); } catch { /* storage blocked */ }
  const data = emptyData();
  for (const c of COLLECTIONS) data[c] = Array.isArray(saved?.[c]) ? saved[c] : [];
  data.settings = { ...DEFAULT_SETTINGS, ...(saved?.settings ?? {}) };
  data.coach = saved?.coach ?? null;

  const persist = () => {
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* storage blocked */ }
    onChange();
  };
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));

  return {
    mode: 'local',
    data,
    user: { uid: 'local', email: 'Test mode (this browser)' },
    watchUser(cb) { cb(this.user); },
    async signIn() {}, async signUp() {}, async resetPassword() {}, async signOut() {},
    async idToken() { return 'preview-token'; },
    async deleteAccount(password, before) {
      if (password !== 'preview') throw Object.assign(new Error('Wrong password'), { code: 'auth/wrong-password' });
      if (before) await before();
      try { localStorage.removeItem(KEY); } catch { /* storage blocked */ }
      setTimeout(() => location.reload(), 300);
    },
    async add(col, obj) { data[col].push({ id: newId(), ...obj }); persist(); },
    async set(col, id, obj) { data[col] = data[col].filter((x) => x.id !== id); data[col].push({ id, ...obj }); persist(); },
    async update(col, id, patch) { const it = data[col].find((x) => x.id === id); if (it) Object.assign(it, patch); persist(); },
    async remove(col, id) { data[col] = data[col].filter((x) => x.id !== id); persist(); },
    async saveSettings(patch) { Object.assign(data.settings, patch); persist(); },
    // Members console in the preview: sample members saved under lt-demo-members (never real people).
    async listMembers() {
      const demo = demoMembers();
      if (!demo.length) throw Object.assign(new Error('Not the owner'), { code: 'permission-denied' });
      const list = demo.map(({ uid, email, lastSeen, coach }) => ({ uid, email, lastSeen, coach: coach ?? null }));
      if (demoAs() === 'admin') {
        const ids = demoRoles().admins?.local?.members ?? [];
        const mine = list.filter((m) => ids.includes(m.uid));
        mine.scope = 'assigned';
        return mine;
      }
      list.scope = 'all';
      return list;
    },
    async getRoles() { return demoRoles(); },
    async setRoles(roles) { localStorage.setItem('lt-demo-roles', JSON.stringify(roles)); },
    async setCoach(id, coach) {
      if (id === 'local') { data.coach = coach ?? null; saved = { ...(saved ?? {}), coach: data.coach }; persist(); return; }
      const all = demoMembers();
      const m = all.find((x) => x.uid === id);
      if (!m) throw new Error('Member not found');
      if (coach) m.coach = coach; else delete m.coach;
      localStorage.setItem('lt-demo-members', JSON.stringify(all));
    },
    async memberWrite(id, op, col, docId, obj) {
      const all = demoMembers();
      const m = all.find((x) => x.uid === id);
      if (!m) throw new Error('Member not found');
      m.data = m.data ?? {};
      const list = (m.data[col] ?? []).filter((x) => x.id !== docId);
      if (op === 'set') list.push({ id: docId, ...obj });
      if (op === 'update') { const old = (m.data[col] ?? []).find((x) => x.id === docId); if (old) list.push({ ...old, ...obj }); }
      m.data[col] = list;
      localStorage.setItem('lt-demo-members', JSON.stringify(all));
    },
    async memberSettings(id, patch) {
      const all = demoMembers();
      const m = all.find((x) => x.uid === id);
      if (!m) throw new Error('Member not found');
      m.data = m.data ?? {};
      m.data.settings = { ...(m.data.settings ?? {}), ...patch };
      localStorage.setItem('lt-demo-members', JSON.stringify(all));
    },
    async loadMemberCol(id, col) {
      const m = demoMembers().find((x) => x.uid === id);
      return Array.isArray(m?.data?.[col]) ? m.data[col] : [];
    },
    watchMemberCol(id, col, cb) {
      let last = '';
      const tick = () => { const m = demoMembers().find((x) => x.uid === id); const list = Array.isArray(m?.data?.[col]) ? m.data[col] : []; const j = JSON.stringify(list); if (j !== last) { last = j; cb(list); } };
      tick();
      const t = setInterval(tick, 1000);
      return () => clearInterval(t);
    },
    async loadMember(id) {
      const m = demoMembers().find((x) => x.uid === id);
      const out = emptyData();
      for (const c of MEMBER_COLLECTIONS) out[c] = Array.isArray(m?.data?.[c]) ? m.data[c] : [];
      out.settings = { ...DEFAULT_SETTINGS, ...(m?.data?.settings ?? {}) };
      return out;
    },
  };
}

function demoRoles() { try { const r = JSON.parse(localStorage.getItem('lt-demo-roles')); return r && typeof r === 'object' ? r : {}; } catch { return {}; } }
function demoAs() { try { return localStorage.getItem('lt-demo-as') === 'admin' ? 'admin' : 'super'; } catch { return 'super'; } }

function demoMembers() {
  try { const d = JSON.parse(localStorage.getItem('lt-demo-members')); return Array.isArray(d) ? d : []; } catch { return []; }
}

/* ---------- Cloud mode: your private Firebase database ---------- */

async function cloudStore(onChange) {
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
  const [{ initializeApp }, A, F] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-auth.js`),
    import(`${base}/firebase-firestore.js`),
  ]);

  const app = initializeApp(firebaseConfig);
  // Email/password only: skip the Google popup helper so no extra scripts load.
  const auth = A.initializeAuth(app, {
    persistence: [A.indexedDBLocalPersistence, A.browserLocalPersistence],
  });
  let db;
  try {
    // Keeps a copy on the phone, so the app works offline and syncs later.
    db = F.initializeFirestore(app, { localCache: F.persistentLocalCache() });
  } catch {
    db = F.getFirestore(app);
  }

  const data = emptyData();
  let unsubscribers = [];
  let uid = null;

  const userDoc = () => F.doc(db, 'users', uid);
  const col = (name) => F.collection(db, 'users', uid, name);

  const store = {
    mode: 'cloud',
    data,
    user: null,

    watchUser(cb) {
      A.onAuthStateChanged(auth, (user) => {
        unsubscribers.forEach((u) => u());
        unsubscribers = [];
        Object.assign(data, emptyData());
        store.user = user;
        uid = user?.uid ?? null;

        if (user) {
          // Lets the owner's Members console list this account and show when it was last used.
          F.setDoc(userDoc(), { profile: { email: user.email ?? '', lastSeen: Date.now() } }, { merge: true }).catch(() => {});
          for (const name of COLLECTIONS) {
            unsubscribers.push(F.onSnapshot(col(name), (snap) => {
              data[name] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
              onChange();
            }, (err) => { console.error(name, err); window.dispatchEvent(new CustomEvent('lt-problem', { detail: { where: `Syncing ${name}`, err } })); }));
          }
          unsubscribers.push(F.onSnapshot(userDoc(), (snap) => {
            data.settings = { ...DEFAULT_SETTINGS, ...(snap.data()?.settings ?? {}) };
            data.coach = snap.data()?.coach ?? null;
            onChange();
          }, (err) => { console.error('settings', err); window.dispatchEvent(new CustomEvent('lt-problem', { detail: { where: 'Syncing settings', err } })); }));
        }
        cb(user);
      });
    },

    signIn: (email, password) => A.signInWithEmailAndPassword(auth, email, password),
    signUp: (email, password) => A.createUserWithEmailAndPassword(auth, email, password),
    resetPassword: (email) => A.sendPasswordResetEmail(auth, email),
    signOut: () => A.signOut(auth),
    // Deletes the signed-in account: checks the password, runs `before` (e.g. unlink WHOOP), removes all data, then the login.
    async deleteAccount(password, before) {
      const u = auth.currentUser;
      if (!u) throw new Error('Not signed in');
      await A.reauthenticateWithCredential(u, A.EmailAuthProvider.credential(u.email, password));
      if (before) await before();
      const me = u.uid;
      for (const name of COLLECTIONS) {
        const snap = await F.getDocs(F.collection(db, 'users', me, name));
        for (let k = 0; k < snap.docs.length; k += 400) {
          const batch = F.writeBatch(db);
          snap.docs.slice(k, k + 400).forEach((d) => batch.delete(d.ref));
          await batch.commit();
        }
      }
      await F.deleteDoc(F.doc(db, 'users', me));
      await A.deleteUser(u);
    },
    // Proves to the WHOOP helper which member is asking.
    idToken: () => auth.currentUser?.getIdToken() ?? Promise.reject(new Error('Not signed in')),

    add: (name, obj) => F.addDoc(col(name), obj),
    // Save under an id chosen by the app (works offline, so the id is known straight away).
    set: (name, id, obj) => F.setDoc(F.doc(db, 'users', uid, name, id), obj),
    update: (name, id, patch) => F.updateDoc(F.doc(db, 'users', uid, name, id), patch),
    remove: (name, id) => F.deleteDoc(F.doc(db, 'users', uid, name, id)),
    saveSettings: (patch) => F.setDoc(userDoc(), { settings: patch }, { merge: true }),

    // Members console (owner only). The database rules refuse these for everyone else.
    async listMembers() {
      const row = (d) => ({ uid: d.id, email: d.data()?.profile?.email ?? '', lastSeen: d.data()?.profile?.lastSeen ?? 0, coach: d.data()?.coach ?? null });
      try {
        // Super admin: the rules let them list every member.
        const snap = await F.getDocs(F.collection(db, 'users'));
        const list = snap.docs.filter((d) => d.id !== uid).map(row);
        list.scope = 'all';
        return list;
      } catch (err) {
        // Admin: only the members the super admin assigned to them (access/roles).
        const roles = await store.getRoles().catch(() => null);
        const mine = roles?.admins?.[uid];
        if (!mine) throw err;
        const docs = await Promise.all((mine.members ?? []).map((id) => F.getDoc(F.doc(db, 'users', id)).catch(() => null)));
        const list = docs.filter((d) => d?.exists()).map(row);
        list.scope = 'assigned';
        return list;
      }
    },
    // Who manages whom: { supers: [uid], admins: { adminUid: { name, email, members: [uid] } } }. Super admins write it.
    async getRoles() {
      const snap = await F.getDoc(F.doc(db, 'access', 'roles'));
      return snap.exists() ? snap.data() : {};
    },
    setRoles: (roles) => F.setDoc(F.doc(db, 'access', 'roles'), roles),
    // The coach a member sees in Settings ({ uid, name }), or none.
    setCoach: (id, coach) => F.setDoc(F.doc(db, 'users', id), { coach: coach ?? F.deleteField() }, { merge: true }),
    // Admins can change a member's Plan (routines, settings.plan) and leave coach notes. Rules allow nothing else.
    memberWrite(id, op, col, docId, obj) {
      const ref = F.doc(db, 'users', id, col, docId);
      if (op === 'set') return F.setDoc(ref, obj);
      if (op === 'update') return F.updateDoc(ref, obj);
      return F.deleteDoc(ref);
    },
    memberSettings: (id, patch) => F.setDoc(F.doc(db, 'users', id), { settings: patch }, { merge: true }),
    // Live copy of one collection of a member (the chat). Returns a function that stops it.
    watchMemberCol(id, col, cb, onErr) {
      return F.onSnapshot(F.collection(db, 'users', id, col), (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), (err) => { console.error(col, err); onErr?.(err); });
    },
    // One collection of a member (e.g. their notes), for cheap refreshes.
    async loadMemberCol(id, col) {
      const snap = await F.getDocs(F.collection(db, 'users', id, col));
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    },
    async loadMember(id) {
      const out = emptyData();
      await Promise.all(MEMBER_COLLECTIONS.map(async (c) => {
        const snap = await F.getDocs(F.collection(db, 'users', id, c));
        out[c] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      }));
      const u = await F.getDoc(F.doc(db, 'users', id));
      out.settings = { ...DEFAULT_SETTINGS, ...(u.data()?.settings ?? {}) };
      return out;
    },
  };
  return store;
}
