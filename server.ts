// Sea Grace çok oyunculu deneme sunucusu (prototype) + admin paneli v1
// Bağımlılıksız, tek dosya. Bun.serve + WebSocket.
// DİKKAT: Deneme sürümüdür, oyuncu kimlik doğrulama YOKTUR.
// Admin şifresi ADMIN_PASSWORD ortam değişkeninden okunur; tanımlı değilse
// admin paneli kapalıdır. Yasaklar/susturmalar bellektedir, sunucu yeniden
// başlayınca silinir. Gerçek sürümde hesaplar sunucuda doğrulanmalıdır.

const PORT = Number(process.env.PORT ?? 3000);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "";
const startedAt = Date.now();
const SESSION_MS = 8 * 60 * 60 * 1000; // admin oturumu: 8 saat

type Player = {
  id: string;
  name: string;
  map: string;
  x: number;
  y: number;
  heading: number; // radyan
  hp: number;
  joinedAt: number;
  exp: number;
  elp: number;
  rankPoints: number;
  rankName: string;
  rankEmblem: string;
  design: string;
  eliteClass: number;
};

// Paylaşımlı oyun durumu (bellekte; sunucu yeniden başlayınca sıfırlanır)
const chatHistory: any[] = []; // son genel sohbet mesajları
const admiralCounters = new Map<string, number>(); // harita -> ortak NPC sayacı
type AdmiralState = { map: string; name: string; hp: number; maxHp: number; x: number; y: number; big: boolean; ts: number };
const admiralStates = new Map<string, AdmiralState>(); // harita -> denizdeki amiral (ortak durum)
function admiralStatesObject() {
  const out: Record<string, AdmiralState> = {};
  for (const [map, st] of admiralStates) out[map] = st;
  return out;
}
const ADMIRAL_TARGET = 50;
type Feedback = { name: string; kind: string; text: string; ts: number };
const feedbackBox: Feedback[] = []; // hata/öneri posta kutusu (sadece admin görür)
type Score = { name: string; exp: number; elp: number; rankPoints: number; rankName: string; npcKills: number; updatedAt: number };
const scores = new Map<string, Score>(); // isim -> sıralama kaydı
const feedbackAttempts = new Map<string, number[]>();

// Rütbe: puan eşiği üst sınırı belirler; sıralamada seni geçen rütbeni alır,
// sen bir alt rütbeye düşersin (göreli sistem). Az oyuncuda da çalışır:
// tek oyuncu puanının karşılığı rütbeyi alır, aynı kademedeki ikinci oyuncu
// bir alt rütbeye iner. Eşit puanda rütbe paylaşılır.
const RANKS = [
  ["Kara Çaylağı", 0], ["Miço", 50], ["Tayfa", 150], ["Denizci", 350],
  ["Usta Denizci", 700], ["Lostromo", 1200], ["Reis", 2000], ["Kaptan", 3200],
  ["Usta Kaptan", 5000], ["Komodor", 7500], ["Filo Kaptanı", 11000],
  ["Komutan", 16000], ["Tuğamiral", 23000], ["Tümamiral", 33000],
  ["Koramiral", 47000], ["Amiral", 66000], ["Büyük Amiral", 92000],
  ["Denizler Beyi", 128000], ["Korsan Kralı", 178000], ["Yedi Denizin Hâkimi", 250000],
] as const;
function rankEmblem(index: number): string { return index >= 19 ? "☠" : "⚓"; }
function baseRankIndex(points: number): number {
  let idx = 0;
  for (let i = 0; i < RANKS.length; i++) if (points >= RANKS[i][1]) idx = i;
  return idx;
}
function leaderboardPlayers() {
  const sorted = [...scores.values()].sort((a, b) =>
    b.rankPoints - a.rankPoints || b.exp - a.exp || a.name.localeCompare(b.name, "tr"));
  let prevPoints = -1, prevIndex = RANKS.length;
  return sorted.map((p, i) => {
    const base = baseRankIndex(p.rankPoints);
    const index = p.rankPoints === prevPoints ? prevIndex : Math.max(0, Math.min(base, prevIndex - 1));
    prevPoints = p.rankPoints; prevIndex = index;
    return {
      ...p, position: i + 1, rankIndex: index,
      rankName: RANKS[index][0], rankEmblem: rankEmblem(index),
      baseRankIndex: base, baseRankName: RANKS[base][0],
    };
  });
}

type ClientData = { player: Player | null };

