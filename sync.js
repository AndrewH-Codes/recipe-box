// Recipe box sign-in and sync (Firebase). Loaded only when firebase-config.js has settings.
// While signed in, recipes live in the person's account and this device keeps a copy that works offline.
const V = '13.4.0';
const cfg = window.RECIPE_BOX_FIREBASE;
const App = window.RecipeApp;

if (cfg && App) start().catch(err => {
  console.error('Sync failed to start', err);
  App.syncUnavailable('Sign-in couldn’t start: ' + (err?.code || err?.message || err) + '. Your recipes on this device still work.');
});

async function start() {
  const [{ initializeApp }, A, F] = await Promise.all([
    import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`),
    import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`),
    import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`)
  ]);
  const app = initializeApp(cfg);
  const auth = A.getAuth(app);
  let db;
  try { db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }); }
  catch { db = F.initializeFirestore(app, { localCache: F.memoryLocalCache() }); }

  const MIRROR = 'rb-sync-uid';
  const getMirror = () => { try { return localStorage.getItem(MIRROR); } catch { return null; } };
  const setMirror = v => { try { v ? localStorage.setItem(MIRROR, v) : localStorage.removeItem(MIRROR); } catch {} };

  let user = null, unsub = null;
  const col = uid => F.collection(db, 'users', uid, 'recipes');
  const clean = r => ({
    name: String(r.name || '').slice(0, 200),
    ingredients: (r.ingredients || []).map(String).slice(0, 200),
    steps: (r.steps || []).map(String).slice(0, 200),
    serves: String(r.serves || ''), prep: String(r.prep || ''), cook: String(r.cook || ''),
    notes: String(r.notes || '').slice(0, 10000),
    created: Number(r.created) || Date.now(), updated: Number(r.updated) || Date.now()
  });

  const msg = e => ({
    'auth/invalid-credential': 'That email or password is wrong.',
    'auth/wrong-password': 'That password is wrong.',
    'auth/user-not-found': 'No account uses that email.',
    'auth/email-already-in-use': 'An account already uses that email. Try signing in instead.',
    'auth/weak-password': 'Choose a password of at least 6 characters.',
    'auth/invalid-email': 'That email address doesn’t look right.',
    'auth/missing-password': 'Enter your password.',
    'auth/too-many-requests': 'Too many tries. Wait a few minutes and try again.',
    'auth/network-request-failed': 'No internet connection. Try again when you’re online.',
    'auth/unauthorized-domain': 'This website isn’t set up for sign-in yet. The app’s owner needs to add it in Firebase.',
    'auth/operation-not-allowed': 'This way of signing in isn’t turned on yet. The app’s owner needs to enable it in Firebase.',
    'auth/account-exists-with-different-credential': 'This email already has an account that uses a different way of signing in.',
    'auth/requires-recent-login': 'For your safety, please confirm it’s you first.'
  }[e?.code] || e?.message || 'Something went wrong. Please try again.');

  // First sign-in on a device: add any recipes saved here before signing in, keeping the newer copy of each.
  async function mergeLocal(uid) {
    const local = App.getLocal();
    if (!local.length) return;
    const snap = await F.getDocs(col(uid));
    const cloud = new Map(snap.docs.map(d => [d.id, d.data()]));
    const batch = F.writeBatch(db);
    let n = 0;
    for (const r of local) {
      const c = cloud.get(r.id);
      if (!c || (Number(c.updated) || 0) < (Number(r.updated) || 0)) { batch.set(F.doc(col(uid), r.id), clean(r)); n++; }
    }
    if (n) await batch.commit();
  }

  function watch(uid) {
    unsub?.();
    unsub = F.onSnapshot(col(uid), { includeMetadataChanges: true }, snap => {
      App.replaceAll(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      const s = snap.metadata.hasPendingWrites ? (navigator.onLine ? 'saving' : 'offline')
        : (snap.metadata.fromCache && !navigator.onLine ? 'offline' : 'synced');
      App.setSyncStatus(s);
    }, err => {
      console.error(err);
      App.setSyncStatus('error', err?.code === 'permission-denied' ? 'Your account’s recipes couldn’t be opened. Sign out and back in.' : 'Syncing stopped. Reload the app to try again.');
    });
  }

  A.onAuthStateChanged(auth, async u => {
    user = u;
    if (!u) { unsub?.(); unsub = null; App.setUser(null); return; }
    App.setUser({ name: u.displayName || '', email: u.email || '', google: u.providerData.some(p => p.providerId === 'google.com') });
    App.setSyncStatus('saving');
    const mirror = getMirror();
    try {
      if (mirror && mirror !== u.uid) await App.clearLocal(); // another person's copy: never mix it in
      else if (mirror !== u.uid) await mergeLocal(u.uid);
      setMirror(u.uid);
    } catch (err) { console.error(err); }
    watch(u.uid);
  });

  // Finish a Google sign-in that went through a full-page redirect.
  A.getRedirectResult(auth).catch(err => App.authError(msg(err)));

  const google = new A.GoogleAuthProvider();
  google.setCustomParameters({ prompt: 'select_account' });

  window.RecipeSync = {
    async signInGoogle() {
      try { await A.signInWithPopup(auth, google); }
      catch (err) {
        if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/web-storage-unsupported'].includes(err?.code)) return A.signInWithRedirect(auth, google);
        if (['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(err?.code)) return;
        throw new Error(msg(err));
      }
    },
    async signInEmail(email, pw) { try { await A.signInWithEmailAndPassword(auth, email, pw); } catch (e) { throw new Error(msg(e)); } },
    async signUpEmail(email, pw) { try { await A.createUserWithEmailAndPassword(auth, email, pw); } catch (e) { throw new Error(msg(e)); } },
    async resetPassword(email) { try { await A.sendPasswordResetEmail(auth, email); } catch (e) { throw new Error(msg(e)); } },
    async signOut() {
      unsub?.(); unsub = null;
      await A.signOut(auth);
      setMirror(null);
      await App.clearLocal();
      try { await F.terminate(db); await F.clearIndexedDbPersistence(db); } catch {}
      App.restart('Signed out. Your recipes are safe in your account. Sign in again to see them.');
    },
    put(r) { if (user) F.setDoc(F.doc(col(user.uid), r.id), clean(r)).catch(err => App.setSyncStatus('error', 'A change couldn’t be saved to your account: ' + msg(err))); },
    del(id) { if (user) F.deleteDoc(F.doc(col(user.uid), id)).catch(err => App.setSyncStatus('error', 'A delete couldn’t be saved to your account: ' + msg(err))); },
    // Deletes every recipe in the account, then the account itself.
    async deleteAccount({ password, keepCopy }) {
      if (!user) return;
      const u = user;
      const isGoogle = u.providerData.some(p => p.providerId === 'google.com');
      // Confirm it's really them before deleting anything, so a half-finished delete can't happen.
      try {
        if (isGoogle) await A.reauthenticateWithPopup(u, google);
        else await A.reauthenticateWithCredential(u, A.EmailAuthProvider.credential(u.email, password || ''));
      } catch (e) {
        if (['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(e?.code)) throw new Error('Deleting was cancelled.');
        throw new Error(msg(e));
      }
      unsub?.(); unsub = null;
      const keep = keepCopy ? App.getLocal() : null;
      const snap = await F.getDocsFromServer(col(u.uid));
      for (let i = 0; i < snap.docs.length; i += 400) {
        const b = F.writeBatch(db);
        snap.docs.slice(i, i + 400).forEach(d => b.delete(d.ref));
        await b.commit();
      }
      await A.deleteUser(u);
      setMirror(null);
      try { await F.terminate(db); await F.clearIndexedDbPersistence(db); } catch {}
      await App.clearLocal();
      if (keep) await App.restoreLocal(keep);
      App.restart(keep ? 'Your account and its online recipes are deleted. A copy of your recipes stays on this device only.'
        : 'Your account and all of its recipes are deleted.');
    }
  };
  App.syncReady();
}
