# Sea Grace — Çok Oyunculu Deneme Sunucusu

Bu, çok oyunculu oyunun **ilk denemesidir**: oyuncular aynı haritada birbirini görür,
konumları canlı paylaşılır ve basit sohbet çalışır. Savaş, hesaplar ve ilerleme
henüz sunucuda değildir. Ayrıca şifreyle girilen bir **admin paneli** vardır
(oyuncu listesi, atma, susturma, yasaklama, duyuru).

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

Demo sayfasında sunucu adresi değiştirilebilir. Sayfa bir sunucudan açıldıysa
(örn. Render) adres kutusu kendiliğinden `wss://<adres>/ws` olur; yerelde
`ws://localhost:3000/ws` yazılır. Elle yazmana gerek yok.
İki farklı tarayıcı sekmesi/penceresi açıp ikisinde de **Bağlan**'a basarsan
gemilerin birbirini gördüğünü izleyebilirsin. Aynı haritada (örn. `1.1`) olmalılar.

Yerelde admin panelini denemek için şifreyi ortam değişkeniyle ver:

```bash
ADMIN_PASSWORD=deneme-sifren bun run server.ts   # sonra http://localhost:3000/admin
```

## Mesajlar (JSON)

İstemci → sunucu:

- `{"type":"join","name":"Kaptan","map":"1.1","x":100,"y":120,"heading":0,"hp":10000}`
- `{"type":"move","map":"1.1","x":250,"y":260,"heading":0.7,"hp":9800}`
- `{"type":"chat","text":"Selam kaptan!"}`

Sunucu → istemci:

- `welcome` — kendi kimliğin + aynı haritadaki oyuncular
- `player_joined` / `player_moved` / `player_left`
- `chat` — aynı haritadakilere sohbet
- `announcement` — admin duyurusu (ayrıca `⚓ Duyuru` adıyla sohbete de düşer)
- `muted` — susturuldun / susturman kaldırıldı
- `kicked` — denizden çıkarıldın (sebebiyle), bağlantı kapanır
- `banned` — bu isim yasaklı, giriş reddedilir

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
   sunucu kutusu kendiliğinden dolacak; sadece **Bağlan**'a bas.

Ücretsiz planda sunucu bir süre kullanılmayınca uyur; ilk bağlantı ~1 dakika sürebilir.

## Admin paneli ⚓

Panel adresi: sunucu adresinin sonuna `/admin` ekle
(örn. `https://sea-grace-multiplayer.onrender.com/admin`).

Panelde yapabileceklerin:

- Çevrimiçi oyuncu listesi (isim, harita, HP, bağlantı süresi), toplam oyuncu
  ve sunucu çalışma süresi (5 saniyede bir kendiliğinden yenilenir)
- **At:** oyuncuyu sebeple denizden çıkarır
- **Sustur / Susturmayı aç:** oyuncunun sohbetini kapatır/açar (oyuncuya bildirilir)
- **Yasakla:** isim bazlı yasak; yasaklı isim tekrar giremez. Panelden kaldırılabilir.
- **Duyuru gönder:** tüm oyunculara duyuru gider, sohbete de `⚓ Duyuru` olarak düşer

⚠️ **Yasaklar ve susturmalar sunucu belleğindedir.** Sunucu yeniden başlayınca
(örn. yeni yayın, ücretsiz planda uykudan uyanma) silinirler. Kalıcı yasak için
ileride veritabanı gerekir.

### Render'da admin şifresi ayarlama (tek tek)

Şifre kodda değildir; Render'da ortam değişkeni olarak tanımlanır.
Tanımlı değilse panel kapalıdır ve sayfa bunu söyler.

1. [render.com](https://render.com) adresinde giriş yap.
2. **sea-grace-multiplayer** servisine tıkla.
3. Sol menüden **Environment**'a tıkla.
4. **Add Environment Variable** düğmesine bas.
5. **Key** kutusuna `ADMIN_PASSWORD` yaz.
6. **Value** kutusuna kendi seçtiğin güçlü bir şifre yaz (kimseyle paylaşma,
   sohbete de yazma).
7. **Save Changes**'e bas. Render servisi kendiliğinden yeniden başlatır.
8. Birkaç dakika sonra `https://sea-grace-multiplayer.onrender.com/admin`
   adresini aç, şifrenle giriş yap.

Giriş 8 saat açık kalır, **Çıkış yap** ile kapatabilirsin. Yanlış şifre
denemeleri sınırlıdır (dakikada en fazla 5 deneme).

## Netlify oyununa bağlama (sonraki adım — henüz yapma)

Sunucu Render'da çalışınca, Netlify'daki oyuna küçük bir bağlantı kodu eklenecek:

1. Oyun açılınca `wss://<render-adresin>/ws` adresine bağlanacak.
2. Giriş yapan oyuncu `join` mesajıyla isim + harita + konum gönderecek.
3. Gemi hareket ettikçe (saniyede ~5–10 kez) `move` gönderilecek.
4. Gelen `player_joined` / `player_moved` / `player_left` mesajlarıyla diğer
   oyuncuların gemileri denizde isimleriyle çizilecek.

Bu adım ana oyunu değiştirir; hazır olduğunda birlikte yapacağız.

## Güvenlik notu ⚠️

Bu deneme sürümünde oyuncu tarafında **kimlik doğrulama yoktur**: herkes istediği
isim ve konumla bağlanabilir (yasaklanan isim başka isimle dönebilir). Admin
paneli şifreyle korunur. Gerçek sürümde:

- Hesaplar sunucuda açılmalı ve şifreler sunucuda doğrulanmalıdır (hash'li saklanmalı).
- Konum, hız, hasar ve altın gibi değerler sunucuda hesaplanmalı/doğrulanmalıdır;
  istemcinin gönderdiğine güvenilmemelidir.
- Mesaj hızı sınırlandırılmalı (spam/hile koruması).