// ws -> oyuncu
const clients = new Map<any, ClientData>();
// İsim bazlı yasak ve susturma listeleri (bellekte)
const bannedNames = new Set<string>(); // küçük harf isim
const mutedNames = new Set<string>(); // küçük harf isim
// Admin oturumları: token -> bitiş zamanı
const adminSessions = new Map<string, number>();
// Giriş denemeleri: IP -> zaman damgaları (hız sınırı)
const loginAttempts = new Map<string, number[]>();

const nameKey = (name: string) => name.trim().toLocaleLowerCase("tr-TR");

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  const v = typeof n === "number" && Number.isFinite(n) ? n : fallback;
  return Math.min(max, Math.max(min, v));
}

function cleanName(v: unknown): string {
  const s = typeof v === "string" ? v.trim().slice(0, 24) : "";
  return s || "Kaptan";
}

function cleanMap(v: unknown): string {
  const s = typeof v === "string" ? v.trim().slice(0, 8) : "";
  return /^[0-9]+\.[0-9]+$/.test(s) ? s : "1.1";
}

function cleanText(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function publicPlayer(p: Player) {
  return {
    id: p.id, name: p.name, map: p.map, x: p.x, y: p.y, heading: p.heading, hp: p.hp,
    exp: p.exp, elp: p.elp, rankPoints: p.rankPoints, rankName: p.rankName,
    rankEmblem: p.rankEmblem, design: p.design, eliteClass: p.eliteClass,
  };
}

function applyProfile(player: Player, msg: any) {
  if (msg.exp !== undefined) player.exp = clamp(msg.exp, 0, 1e12, player.exp);
  if (msg.elp !== undefined) player.elp = clamp(msg.elp, 0, 1e12, player.elp);
  if (msg.rankPoints !== undefined) player.rankPoints = clamp(msg.rankPoints, 0, 1e12, player.rankPoints);
  if (msg.rankName !== undefined) player.rankName = cleanText(msg.rankName, 40);
  if (msg.rankEmblem !== undefined) player.rankEmblem = cleanText(msg.rankEmblem, 8);
  if (msg.design !== undefined) player.design = cleanText(msg.design, 40);
  if (msg.eliteClass !== undefined) player.eliteClass = Math.round(clamp(msg.eliteClass, 0, 10, player.eliteClass));
}

function countersObject() {
  const out: Record<string, number> = {};
  for (const [map, count] of admiralCounters) out[map] = count;
  return out;
}

function playersOnMap(map: string, exceptId?: string): Player[] {
  const out: Player[] = [];
  for (const { player } of clients.values()) {
    if (player && player.map === map && player.id !== exceptId) out.push(player);
  }
  return out;
}

function send(ws: any, msg: unknown) {
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    // bağlantı kopmuş olabilir, sessizce geç
  }
}

// Aynı haritadaki diğer oyunculara yayınla
function broadcastToMap(map: string, msg: unknown, exceptId?: string) {
  for (const [ws, { player }] of clients) {
    if (player && player.map === map && player.id !== exceptId) send(ws, msg);
  }
}

// Bağlı tüm oyunculara yayınla
function broadcastAll(msg: unknown) {
  for (const [ws, { player }] of clients) {
    if (player) send(ws, msg);
  }
}

function applyState(player: Player, msg: any) {
  player.x = clamp(msg.x, -100, 2000, player.x);
  player.y = clamp(msg.y, -100, 2000, player.y);
  player.heading = clamp(msg.heading, -Math.PI * 4, Math.PI * 4, player.heading);
  player.hp = clamp(msg.hp, 0, 1_000_000, player.hp);
}

// ---------- Admin yardımcıları ----------

async function sha256(s: string): Promise<Uint8Array> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return new Uint8Array(buf);
}

