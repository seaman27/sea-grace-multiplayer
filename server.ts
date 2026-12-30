// Sea Grace çok oyunculu deneme sunucusu (prototype)
// Bağımlılıksız, tek dosya. Bun.serve + WebSocket.
// DİKKAT: Deneme sürümüdür, kimlik doğrulama YOKTUR.
// Gerçek sürümde hesaplar sunucuda doğrulanmalı, konum/hasar sunucuda hesaplanmalıdır.

const PORT = Number(process.env.PORT ?? 3000);
const startedAt = Date.now();

type Player = {
  id: string;
  name: string;
  map: string;
  x: number;
  y: number;
  heading: number; // radyan
  hp: number;
};

type ClientData = { player: Player | null };

// ws -> oyuncu
const clients = new Map<any, ClientData>();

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

function publicPlayer(p: Player) {
  return { id: p.id, name: p.name, map: p.map, x: p.x, y: p.y, heading: p.heading, hp: p.hp };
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

function applyState(player: Player, msg: any) {
  player.x = clamp(msg.x, -100, 2000, player.x);
  player.y = clamp(msg.y, -100, 2000, player.y);
  player.heading = clamp(msg.heading, -Math.PI * 4, Math.PI * 4, player.heading);
  player.hp = clamp(msg.hp, 0, 1_000_000, player.hp);
}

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
        const player: Player = {
          id: crypto.randomUUID(),
          name: cleanName(msg.name),
          map: cleanMap(msg.map),
          x: clamp(msg.x, -100, 2000, 520),
          y: clamp(msg.y, -100, 2000, 360),
          heading: clamp(msg.heading, -Math.PI * 4, Math.PI * 4, 0),
          hp: clamp(msg.hp, 0, 1_000_000, 10000),
        };
        data.player = player;
        clients.set(ws, data);

        // Katılana: kendi kimliği + aynı haritadakiler
        send(ws, {
          type: "welcome",
          id: player.id,
          player: publicPlayer(player),
          players: playersOnMap(player.map, player.id).map(publicPlayer),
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

        if (newMap !== player.map) {
          const oldMap = player.map;
          player.map = newMap;
          broadcastToMap(oldMap, { type: "player_left", id: player.id, name: player.name }, player.id);
          send(ws, {
            type: "welcome",
            id: player.id,
            player: publicPlayer(player),
            players: playersOnMap(player.map, player.id).map(publicPlayer),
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
        const out = { type: "chat", id: player.id, name: player.name, map: player.map, text, ts: Date.now() };
        broadcastToMap(player.map, out, player.id);
        send(ws, out); // gönderene de yankı (kendi mesajını görsün)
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

console.log(`Sea Grace çok oyunculu deneme sunucusu: http://localhost:${server.port}  (ws: /ws, sağlık: /health)`);
