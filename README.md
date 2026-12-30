# Sea Grace — Çok Oyunculu Deneme Sunucusu

Bu, çok oyunculu oyunun **ilk denemesidir**: oyuncular aynı haritada birbirini görür,
konumları canlı paylaşılır ve basit sohbet çalışır. Savaş, hesaplar ve ilerleme
henüz sunucuda değildir.

## Dosyalar

| Dosya | Ne işe yarar |
|---|---|
| `server.ts` | Bağımlılıksız WebSocket sunucusu (Bun.serve). `PORT` ortam değişkenini kullanır. |
| `demo.html` | Küçük demo istemcisi. Denize tıklayınca gemi oraya gider, diğer oyuncular isimleriyle görünür. |
| `package.json` | Render için `start` scripti. |
| `render.yaml` | Render Blueprint ayarı (ücretsiz plan, `/health` kontrolü). |
| `test-clients.ts` | İki sahte istemciyle otomatik test. |

## Yerelde çalıştırma

```bash
bun run server.ts          # http://localhost:3000 — demo sayfası açılır
bun run test-clients.ts    # başka bir terminalde: iki sahte oyuncu testi
```

Demo sayfasında sunucu adresi değiştirilebilir (varsayılan `ws://localhost:3000/ws`).
İki farklı tarayıcı sekmesi/penceresi açıp ikisinde de **Bağlan**'a basarsan
gemilerin birbirini gördüğünü izleyebilirsin. Aynı haritada (örn. `1.1`) olmalılar.

## Mesajlar (JSON)

İstemci → sunucu:

- `{"type":"join","name":"Kaptan","map":"1.1","x":100,"y":120,"heading":0,"hp":10000}`
- `{"type":"move","map":"1.1","x":250,"y":260,"heading":0.7,"hp":9800}`
- `{"type":"chat","text":"Selam kaptan!"}`

Sunucu → istemci:

- `welcome` — kendi kimliğin + aynı haritadaki oyuncular
- `player_joined` / `player_moved` / `player_left`
- `chat` — aynı haritadakilere sohbet

Sağlık kontrolü: `GET /health` → `{"ok":true,"players":0,...}`

## Render'da ücretsiz yayınlama (adım adım)

1. Bu klasörü bir GitHub deposuna yükle (örn. `sea-grace-multiplayer` adında yeni repo;
   `server.ts`, `demo.html`, `package.json`, `render.yaml` kökte olsun).
2. [render.com](https://render.com) adresinde GitHub hesabınla giriş yap.
3. **New → Web Service** seç, depoyu bağla.
4. Ayarlar:
   - **Runtime / Language:** `Node` (Render, Bun'u bu şekilde destekler)
   - **Build Command:** `bun install`
   - **Start Command:** `bun run server.ts`
   - **Instance Type / Plan:** `Free`
5. **Create Web Service**'e bas. Birkaç dakikada `https://sea-grace-multiplayer.onrender.com`
   gibi bir adres çıkar.
6. Adresin sonuna `/health` ekleyip aç; `{"ok":true,...}` görüyorsan sunucu ayakta.
7. Demo için adresin kendisini aç (örn. `https://sea-grace-multiplayer.onrender.com/`),
   sunucu kutusuna `wss://sea-grace-multiplayer.onrender.com/ws` yazıp **Bağlan**'a bas.
   (Not: `https` sayfasından `ws://` değil **`wss://`** kullanılır.)

Ücretsiz planda sunucu bir süre kullanılmayınca uyur; ilk bağlantı ~1 dakika sürebilir.

## Netlify oyununa bağlama (sonraki adım — henüz yapma)

Sunucu Render'da çalışınca, Netlify'daki oyuna küçük bir bağlantı kodu eklenecek:

1. Oyun açılınca `wss://<render-adresin>/ws` adresine bağlanacak.
2. Giriş yapan oyuncu `join` mesajıyla isim + harita + konum gönderecek.
3. Gemi hareket ettikçe (saniyede ~5–10 kez) `move` gönderilecek.
4. Gelen `player_joined` / `player_moved` / `player_left` mesajlarıyla diğer
   oyuncuların gemileri denizde isimleriyle çizilecek.

Bu adım ana oyunu değiştirir; hazır olduğunda birlikte yapacağız.

## Güvenlik notu ⚠️

Bu deneme sürümünde **kimlik doğrulama yoktur**: herkes istediği isim ve konumla
bağlanabilir. Gerçek sürümde:

- Hesaplar sunucuda açılmalı ve şifreler sunucuda doğrulanmalıdır (hash'li saklanmalı).
- Konum, hız, hasar ve altın gibi değerler sunucuda hesaplanmalı/doğrulanmalıdır;
  istemcinin gönderdiğine güvenilmemelidir.
- Mesaj hızı sınırlandırılmalı (spam/hile koruması).
