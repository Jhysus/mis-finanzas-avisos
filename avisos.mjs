// Manda los avisos de Mis finanzas aunque la app esté cerrada.
// Lo corre GitHub Actions cada cierto tiempo (.github/workflows/avisos.yml).
// Cada usuario y cada espacio compartido guarda en Firestore su lista de avisos de los próximos
// 60 días (documento items/pushq, lo calcula la app). Aquí se mandan los que caen entre la
// corrida anterior y ahora (más AHEAD_MIN minutos), a los dispositivos registrados (items push_*).
import admin from 'firebase-admin';
import nodemailer from 'nodemailer';

const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
if (!sa.private_key) { console.log('Todavía no está el secreto FIREBASE_SERVICE_ACCOUNT: no se manda nada.'); process.exit(0); }
admin.initializeApp({ credential: admin.credential.cert(sa) });
const db = admin.firestore(), fcm = admin.messaging();

const now = Date.now(), ahead = (+process.env.AHEAD_MIN || 15) * 60e3;
const metaRef = db.doc('meta/avisos');
const meta = (await metaRef.get()).data() || {};
const from = Math.max(meta.until || 0, now - 3 * 3600e3), until = now + ahead;
console.log('Ventana', new Date(from).toISOString(), '→', new Date(until).toISOString());

// correo (opcional): sale desde el Gmail de la dueña de la app con una contraseña de aplicación
const mailer = process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD
  ? nodemailer.createTransport({ service: 'gmail', auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD.replace(/\s+/g, '') } })
  : null;
const mailPref = new Map(), mailQueue = new Map();
async function mailOf(uid) {
  if (!mailer) return null;
  if (!mailPref.has(uid)) {
    const d = (await db.collection('users').doc(uid).collection('items').doc('mailpref').get()).data();
    let to = null;
    if (d && d.on) { to = d.email || null; if (!to) { try { to = (await admin.auth().getUser(uid)).email || null; } catch (e) {} } }
    mailPref.set(uid, to);
  }
  return mailPref.get(uid);
}
async function queueMail(uids, list) {
  for (const uid of uids) {
    const to = await mailOf(uid);
    if (!to) continue;
    const q = mailQueue.get(to) || new Map();
    for (const a of list) q.set(a.k, a);
    mailQueue.set(to, q);
  }
}
const escH = s => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const APP = 'https://my-finance-principalproject.netlify.app/#calendario';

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
  await queueMail([u.id], list);
}
// espacios compartidos: a todos sus miembros
for (const sp of (await db.collection('spaces').get()).docs) {
  const list = due((await sp.ref.collection('items').doc('pushq').get()).data());
  if (!list.length) continue;
  const tks = (await Promise.all((sp.data().members || []).map(tokens))).flat();
  for (const a of list) await send(tks, a);
  await queueMail(sp.data().members || [], list.map(a => ({ ...a, title: a.title + ' · ' + (sp.data().name || 'compartido') })));
}

let mails = 0;
for (const [to, q] of mailQueue) {
  const list = [...q.values()].sort((x, y) => x.at - y.at);
  const subject = list.length === 1 ? '🔔 ' + list[0].title + ' · ' + list[0].body : '🔔 Tienes ' + list.length + ' avisos de Mis finanzas';
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:520px;color:#0f172a">
<h2 style="margin:0 0 12px">Mis finanzas</h2>
${list.map(a => `<div style="padding:12px 14px;border:1px solid #e4e7ec;border-radius:12px;margin-bottom:8px"><b style="font-size:16px">${escH(a.title)}</b><br><span style="color:#667085">${escH(a.body)}</span></div>`).join('')}
<p><a href="${APP}" style="display:inline-block;background:#2f6bff;color:#fff;text-decoration:none;padding:10px 16px;border-radius:10px;font-weight:600">Abrir el calendario</a></p>
<p style="color:#98a2b3;font-size:12px">Te llega porque activaste los avisos por correo en Mis finanzas (Calendario → Avisos). Puedes quitarlos ahí mismo.</p></div>`;
  const text = list.map(a => a.title + ': ' + a.body).join('\n') + '\n\n' + APP;
  try { await mailer.sendMail({ from: { name: 'Mis finanzas', address: process.env.GMAIL_USER }, to, subject, text, html }); mails++; }
  catch (e) { console.error('No se pudo mandar un correo:', e.message); }
}

await metaRef.set({ until, ran: now }, { merge: true });
console.log(`Listo: ${sent} avisos enviados, ${failed} fallidos, ${mails} correos` + (mailer ? '' : ' (correo sin configurar)'));
process.exit(0);
