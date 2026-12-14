# Slides

Alla slides i Peters egna Google Slides-presentationer på ett ställe: https://slides.parnes.com

- **Översikt:** rutnät med en bild av varje slide, storleksreglage, förstoring med text, anteckningar och alla versioner.
- **Språk:** gissas per slide (svenska, engelska, övrigt, okänt) och kan rättas för hand; rättelsen ligger kvar vid nästa synk.
- **Sök:** i titel, text, talaranteckningar och presentationens namn (SQLite FTS5, ordbörjan, med eller utan å, ä, ö), och filtrera på startår och slutår (året presentationen skapades i Drive).
- **Statistik** (`#statistik`): presentationer och slides per år, en graf över när presentationerna skapades, månad, veckodag och tid på dygnet, vanligaste orden i rubrikerna och lite kuriosa.
- **Nästan lika slides** visas en gång, den nyaste först, med antal versioner. Två slides räknas som lika när texten nästan är densamma, eller när bilden nästan är densamma och orden stämmer.
- **Kopiera:** som bild (PNG till urklipp), redigerbart via "Öppna i Slides" och Ctrl+C/Ctrl+V, eller via korgen som skapar en ny presentation i Drive med valda slides som helsidesbilder och en länk till källan i anteckningarna.
- **MCP:** Claude och ChatGPT kan söka, visa slides och skapa presentationer av valda slides (adress `https://slides.parnes.com/api/mcp`, inloggning med OAuth som i lb3).

Alla presentationer som Peter själv äger läses, hur gamla de än är. `SYNC_YEARS=3` i `/etc/slides.env` begränsar till dem som ändrats de senaste tre åren. PowerPoint-filer tas inte med.

Första synken av flera hundra presentationer tar timmar. Varje presentation sparas så fort den är läst och syns direkt i sökningen; nästan lika slides grupperas efter var 25:e presentation och när synken är klar. Startas tjänsten om fortsätter synken med dem som är kvar, och nattens synk hoppas över medan en synk redan pågår. Bilderna i `/var/lib/slides/images` växer i takt med antalet slides, så se till att det finns diskutrymme.

## Så fungerar det

`server/` är en Node 24-tjänst utan ramverk, som lb3:s katalogtjänst. Varje natt kl. 03 (`SYNC_HOUR`, svensk tid) och när någon trycker på "Synka nu":

1. Drive listar presentationerna. Bara de vars Drive-version ändrats läses om; borttagna försvinner ur indexet.
2. Slides API ger text och anteckningar per slide.
3. Presentationen exporteras som PDF och `pdftoppm` gör en bild per sida. Skippade slides och presentationer över Drives exportgräns på 10 MB hämtas i stället som miniatyrer per slide.
4. Bilderna sparas som WebP i två storlekar, med en dHash för att hitta nästan lika bilder.

Allt ligger i `/var/lib/slides`: `slides.sqlite`, `images/` och `backups/` (en kopia av databasen per natt, sju sparas). Slides och bilder kan alltid läsas om från Drive; kopian finns för språkrättelser, passkeys och MCP-kopplingar.

Webbgränssnittet (`src/`) är React, Vite och Tailwind och byggs till statiska filer i DocumentRoot. Allt under `/api` går via Apache till tjänsten och kräver inloggning, utom inloggningen, OAuth för MCP och de engångsadresser som Google hämtar bilder från när korgen skapar en presentation.

## Lokal utveckling

```sh
npm ci && npm --prefix server ci
npm test                 # serverns tester, med en låtsas-Google
npm run typecheck && npm run build
```

För att köra mot riktiga Drive lokalt: skapa `server/.env` med `PUBLIC_ORIGIN=http://localhost:5173`, `COOKIE_SECURE=false`, `ADMIN_PASSWORD_HASH` (från `echo 'lösenord' | npm --prefix server run password`) och Google-raderna nedan. Starta `npm --prefix server start` och `npm run dev`.

## Google-anslutning

Görs en gång.

1. I [Google Cloud Console](https://console.cloud.google.com/): skapa ett projekt (eller använd lb3:s), aktivera **Google Drive API** och **Google Slides API**.
2. OAuth-samtyckesskärm: typ External, lägg till ditt konto som testanvändare och sätt sedan publiceringsstatus till **In production**. I testläge slutar refresh-token att fungera efter 7 dagar. Appen behöver inte granskas av Google för eget bruk; du får en varning om overifierad app vid inloggningen.
3. Skapa en OAuth-klient av typen **Desktop app**.
4. Kör på servern (eller på datorn med `ssh -L 8765:127.0.0.1:8765 server`):

   ```sh
   cd /home/parnes/work/slides
   GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... node server/google-auth.mjs
   ```

   Öppna adressen, logga in och godkänn. Lägg de tre raderna som skrivs ut i `/etc/slides.env` och kör `sudo systemctl restart slides`. Första synken startar direkt.
5. Kontroll: `sudo node --env-file=/etc/slides.env server/google-auth.mjs --check` listar presentationerna som kommer att läsas.

Behörigheter: läsa Drive (`drive.readonly`) och skapa och ändra presentationer (`presentations`, för korgen).

## Installation på servern

Samma mönster som lb3 (`server/deploy/install.sh`): tester och bygge som `parnes`, inget från repot körs som root, tjänsten i `/opt/slides` som användaren `slides`, systemd-enheten `slides`, miljöfil `/etc/slides.env`, proxyfil `/etc/apache2/slides-proxy.conf` som inkluderas från vhosten, intern port 3106.

Före första installationen:

1. DNS för slides.parnes.com pekar på servern.
2. `sudo install -d -m 755 /local/1/httpd/slides.parnes.com` och en vhost för slides.parnes.com med den som DocumentRoot.
3. `sudo certbot --apache -d slides.parnes.com`
4. `sudo apt install poppler-utils`

Sedan:

```sh
cd /home/parnes/work/slides && git pull
sudo ./server/deploy/install.sh --check   # bara kontroller
sudo ./server/deploy/install.sh           # frågar efter lösenord första gången
```

Scriptet hittar vhosten själv (den fil i `sites-enabled` med `ServerName slides.parnes.com` och SSL); ange annars `APACHE_VHOST=...`. `--reset-password` byter lösenord och loggar ut alla. Logga sedan in och lägg till en passkey under ⚙︎.

Felsökning: `sudo journalctl -u slides -f` visar synken presentation för presentation ("Läser …", "Klar med … på 12 s", "Kunde inte läsa …", och "Google 403 …: väntar 20 s" när en kvot hos Google tar slut). Synkstatus på en gång: `sudo journalctl -u slides --since today --no-pager | grep -E 'Synk|Kunde inte'`. Föregående versioner ligger i `/opt/slides/app.previous.*`, konfiguration före varje installation i `/var/backups/slides/install-*`.

## MCP-koppling

I Claude: Inställningar → Kopplingar → Lägg till anpassad koppling → `https://slides.parnes.com/api/mcp`. Du skickas till slides.parnes.com för att logga in och godkänna. Kopplingar syns och kan tas bort under ⚙︎. Verktyg: `search_slides`, `list_presentations`, `get_slide`, `slide_versions`, `set_slide_language`, `create_presentation`, `sync_status`, `start_sync`.