// Zamanlama saldırılarına karşı sabit süreli şifre karşılaştırması
async function passwordMatches(given: string): Promise<boolean> {
  if (!ADMIN_PASSWORD) return false;
  const [a, b] = await Promise.all([sha256(given), sha256(ADMIN_PASSWORD)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function clientIp(req: Request, server: any): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  try {
    return server.requestIP(req)?.address ?? "bilinmiyor";
  } catch {
    return "bilinmiyor";
  }
}

// Dakikada en fazla 5 giriş denemesi (IP başına)
function loginRateLimited(ip: string): boolean {
  const now = Date.now();
  const list = (loginAttempts.get(ip) ?? []).filter((t) => now - t < 60_000);
  loginAttempts.set(ip, list);
  return list.length >= 5;
}

function recordLoginAttempt(ip: string) {
  const list = loginAttempts.get(ip) ?? [];
  list.push(Date.now());
  loginAttempts.set(ip, list);
}

function parseCookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = req.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function adminToken(req: Request): string | null {
  const token = parseCookies(req)["sg_admin"];
  if (!token) return null;
  const exp = adminSessions.get(token);
  if (!exp || exp < Date.now()) {
    adminSessions.delete(token);
    return null;
  }
  return token;
}

function isAdmin(req: Request): boolean {
  return Boolean(ADMIN_PASSWORD) && adminToken(req) !== null;
}

function sessionCookie(req: Request, token: string, maxAgeSec: number): string {
  const proto = req.headers.get("x-forwarded-proto") ?? new URL(req.url).protocol.replace(":", "");
  const secure = proto === "https" ? "; Secure" : "";
  return `sg_admin=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/admin; Max-Age=${maxAgeSec}${secure}`;
}

// Aynı köken kontrolü (CSRF'e karşı ek önlem)
function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(req.url).host;
  } catch {
    return false;
  }
}

function findClientById(id: string): { ws: any; player: Player } | null {
  for (const [ws, { player }] of clients) {
    if (player && player.id === id) return { ws, player };
  }
  return null;
}

function kickPlayer(id: string, reason: string): boolean {
  const found = findClientById(id);
  if (!found) return false;
  send(found.ws, { type: "kicked", reason, text: reason });
  try {
    found.ws.close(4001, reason.slice(0, 100));
  } catch {}
  console.log(`[admin] atıldı: ${found.player.name}`);
  return true;
}

function adminState() {
  const now = Date.now();
  const players = [];
  for (const { player } of clients.values()) {
    if (!player) continue;
    players.push({
      id: player.id,
      name: player.name,
      map: player.map,
      hp: Math.round(player.hp),
      connectedSeconds: Math.round((now - player.joinedAt) / 1000),
      muted: mutedNames.has(nameKey(player.name)),
    });
  }
  players.sort((a, b) => a.name.localeCompare(b.name, "tr"));
  return {
    ok: true,
    feedback: [...feedbackBox].reverse(),
    admiralCounters: countersObject(),
    players,
    totalPlayers: players.length,
    banned: [...bannedNames].sort(),
    uptimeSeconds: Math.round((now - startedAt) / 1000),
  };
}

