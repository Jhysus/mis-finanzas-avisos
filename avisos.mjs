// Manda los avisos de Mis finanzas aunque la app esté cerrada.
// Lo corre GitHub Actions cada cierto tiempo (.github/workflows/avisos.yml).
// Cada usuario y cada espacio compartido guarda en Firestore su lista de avisos de los próximos
// 60 días (documento items/pushq, lo calcula la app). Aquí se mandan los que caen entre la
// corrida anterior y ahora (más AHEAD_MIN minutos), a los dispositivos registrados (items push_*).
import admin from 'firebase-admin';

const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
if (!sa.private_key) { console.log('Todavía no está el secreto FIREBASE_SERVICE_ACCOUNT: no se manda nada.'); process.exit(0); }
admin.initializeApp({ credential: admin.credential.cert(sa) });
const db = admin.firestore(), fcm = admin.messaging();

const now = Date.now(), ahead = (+process.env.AHEAD_MIN || 15) * 60e3;
const metaRef = db.doc('meta/avisos');
const meta = (await metaRef.get()).data() || {};
const from = Math.max(meta.until || 0, now - 3 * 3600e3), until = now + ahead;
console.log('Ventana', new Date(from).toISOString(), '→', new Date(until).toISOString());

const tokCache = new Map();
async function tokens(uid) {
  if (!tokCache.has(uid)) {
    const s = await db.collection('users').doc(uid).collection('items').where('kind', '==', 'push').get();
    tokCache.set(uid, s.docs.map(d => ({ ref: d.ref, token: d.data().token })).filter(t => t.token));
  }
  return tokCache.get(uid);
}
const due = q => ((q && q.list) || []).filter(a => a.at > from && a.at <= until);

let sent = 0, failed = 0;
async function send(tks, a) {
  if (!tks.length) return;
  const r = await fcm.sendEachForMulticast({
    tokens: tks.map(t => t.token),
    data: { title: String(a.title || 'Mis finanzas'), body: String(a.body || ''), tag: String(a.k || ''), url: './#calendario' },
    webpush: { headers: { Urgency: 'high', TTL: '3600' } }
  });
  await Promise.all(r.responses.map(async (x, i) => {
    if (x.success) { sent++; return; }
    failed++;
    const c = x.error && x.error.code;
    if (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token' || c === 'messaging/invalid-argument') {
      try { await tks[i].ref.delete(); } catch (e) {}
    }
  }));
}

// finanzas personales
for (const u of await db.collection('users').listDocuments()) {
  const list = due((await u.collection('items').doc('pushq').get()).data());
  if (!list.length) continue;
  const tks = await tokens(u.id);
  for (const a of list) await send(tks, a);
}
// espacios compartidos: a todos sus miembros
for (const sp of (await db.collection('spaces').get()).docs) {
  const list = due((await sp.ref.collection('items').doc('pushq').get()).data());
  if (!list.length) continue;
  const tks = (await Promise.all((sp.data().members || []).map(tokens))).flat();
  for (const a of list) await send(tks, a);
}

await metaRef.set({ until, ran: now }, { merge: true });
console.log(`Listo: ${sent} avisos enviados, ${failed} fallidos`);
process.exit(0);