const ADMIN_HTML = `<!doctype html>
<html lang="tr"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Sea Grace — Admin</title>
<style>
  body{margin:0;font-family:system-ui,sans-serif;background:#06232e;color:#eaf6f8;font-size:14px}
  main{max-width:760px;margin:0 auto;padding:18px 14px}
  h1{font-size:18px;margin:0 0 4px} .alt{opacity:.75;font-size:12px;margin-bottom:14px}
  .kutu{background:#0a3242;border:1px solid #17485c;border-radius:10px;padding:12px;margin-bottom:12px}
  input,button{padding:7px 10px;border-radius:7px;border:1px solid #2b5a6b;background:#0e4256;color:inherit;font-size:14px}
  button{cursor:pointer;background:#14708c;border-color:#14708c;font-weight:600}
  button.sade{background:#0e4256;border-color:#2b5a6b;font-weight:400}
  button.tehlike{background:#8c2b2b;border-color:#8c2b2b}
  table{width:100%;border-collapse:collapse} th,td{text-align:left;padding:6px 4px;border-bottom:1px solid #17485c;font-size:13px}
  .satir{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  .satir input{flex:1;min-width:160px}
  #bilgi{min-height:18px;font-size:13px;color:#9fd8e8}
  .kucuk{font-size:12px;opacity:.75}
</style></head><body><main>
<h1>⚓ Sea Grace Admin</h1>
<div class="alt" id="ozet">Yükleniyor…</div>
<div id="bilgi"></div>
<div class="kutu"><strong>Çevrimiçi oyuncular</strong>
<table><thead><tr><th>İsim</th><th>Harita</th><th>HP</th><th>Süre</th><th></th></tr></thead>
<tbody id="oyuncular"></tbody></table>
<div class="kucuk" id="bos"></div></div>
<div class="kutu"><strong>Posta kutusu (hata / öneri)</strong>
<div id="posta" style="margin-top:8px"></div>
<div class="kucuk">Postalar sunucu belleğindedir; sunucu yeniden başlayınca silinir.</div></div>
<div class="kutu"><strong>Duyuru gönder</strong>
<div class="satir" style="margin-top:8px"><input id="duyuru" maxlength="200" placeholder="Tüm oyunculara duyuru…" />
<button id="duyuruBtn">Gönder</button></div></div>
<div class="kutu"><strong>Yasaklı isimler</strong>
<div id="yasaklar" style="margin-top:8px"></div>
<div class="kucuk">Yasaklar sunucu belleğindedir; sunucu yeniden başlayınca silinir.</div></div>
<div class="satir"><button class="sade" id="yenile">Yenile</button>
<button class="sade" id="cikis">Çıkış yap</button></div>
<script>
const bilgi=document.getElementById('bilgi');
function sure(s){if(s<60)return s+' sn';const d=Math.floor(s/60);if(d<60)return d+' dk';return Math.floor(d/60)+' sa '+(d%60)+' dk';}
async function api(yol, govde){
  const r=await fetch(yol,{method:govde?'POST':'GET',headers:{'content-type':'application/json'},body:govde?JSON.stringify(govde):undefined});
  if(r.status===401){location.reload();throw new Error('oturum bitti');}
  return r.json();
}
function dugme(yazi,sinif,fn){const b=document.createElement('button');b.textContent=yazi;if(sinif)b.className=sinif;b.onclick=fn;return b;}
async function yukle(){
  try{
    const d=await api('/admin/api/state');
    document.getElementById('ozet').textContent='Çevrimiçi: '+d.totalPlayers+' oyuncu · Sunucu çalışma süresi: '+sure(d.uptimeSeconds);
    const tb=document.getElementById('oyuncular');tb.innerHTML='';
    document.getElementById('bos').textContent=d.players.length?'':'Şu an denizde kimse yok.';
    for(const p of d.players){
      const tr=document.createElement('tr');
      for(const v of [p.name+(p.muted?' 🔇':''),p.map,p.hp,sure(p.connectedSeconds)]){
        const td=document.createElement('td');td.textContent=v;tr.appendChild(td);
      }
      const td=document.createElement('td');td.className='satir';
      td.append(
        dugme(p.muted?'Susturmayı aç':'Sustur','sade',async()=>{await api('/admin/api/mute',{id:p.id,muted:!p.muted});bilgi.textContent=p.name+(p.muted?' artık konuşabilir.':' susturuldu.');yukle();}),
        dugme('At','sade',async()=>{const sebep=prompt(p.name+' neden atılsın?','Kurallara uymadığın için denizden çıkarıldın.');if(sebep===null)return;await api('/admin/api/kick',{id:p.id,reason:sebep});bilgi.textContent=p.name+' atıldı.';yukle();}),
        dugme('Yasakla','tehlike',async()=>{if(!confirm(p.name+' yasaklansın mı? Bu isimle tekrar giremez.'))return;await api('/admin/api/ban',{id:p.id});bilgi.textContent=p.name+' yasaklandı.';yukle();})
      );
      tr.appendChild(td);tb.appendChild(tr);
    }
    const posta=document.getElementById('posta');posta.innerHTML='';
    if(!d.feedback||!d.feedback.length)posta.innerHTML='<span class="kucuk">Henüz posta yok.</span>';
    for(const f of (d.feedback||[])){
      const div=document.createElement('div');div.style.marginBottom='8px';
      const bas=document.createElement('div');
      bas.textContent=(f.kind==='oneri'?'💡 Öneri':'🐞 Hata')+' · '+f.name+' · '+new Date(f.ts).toLocaleString('tr-TR');
      bas.style.fontWeight='600';bas.style.fontSize='13px';
      const govde=document.createElement('div');govde.textContent=f.text;govde.style.fontSize='13px';
      div.append(bas,govde);posta.appendChild(div);
    }
    const y=document.getElementById('yasaklar');y.innerHTML='';
    if(!d.banned.length)y.innerHTML='<span class="kucuk">Yasaklı isim yok.</span>';
    for(const isim of d.banned){
      const s=document.createElement('span');s.className='satir';s.style.marginBottom='6px';
      const t=document.createElement('span');t.textContent=isim;
      s.append(t,dugme('Yasağı kaldır','sade',async()=>{await api('/admin/api/unban',{name:isim});bilgi.textContent=isim+' yasağı kaldırıldı.';yukle();}));
      y.appendChild(s);
    }
  }catch(e){/* oturum bittiyse sayfa yenilenir */}
}
document.getElementById('duyuruBtn').onclick=async()=>{
  const kutu=document.getElementById('duyuru');const text=kutu.value.trim();if(!text)return;
  await api('/admin/api/announce',{text});kutu.value='';bilgi.textContent='Duyuru gönderildi.';
};
document.getElementById('yenile').onclick=yukle;
document.getElementById('cikis').onclick=async()=>{await api('/admin/logout',{});location.reload();};
yukle();setInterval(yukle,5000);
</script></main></body></html>`;

function loginHtml(message = ""): string {
  return `<!doctype html>
<html lang="tr"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Sea Grace — Admin Girişi</title>
<style>
  body{margin:0;font-family:system-ui,sans-serif;background:#06232e;color:#eaf6f8}
  main{max-width:340px;margin:12vh auto;padding:20px;background:#0a3242;border:1px solid #17485c;border-radius:12px}
  h1{font-size:18px;margin:0 0 14px} input,button{width:100%;box-sizing:border-box;padding:9px 10px;border-radius:8px;border:1px solid #2b5a6b;background:#0e4256;color:inherit;font-size:14px;margin-bottom:10px}
  button{cursor:pointer;background:#14708c;border-color:#14708c;font-weight:600}
  .uyari{color:#ffb4a2;font-size:13px;min-height:18px}
</style></head><body><main>
<h1>⚓ Sea Grace Admin</h1>
<div class="uyari" id="uyari">${message}</div>
<input id="sifre" type="password" placeholder="Admin şifresi" autocomplete="current-password" />
<button id="gir">Giriş yap</button>
<script>
async function gir(){
  const r=await fetch('/admin/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:document.getElementById('sifre').value})});
  if(r.ok){location.reload();return;}
  const d=await r.json().catch(()=>({}));
  document.getElementById('uyari').textContent=d.error||'Giriş başarısız.';
}
document.getElementById('gir').onclick=gir;
document.getElementById('sifre').addEventListener('keydown',e=>{if(e.key==='Enter')gir();});
</script></main></body></html>`;
}

const htmlHeaders = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };

async function handleAdmin(req: Request, url: URL, server: any): Promise<Response> {
  if (!ADMIN_PASSWORD) {
    return new Response(
      loginHtml("Admin paneli kapalı: sunucuda ADMIN_PASSWORD tanımlı değil."),
      { status: 503, headers: htmlHeaders },
    );
  }

  if (url.pathname === "/admin" && req.method === "GET") {
    return new Response(isAdmin(req) ? ADMIN_HTML : loginHtml(), { headers: htmlHeaders });
  }

  if (url.pathname === "/admin/login" && req.method === "POST") {
    if (!sameOrigin(req)) return Response.json({ error: "Geçersiz istek." }, { status: 403 });
    const ip = clientIp(req, server);
    if (loginRateLimited(ip)) {
      return Response.json({ error: "Çok fazla deneme. Bir dakika bekleyip tekrar dene." }, { status: 429 });
    }
    recordLoginAttempt(ip);
    let body: any = {};
    try {
      body = await req.json();
    } catch {}
    const given = typeof body.password === "string" ? body.password : "";
    if (!(await passwordMatches(given))) {
      return Response.json({ error: "Şifre yanlış." }, { status: 401 });
    }
    loginAttempts.delete(ip);
    const token = crypto.randomUUID() + crypto.randomUUID();
    adminSessions.set(token, Date.now() + SESSION_MS);
    console.log("[admin] giriş yapıldı");
    return Response.json(
      { ok: true },
      { headers: { "set-cookie": sessionCookie(req, token, SESSION_MS / 1000) } },
    );
  }

  // Bundan sonrası giriş ister
  if (!isAdmin(req)) return Response.json({ error: "Giriş gerekli." }, { status: 401 });
  if (req.method === "POST" && !sameOrigin(req)) {
    return Response.json({ error: "Geçersiz istek." }, { status: 403 });
  }

  if (url.pathname === "/admin/logout" && req.method === "POST") {
    const token = adminToken(req);
    if (token) adminSessions.delete(token);
    return Response.json({ ok: true }, { headers: { "set-cookie": sessionCookie(req, "", 0) } });
  }

  if (url.pathname === "/admin/api/state" && req.method === "GET") {
    return Response.json(adminState(), { headers: { "cache-control": "no-store" } });
  }

  let body: any = {};
  if (req.method === "POST") {
    try {
      body = await req.json();
    } catch {}
  }

  if (url.pathname === "/admin/api/kick" && req.method === "POST") {
    const reason =
      typeof body.reason === "string" && body.reason.trim()
        ? body.reason.trim().slice(0, 200)
        : "Denizden çıkarıldın.";
    const ok = typeof body.id === "string" && kickPlayer(body.id, reason);
    return Response.json({ ok }, { status: ok ? 200 : 404 });
  }

  if (url.pathname === "/admin/api/mute" && req.method === "POST") {
    const found = typeof body.id === "string" ? findClientById(body.id) : null;
    if (!found) return Response.json({ ok: false }, { status: 404 });
    const muted = body.muted !== false;
    if (muted) mutedNames.add(nameKey(found.player.name));
    else mutedNames.delete(nameKey(found.player.name));
    send(found.ws, {
      type: "muted",
      muted,
      text: muted ? "Sohbette susturuldun." : "Susturman kaldırıldı, tekrar konuşabilirsin.",
    });
    console.log(`[admin] ${muted ? "susturuldu" : "susturması açıldı"}: ${found.player.name}`);
    return Response.json({ ok: true, muted });
  }

  if (url.pathname === "/admin/api/ban" && req.method === "POST") {
    const found = typeof body.id === "string" ? findClientById(body.id) : null;
    const name = found ? found.player.name : cleanName(body.name);
    bannedNames.add(nameKey(name));
    if (found) kickPlayer(found.player.id, "Bu isim yasaklandı; denize bu isimle giremezsin.");
    console.log(`[admin] yasaklandı: ${name}`);
    return Response.json({ ok: true, banned: name });
  }

  if (url.pathname === "/admin/api/unban" && req.method === "POST") {
    const name = typeof body.name === "string" ? body.name : "";
    const removed = bannedNames.delete(nameKey(name));
    if (removed) console.log(`[admin] yasağı kaldırıldı: ${name}`);
    return Response.json({ ok: removed });
  }

  if (url.pathname === "/admin/api/announce" && req.method === "POST") {
    const text = typeof body.text === "string" ? body.text.trim().slice(0, 200) : "";
    if (!text) return Response.json({ ok: false, error: "Duyuru boş olamaz." }, { status: 400 });
    broadcastAll({ type: "announcement", text, ts: Date.now() });
    broadcastAll({ type: "chat", name: "⚓ Duyuru", text, ts: Date.now() });
    console.log("[admin] duyuru gönderildi");
    return Response.json({ ok: true });
  }

  return new Response("Bulunamadı", { status: 404 });
}

// ---------- Sunucu ----------

const server = Bun.serve<ClientData>({
  port: PORT,
  async fetch(req, server) {
    const url = new URL(req.url);

    if (url.pathname === "/health") {
      let players = 0;
      for (const { player } of clients.values()) if (player) players++;
      return Response.json({
        ok: true,
        service: "sea-grace-multiplayer-prototype",
        players,
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      });
    }

    if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) {
      return handleAdmin(req, url, server);
    }

    if (url.pathname.startsWith("/api/")) {
      const cors = {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type",
      };
      if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

      if (url.pathname === "/api/feedback" && req.method === "POST") {
        const ip = clientIp(req, server);
        const now = Date.now();
        const list = (feedbackAttempts.get(ip) ?? []).filter((t) => now - t < 60_000);
        if (list.length >= 10) return Response.json({ ok: false, error: "Çok fazla posta. Biraz bekle." }, { status: 429, headers: cors });
        list.push(now);
        feedbackAttempts.set(ip, list);
        let body: any = {};
        try { body = await req.json(); } catch {}
        const text = cleanText(body.text, 1000);
        if (!text) return Response.json({ ok: false, error: "Posta boş olamaz." }, { status: 400, headers: cors });
        feedbackBox.push({
          name: cleanName(body.name),
          kind: body.kind === "oneri" ? "oneri" : "hata",
          text,
          ts: now,
        });
        if (feedbackBox.length > 200) feedbackBox.splice(0, feedbackBox.length - 200);
        console.log("[posta] yeni geri bildirim alındı");
        return Response.json({ ok: true }, { headers: cors });
      }

      if (url.pathname === "/api/score" && req.method === "POST") {
        let body: any = {};
        try { body = await req.json(); } catch {}
        const name = cleanName(body.name);
        const exp = clamp(body.exp, 0, 1e12, 0);
        const elp = clamp(body.elp, 0, 1e12, 0);
        const npcKills = Math.round(clamp(body.npcKills, 0, 1e9, 0));
        // Puan sunucuda aynı formülle hesaplanır: (EXP+ELP)/100 + kesim x 5
        const rankPoints = Math.floor((exp + elp) / 100) + npcKills * 5;
        scores.set(nameKey(name), {
          name, exp, elp, rankPoints,
          rankName: RANKS[baseRankIndex(rankPoints)][0],
          npcKills, updatedAt: Date.now(),
        });
        const players = leaderboardPlayers();
        const me = players.find((p) => nameKey(p.name) === nameKey(name)) ?? null;
        return Response.json({ ok: true, player: me, players }, { headers: cors });
      }

      if (url.pathname === "/api/leaderboard" && req.method === "GET") {
        return Response.json(
          { ok: true, players: leaderboardPlayers() },
          { headers: { ...cors, "cache-control": "no-store" } },
        );
      }

      return Response.json({ ok: false, error: "Bulunamadı" }, { status: 404, headers: cors });
    }

    if (url.pathname === "/ws") {
      const ok = server.upgrade(req, { data: { player: null } });
      if (ok) return undefined;
      return new Response("WebSocket yükseltmesi başarısız", { status: 400 });
    }

    if (url.pathname === "/" || url.pathname === "/demo.html") {
      const file = Bun.file(new URL("./demo.html", import.meta.url));
      if (await file.exists()) {
        return new Response(file, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      return new Response("Sea Grace çok oyunculu deneme sunucusu çalışıyor. /health ve /ws kullanılabilir.", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    return new Response("Bulunamadı", { status: 404 });
  },

  websocket: {
    open(ws) {
      clients.set(ws, ws.data);
    },

    message(ws, raw) {
      let msg: any;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== "string") return;

      const data = clients.get(ws) ?? ws.data;

      if (msg.type === "join") {
        const name = cleanName(msg.name);
        if (bannedNames.has(nameKey(name))) {
          send(ws, {
            type: "banned",
            text: "Bu isim yasaklandı; denize bu isimle giremezsin.",
          });
          try {
            ws.close(4003, "Bu isim yasaklandı");
          } catch {}
          console.log(`[ban] yasaklı isim girmeye çalıştı: ${name}`);
          return;
        }
        const player: Player = {
          id: crypto.randomUUID(),
          name,
          map: cleanMap(msg.map),
          x: clamp(msg.x, -100, 2000, 520),
          y: clamp(msg.y, -100, 2000, 360),
          heading: clamp(msg.heading, -Math.PI * 4, Math.PI * 4, 0),
          hp: clamp(msg.hp, 0, 1_000_000, 10000),
          joinedAt: Date.now(),
          exp: 0, elp: 0, rankPoints: 0, rankName: "", rankEmblem: "", design: "", eliteClass: 0,
        };
        applyProfile(player, msg);
        data.player = player;
        clients.set(ws, data);

        // Katılana: kendi kimliği + aynı haritadakiler
        send(ws, {
          type: "welcome",
          id: player.id,
          player: publicPlayer(player),
          players: playersOnMap(player.map, player.id).map(publicPlayer),
          chatHistory,
          admiralCounters: countersObject(),
          admiralStates: admiralStatesObject(),
          admiralTarget: ADMIRAL_TARGET,
        });
        // Diğerlerine: yeni oyuncu geldi
        broadcastToMap(player.map, { type: "player_joined", player: publicPlayer(player) }, player.id);
        console.log(`[join] ${player.name} harita=${player.map} toplam=${clients.size}`);
        return;
      }

      const player = data.player;
      if (!player) return; // önce join gerekli

      if (msg.type === "move") {
        const newMap = msg.map !== undefined ? cleanMap(msg.map) : player.map;
        applyState(player, msg);
        applyProfile(player, msg);

        if (newMap !== player.map) {
          const oldMap = player.map;
          player.map = newMap;
          broadcastToMap(oldMap, { type: "player_left", id: player.id, name: player.name }, player.id);
          send(ws, {
            type: "welcome",
            id: player.id,
            player: publicPlayer(player),
            players: playersOnMap(player.map, player.id).map(publicPlayer),
            chatHistory,
            admiralCounters: countersObject(),
            admiralStates: admiralStatesObject(),
            admiralTarget: ADMIRAL_TARGET,
          });
          broadcastToMap(player.map, { type: "player_joined", player: publicPlayer(player) }, player.id);
        } else {
          broadcastToMap(player.map, { type: "player_moved", player: publicPlayer(player) }, player.id);
        }
        return;
      }

      if (msg.type === "chat") {
        const text = typeof msg.text === "string" ? msg.text.trim().slice(0, 200) : "";
        if (!text) return;
        if (mutedNames.has(nameKey(player.name))) {
          send(ws, { type: "muted", muted: true, text: "Sohbette susturuldun; mesajın gönderilmedi." });
          return;
        }
        const out = { type: "chat", id: player.id, name: player.name, map: player.map, text, ts: Date.now() };
        chatHistory.push(out);
        if (chatHistory.length > 50) chatHistory.splice(0, chatHistory.length - 50);
        broadcastAll(out); // genel sohbet: tüm haritalardaki herkes + gönderene yankı
        return;
      }

      if (msg.type === "npc_kill") {
        const map = cleanMap(msg.map ?? player.map);
        if (admiralStates.has(map)) return; // amiral denizdeyken sayaç ilerlemez
        const count = (admiralCounters.get(map) ?? 0) + 1;
        if (count >= ADMIRAL_TARGET) {
          admiralCounters.set(map, 0);
          const st: AdmiralState = { map, name: "Amiral", hp: 1, maxHp: 1, x: 520, y: 360, big: false, ts: Date.now() };
          admiralStates.set(map, st);
          broadcastToMap(map, { type: "admiral_spawn", map, admiral: st, ts: Date.now() });
          broadcastAll({ type: "admiral_state", map, admiral: st });
          broadcastAll({ type: "admiral_counter", map, count: 0, target: ADMIRAL_TARGET });
          console.log(`[amiral] harita=${map} amiral çıktı`);
        } else {
          admiralCounters.set(map, count);
          broadcastAll({ type: "admiral_counter", map, count, target: ADMIRAL_TARGET });
        }
        return;
      }

      // Amiral can/konum senkronu: hasar veren istemci bildirir, herkes görür.
      // Sonradan haritaya gelen oyuncu welcome.admiralStates ile aynı amirali görür.
      if (msg.type === "admiral_hit") {
        const map = cleanMap(msg.map ?? player.map);
        const hp = clamp(msg.hp, 0, 1e12, 0);
        const st: AdmiralState = {
          map,
          name: cleanText(msg.name, 40) || "Amiral",
          hp,
          maxHp: Math.max(hp, clamp(msg.maxHp, 1, 1e12, hp || 1)),
          x: clamp(msg.x, -100, 2000, 520),
          y: clamp(msg.y, -100, 2000, 360),
          big: msg.big === true,
          ts: Date.now(),
        };
        if (hp <= 0) {
          admiralStates.delete(map);
          admiralCounters.set(map, 0);
          broadcastAll({ type: "admiral_state", map, admiral: null });
          broadcastAll({ type: "admiral_counter", map, count: 0, target: ADMIRAL_TARGET });
        } else {
          admiralStates.set(map, st);
          broadcastAll({ type: "admiral_state", map, admiral: st });
        }
        return;
      }

      if (msg.type === "admiral_dead") {
        const map = cleanMap(msg.map ?? player.map);
        admiralStates.delete(map);
        admiralCounters.set(map, 0);
        broadcastAll({ type: "admiral_state", map, admiral: null });
        broadcastAll({ type: "admiral_counter", map, count: 0, target: ADMIRAL_TARGET });
        console.log(`[amiral] harita=${map} amiral kesildi, sayaç sıfırlandı`);
        return;
      }

      if (msg.type === "ping") {
        send(ws, { type: "pong", ts: Date.now() });
      }
    },

    close(ws) {
      const data = clients.get(ws);
      clients.delete(ws);
      const player = data?.player;
      if (player) {
        broadcastToMap(player.map, { type: "player_left", id: player.id, name: player.name }, player.id);
        console.log(`[left] ${player.name} harita=${player.map} toplam=${clients.size}`);
      }
    },
  },
});

console.log(`Sea Grace çok oyunculu deneme sunucusu: http://localhost:${server.port}  (ws: /ws, sağlık: /health, admin: /admin${ADMIN_PASSWORD ? "" : " [kapalı: ADMIN_PASSWORD yok]"})`);
