#!/usr/bin/env bash
set -Eeuo pipefail

# Installs slides.parnes.com the same way lb3 is installed: the Node service under /opt as its own
# user, systemd, an Apache proxy included from the site's HTTPS vhost, and the built web app copied
# into DocumentRoot. Nothing from the repository runs as root.

REPO_DIR="${REPO_DIR:-/home/parnes/work/slides}"
NODE_BIN="${NODE_BIN:-/usr/local/bin/node}"
NPM_BIN="${NPM_BIN:-/usr/local/bin/npm}"
PDFTOPPM_BIN="${PDFTOPPM_BIN:-/usr/bin/pdftoppm}"
BUILD_USER="${BUILD_USER:-parnes}"
PUBLIC_ORIGIN="${PUBLIC_ORIGIN:-https://slides.parnes.com}"
PORT="${PORT:-3106}"
APACHE_VHOST="${APACHE_VHOST:-}"
DOCUMENT_ROOT="${DOCUMENT_ROOT:-/local/1/httpd/slides.parnes.com}"
INSTALL_ROOT="${INSTALL_ROOT:-/opt/slides}"
ENV_FILE="${ENV_FILE:-/etc/slides.env}"
UNIT_FILE="${UNIT_FILE:-/etc/systemd/system/slides.service}"
PROXY_FILE="${PROXY_FILE:-/etc/apache2/slides-proxy.conf}"
SERVICE_USER="${SERVICE_USER:-slides}"
SERVICE_GROUP="${SERVICE_GROUP:-slides}"
DATA_DIR=/var/lib/slides
CHECK_ONLY=false
RESET_PASSWORD=false
SKIP_FRONTEND=false

usage() {
  cat <<'USAGE'
Installerar slides.parnes.com: tjänsten, Apache-proxyn och webbgränssnittet.

Användning:
  sudo ./server/deploy/install.sh [--check] [--reset-password] [--skip-frontend]

Standardvärden:
  repo             /home/parnes/work/slides
  Node             /usr/local/bin/node (version 24)
  publik adress    https://slides.parnes.com
  Apache-vhost     den fil i /etc/apache2/sites-enabled/ som har ServerName slides.parnes.com
                   och SSL (skapad av certbot)
  DocumentRoot     /local/1/httpd/slides.parnes.com
  intern port      3106
  data             /var/lib/slides (databas, bilder, nattliga kopior)

Före första installationen:
  1. DNS för slides.parnes.com pekar på servern.
  2. En vhost med DocumentRoot ovan finns, och certbot --apache har lagt till HTTPS.
  3. sudo apt install poppler-utils

Alla värden kan ändras med miljövariablerna högst upp i scriptet.
Exempel: APACHE_VHOST=/etc/apache2/sites-enabled/020-slides-le-ssl.conf sudo -E ./server/deploy/install.sh
USAGE
}

while (($#)); do
  case "$1" in
    --check) CHECK_ONLY=true ;;
    --reset-password) RESET_PASSWORD=true ;;
    --skip-frontend) SKIP_FRONTEND=true ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Okänt argument: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

die() { echo "FEL: $*" >&2; exit 1; }
info() { echo "==> $*"; }
need_file() { [[ -f "$1" ]] || die "Filen saknas: $1"; }
need_command() { command -v "$1" >/dev/null 2>&1 || die "Kommandot saknas: $1"; }

find_vhost() {
  local file
  for file in /etc/apache2/sites-enabled/*.conf; do
    [[ -f "$file" ]] || continue
    grep -Eq "^[[:space:]]*ServerName[[:space:]]+${PUBLIC_HOST//./\\.}([[:space:]]|$)" "$file" || continue
    grep -Eq '^[[:space:]]*SSLEngine[[:space:]]+on|<VirtualHost[^>]*:443>' "$file" || continue
    echo "$file"
    return 0
  done
  return 1
}

validate() {
  [[ "$REPO_DIR" == /* && "$REPO_DIR" != "/" ]] || die "REPO_DIR måste vara en absolut, avgränsad sökväg."
  [[ "$DOCUMENT_ROOT" == /* && "$DOCUMENT_ROOT" != "/" ]] || die "DOCUMENT_ROOT måste vara en absolut, avgränsad sökväg."
  [[ "$INSTALL_ROOT" == /* && "$INSTALL_ROOT" != "/" ]] || die "INSTALL_ROOT måste vara en absolut, avgränsad sökväg."
  [[ "$PROXY_FILE" == /etc/apache2/* ]] || die "PROXY_FILE måste ligga i /etc/apache2/."
  [[ "$PUBLIC_ORIGIN" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "PUBLIC_ORIGIN måste vara ett exakt HTTPS-origin utan avslutande snedstreck."
  PUBLIC_HOST="${PUBLIC_ORIGIN#https://}"
  PUBLIC_HOST="${PUBLIC_HOST%%:*}"
  PUBLIC_HOST="${PUBLIC_HOST,,}"
  [[ "$PORT" =~ ^[0-9]+$ ]] && ((PORT >= 1024 && PORT <= 65535)) || die "PORT måste vara 1024–65535."
  need_file "$REPO_DIR/package-lock.json"
  need_file "$REPO_DIR/server/index.mjs"
  need_file "$REPO_DIR/server/package-lock.json"
  if [[ -z "$APACHE_VHOST" ]]; then
    APACHE_VHOST="$(find_vhost)" || die "Hittar ingen HTTPS-vhost för $PUBLIC_HOST i /etc/apache2/sites-enabled/. Kontrollera DNS, skapa vhosten med DocumentRoot $DOCUMENT_ROOT och kör sudo certbot --apache -d $PUBLIC_HOST. Ange annars APACHE_VHOST=..."
  fi
  [[ "$APACHE_VHOST" == /etc/apache2/sites-enabled/* ]] || die "APACHE_VHOST måste ligga i /etc/apache2/sites-enabled/."
  need_file "$APACHE_VHOST"
  grep -Eq "^[[:space:]]*ServerName[[:space:]]+${PUBLIC_HOST//./\\.}([[:space:]]|$)" "$APACHE_VHOST" || die "Vhosten är inte $PUBLIC_HOST: $APACHE_VHOST"
  grep -Fq "DocumentRoot $DOCUMENT_ROOT" "$APACHE_VHOST" || die "Vhostens DocumentRoot är inte $DOCUMENT_ROOT. Ändra vhosten eller ange DOCUMENT_ROOT=..."
  # certbot enables the vhost as a symlink into sites-available. Change the file it points to, so the
  # link stays a link, and never take a mode from the link itself (links are always 777).
  VHOST_FILE="$(readlink -f "$APACHE_VHOST")"
  [[ "$VHOST_FILE" == /etc/apache2/* && -f "$VHOST_FILE" ]] || die "Vhosten pekar utanför /etc/apache2: $APACHE_VHOST -> $VHOST_FILE"
  [[ -d "$DOCUMENT_ROOT" ]] || die "DocumentRoot saknas: $DOCUMENT_ROOT (sudo install -d -m 755 $DOCUMENT_ROOT)"
  # The published site must be a directory of its own that only root writes to, as for lb3.
  local docroot_real repo_real
  docroot_real="$(realpath -e "$DOCUMENT_ROOT")"
  repo_real="$(realpath -m "$REPO_DIR")"
  if [[ "$docroot_real" == "$repo_real" || "$docroot_real" == "$repo_real"/* ]]; then
    die "DocumentRoot ($DOCUMENT_ROOT) ligger i repot. Gör den till en egen katalog utanför repot."
  fi
  [[ -x "$NODE_BIN" ]] || die "Node är inte körbar: $NODE_BIN"
  [[ -x "$NPM_BIN" ]] || die "npm är inte körbar: $NPM_BIN"
  [[ -x "$PDFTOPPM_BIN" ]] || die "pdftoppm saknas: $PDFTOPPM_BIN (sudo apt install poppler-utils)"
  id "$BUILD_USER" >/dev/null 2>&1 || die "Bygganvändaren finns inte: $BUILD_USER"
  local major
  major="$($NODE_BIN -p 'process.versions.node.split(".")[0]')"
  [[ "$major" == "24" ]] || die "Node 24 krävs; hittade $($NODE_BIN --version)."
  for c in apache2ctl a2enmod curl runuser tar awk journalctl systemctl ss getent; do need_command "$c"; done
  if ! systemctl is-active --quiet slides 2>/dev/null \
    && ss -H -ltn | awk '{ print $4 }' | grep -Eq "(^|[.:])$PORT$"; then
    die "Port $PORT används redan av en annan tjänst. Välj en annan med PORT=..."
  fi
}

read_existing_hash() {
  [[ -f "$ENV_FILE" ]] || return 1
  local line
  line="$(grep -E '^ADMIN_PASSWORD_HASH=' "$ENV_FILE" | tail -n 1 || true)"
  [[ "$line" =~ ^ADMIN_PASSWORD_HASH=([a-f0-9]{32}:[a-f0-9]{128})$ ]] || return 1
  printf '%s' "${BASH_REMATCH[1]}"
}

create_hash() {
  [[ -t 0 ]] || die "Första installationen eller --reset-password kräver en interaktiv terminal."
  local password password_again hash
  read -r -s -p 'Nytt lösenord för slides (minst 12 tecken): ' password
  printf '\n' >&2
  read -r -s -p 'Upprepa lösenordet: ' password_again
  printf '\n' >&2
  [[ "$password" == "$password_again" ]] || { unset password password_again; die "Lösenorden skiljer sig."; }
  ((${#password} >= 12)) || { unset password password_again; die "Lösenordet måste ha minst 12 tecken."; }
  # Made here, not by server/password.mjs: nothing from the repository may run as root.
  hash="$(printf '%s' "$password" | (cd / && env -i "$NODE_BIN" --input-type=module -e '
    import { randomBytes, scryptSync } from "node:crypto";
    const parts = [];
    for await (const part of process.stdin) parts.push(part);
    const input = Buffer.concat(parts).toString("utf8");
    const salt = randomBytes(16).toString("hex");
    console.log(salt + ":" + scryptSync(input, salt, 64).toString("hex"));
  '))"
  unset password password_again
  [[ "$hash" =~ ^[a-f0-9]{32}:[a-f0-9]{128}$ ]] || die "Kunde inte skapa lösenordshash."
  printf '%s' "$hash"
}

write_service_files() {
  local admin_hash="$1" env_tmp unit_tmp proxy_tmp
  env_tmp="$(mktemp /etc/slides.env.XXXXXX)"
  unit_tmp="$(mktemp /etc/systemd/system/slides.service.XXXXXX)"
  proxy_tmp="$(mktemp /etc/apache2/slides-proxy.conf.XXXXXX)"

  cat >"$env_tmp" <<ENV
PORT=$PORT
PUBLIC_ORIGIN=$PUBLIC_ORIGIN
ADMIN_PASSWORD_HASH=$admin_hash
DB_PATH=$DATA_DIR/slides.sqlite
IMAGE_DIR=$DATA_DIR/images
PDFTOPPM=$PDFTOPPM_BIN
COOKIE_SECURE=true
ENV
  # Every other setting (Google, SYNC_YEARS, SYNC_HOUR, ADMIN_USERNAME) is kept as it is.
  if [[ -f "$ENV_FILE" ]]; then
    awk '/^[A-Za-z_][A-Za-z0-9_]*=/ && !/^(PORT|PUBLIC_ORIGIN|ADMIN_PASSWORD_HASH|DB_PATH|IMAGE_DIR|PDFTOPPM|COOKIE_SECURE)=/ { print }' "$ENV_FILE" >>"$env_tmp"
  fi
  chmod 600 "$env_tmp"
  chown root:root "$env_tmp"

  cat >"$unit_tmp" <<UNIT
[Unit]
Description=Slides: index of Peter's Google Slides
After=network.target

[Service]
Type=simple
User=$SERVICE_USER
Group=$SERVICE_GROUP
WorkingDirectory=$INSTALL_ROOT/app/server
EnvironmentFile=$ENV_FILE
ExecStart=$NODE_BIN --disable-warning=ExperimentalWarning $INSTALL_ROOT/app/server/index.mjs
Restart=on-failure
RestartSec=5
StateDirectory=slides
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA_DIR

[Install]
WantedBy=multi-user.target
UNIT
  chmod 644 "$unit_tmp"

  cat >"$proxy_tmp" <<PROXY
# Managed by $REPO_DIR/server/deploy/install.sh
# The web app is static files in DocumentRoot; everything under /api goes to the service, which
# asks for a login for all of it except the sign-in itself, OAuth for the MCP connection and the
# one-time picture addresses Google fetches when the basket makes a presentation.
<If "tolower(%{HTTP_HOST}) != '$PUBLIC_HOST'">
    Redirect permanent / $PUBLIC_ORIGIN/
</If>
<Directory "$DOCUMENT_ROOT">
    Options None
    AllowOverride None
    Require all granted
    DirectoryIndex index.html
</Directory>
ProxyPass        /api/ http://127.0.0.1:$PORT/api/
ProxyPassReverse /api/ http://127.0.0.1:$PORT/api/
ProxyPass        /.well-known/oauth-protected-resource http://127.0.0.1:$PORT/.well-known/oauth-protected-resource
ProxyPass        /.well-known/oauth-authorization-server http://127.0.0.1:$PORT/.well-known/oauth-authorization-server
# Slide pictures set their own (private) cache lifetime.
<LocationMatch "^/api/(?!images/)">
    Header always set Cache-Control "no-store"
</LocationMatch>
<Files "index.html">
    Header always set Cache-Control "no-cache"
</Files>
Header always set Strict-Transport-Security "max-age=31536000"
Header always set X-Robots-Tag "noindex, nofollow"
Header always set Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
Header always set X-Content-Type-Options "nosniff"
Header always set Referrer-Policy "no-referrer"
Header always set Permissions-Policy "camera=(), microphone=(), geolocation=()"
PROXY
  chmod 644 "$proxy_tmp"

  install -m 600 -o root -g root "$env_tmp" "$ENV_FILE"
  install -m 644 -o root -g root "$unit_tmp" "$UNIT_FILE"
  install -m 644 -o root -g root "$proxy_tmp" "$PROXY_FILE"
  rm -f "$env_tmp" "$unit_tmp" "$proxy_tmp"
}

install_application() {
  local staging previous_stamp
  install -d -m 755 -o root -g root "$INSTALL_ROOT"
  staging="$(mktemp -d "$INSTALL_ROOT/.app.XXXXXX")"
  install -d -m 755 "$staging/server"
  cp -a "$REPO_DIR/server/." "$staging/server/"
  rm -rf "$staging/server/data" "$staging/server/.env"
  chown -R root:root "$staging"
  find "$staging" -type d -exec chmod 755 {} +
  find "$staging" -type f -exec chmod 644 {} +
  chmod 755 "$staging/server/deploy/install.sh"
  # The image library is tried as the service user before the running app is replaced.
  (
    cd "$staging/server"
    runuser -u "$SERVICE_USER" -- env -i PATH="$(dirname "$NODE_BIN"):/usr/bin:/bin" HOME=/nonexistent \
      "$NODE_BIN" --input-type=module -e 'import sharp from "sharp"; await sharp({create:{width:1,height:1,channels:3,background:"white"}}).webp().toBuffer();'
  )
  if [[ -d "$INSTALL_ROOT/app" ]]; then
    previous_stamp="$(date -u +%Y%m%dT%H%M%SZ)"
    mv "$INSTALL_ROOT/app" "$INSTALL_ROOT/app.previous.$previous_stamp"
    # Keep the three latest earlier versions for going back.
    find "$INSTALL_ROOT" -maxdepth 1 -name 'app.previous.*' -type d | sort | head -n -3 | xargs -r rm -rf --
  fi
  mv "$staging" "$INSTALL_ROOT/app"
}

ensure_apache_include() {
  local include_line="IncludeOptional $PROXY_FILE" tmp mode
  # Only root may write Apache configuration (an earlier version of this script left the vhost 777).
  chmod go-w "$VHOST_FILE"
  awk -v expected="$include_line" '{ sub(/^[[:space:]]+/, ""); sub(/[[:space:]]+$/, ""); if ($0 == expected) found=1 } END { exit !found }' "$VHOST_FILE" && return 0
  [[ "$(grep -c '</VirtualHost>' "$VHOST_FILE")" == "1" ]] || die "Vhosten måste innehålla exakt ett </VirtualHost>."
  tmp="$(mktemp /etc/apache2/slides-vhost.XXXXXX)"
  awk -v proxy_include="$include_line" '/<\/VirtualHost>/ { print "\t" proxy_include } { print }' "$VHOST_FILE" >"$tmp"
  mode="$(printf '%o' $((8#$(stat -c '%a' "$VHOST_FILE") & ~8#022)))"
  install -m "$mode" -o "$(stat -c '%U' "$VHOST_FILE")" -g "$(stat -c '%G' "$VHOST_FILE")" "$tmp" "$VHOST_FILE"
  rm -f "$tmp"
}

apache_module_loaded() {
  apache2ctl -M 2>/dev/null | awk '{ print $1 }' | grep -Fx "${1}_module" >/dev/null
}

ensure_apache_modules() {
  local module
  for module in proxy proxy_http headers; do
    if apache_module_loaded "$module"; then continue; fi
    info "Aktiverar Apache-modulen $module"
    a2enmod "$module" >/dev/null || die "Kunde inte aktivera Apache-modulen $module."
  done
  for module in proxy proxy_http headers; do
    apache_module_loaded "$module" || die "Apache-modulen $module är inte laddad efter aktivering."
  done
}

publish_frontend() {
  local path_value backup_dir build_home stage bad
  path_value="$(dirname "$NODE_BIN"):/usr/bin:/bin"
  build_home="$(getent passwd "$BUILD_USER" | cut -d: -f6)"
  [[ -n "$build_home" && -d "$build_home" ]] || die "Hemkatalog saknas för $BUILD_USER."
  runuser -u "$BUILD_USER" -- test -w "$REPO_DIR" || die "$BUILD_USER kan inte skriva i $REPO_DIR."
  [[ -d "$REPO_DIR/node_modules" ]] && chown -R "$BUILD_USER" "$REPO_DIR/node_modules"
  rm -rf --one-file-system -- "$REPO_DIR/dist"
  info "Installerar frontendberoenden och bygger som $BUILD_USER"
  runuser -u "$BUILD_USER" -- env HOME="$build_home" PATH="$path_value" "$NPM_BIN" --prefix "$REPO_DIR" ci
  runuser -u "$BUILD_USER" -- env HOME="$build_home" PATH="$path_value" "$NPM_BIN" --prefix "$REPO_DIR" run typecheck
  runuser -u "$BUILD_USER" -- env HOME="$build_home" PATH="$path_value" "$NPM_BIN" --prefix "$REPO_DIR" run build
  [[ -f "$REPO_DIR/dist/index.html" ]] || die "Frontendbygget skapade inte dist/index.html."
  backup_dir="/var/backups/slides"
  install -d -m 700 -o root -g root "$backup_dir"
  tar -C "$DOCUMENT_ROOT" -czf "$backup_dir/www-before-install-$(date -u +%Y%m%dT%H%M%SZ).tar.gz" .
  # dist/ was written by the build user: copy it to a root-owned place and accept only plain
  # files and directories, as lb3 does.
  stage="$(mktemp -d /var/tmp/slides-dist.XXXXXX)"
  cp -R --no-preserve=all "$REPO_DIR/dist/." "$stage/"
  bad="$(find "$stage" -mindepth 1 ! -type f ! -type d -print -quit)"
  if [[ -n "$bad" ]]; then
    rm -rf "$stage"
    die "Frontendbygget innehåller en symlänk eller specialfil: ${bad#"$stage"/}. Inget publicerades."
  fi
  find "$stage" -type d -exec chmod 755 {} +
  find "$stage" -type f -exec chmod 644 {} +
  find "$DOCUMENT_ROOT" -user "$BUILD_USER" -exec chown -h root:root {} +
  bad="$(find "$DOCUMENT_ROOT" -mindepth 1 -type l -print -quit)"
  if [[ -n "$bad" ]]; then
    rm -rf "$stage"
    die "DocumentRoot innehåller en symlänk: $bad. Ta bort den och kör igen."
  fi
  # Old hashed bundles are removed once the new ones are in place.
  cp -R --remove-destination --no-preserve=ownership "$stage/." "$DOCUMENT_ROOT/" \
    || { rm -rf "$stage"; die "Kunde inte kopiera frontend till $DOCUMENT_ROOT."; }
  if [[ -d "$DOCUMENT_ROOT/assets" ]]; then
    find "$DOCUMENT_ROOT/assets" -type f | while read -r f; do
      [[ -e "$stage/assets/$(basename "$f")" ]] || rm -f -- "$f"
    done
  fi
  rm -rf "$stage"
}

validate
info "Node $($NODE_BIN --version), vhost $APACHE_VHOST, DocumentRoot $DOCUMENT_ROOT"
if $CHECK_ONLY; then
  info "Kontrollen är godkänd. Inga ändringar gjordes."
  exit 0
fi
[[ $EUID -eq 0 ]] || die "Kör installationen med sudo."

info "Installerar serverns beroenden som $BUILD_USER"
[[ -d "$REPO_DIR/server/node_modules" ]] && chown -R "$BUILD_USER" "$REPO_DIR/server/node_modules"
runuser -u "$BUILD_USER" -- env PATH="$(dirname "$NODE_BIN"):/usr/bin:/bin" "$NPM_BIN" --prefix "$REPO_DIR/server" ci --omit=dev --ignore-scripts --include=optional
info "Kör serverns tester som $BUILD_USER"
test_dir="$(runuser -u "$BUILD_USER" -- mktemp -d)"
(
  cd "$test_dir"
  runuser -u "$BUILD_USER" -- env HOME="$(getent passwd "$BUILD_USER" | cut -d: -f6)" PATH="$(dirname "$NODE_BIN"):/usr/bin:/bin" \
    "$NODE_BIN" --test --import "$REPO_DIR/server/tests/quiet.mjs" --disable-warning=ExperimentalWarning "$REPO_DIR/server/tests/"*.test.mjs
) || { rm -rf "$test_dir"; die "Serverns tester misslyckades."; }
rm -rf "$test_dir"

admin_hash=""
if ! $RESET_PASSWORD; then admin_hash="$(read_existing_hash || true)"; fi
if [[ -z "$admin_hash" ]]; then admin_hash="$(create_hash)"; else info "Behåller befintligt lösenord."; fi
[[ "$admin_hash" =~ ^[a-f0-9]{32}:[a-f0-9]{128}$ ]] || die "Lösenordets hash har ogiltigt format; miljöfilen skrevs inte."

backup_root="/var/backups/slides/install-$(date -u +%Y%m%dT%H%M%SZ)"
install -d -m 700 -o root -g root "$backup_root"
for item in "$ENV_FILE" "$UNIT_FILE" "$PROXY_FILE" "$VHOST_FILE"; do
  [[ -e "$item" ]] && cp -a "$item" "$backup_root/"
done

if ! getent group "$SERVICE_GROUP" >/dev/null; then groupadd --system "$SERVICE_GROUP"; fi
if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --gid "$SERVICE_GROUP" --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
fi
install_application
write_service_files "$admin_hash"
unset admin_hash

info "Aktiverar Apache-moduler och proxyn"
ensure_apache_modules
ensure_apache_include
if ! apache2ctl configtest; then
  cp -a "$backup_root/$(basename "$VHOST_FILE")" "$VHOST_FILE"
  if [[ -e "$backup_root/$(basename "$PROXY_FILE")" ]]; then cp -a "$backup_root/$(basename "$PROXY_FILE")" "$PROXY_FILE"; else rm -f "$PROXY_FILE"; fi
  apache2ctl configtest || true
  die "Apache-konfigurationen underkändes och vhosten och proxyfilen återställdes från $backup_root."
fi

info "Startar tjänsten"
systemctl daemon-reload
systemctl enable slides >/dev/null
systemctl restart slides
health="http://127.0.0.1:$PORT/.well-known/oauth-authorization-server"
for _ in {1..20}; do
  if curl --silent --fail "$health" >/dev/null; then break; fi
  sleep 0.5
done
if ! curl --silent --show-error --fail "$health" >/dev/null; then
  systemctl status slides --no-pager || true
  journalctl -u slides -n 50 --no-pager -o cat || true
  die "Tjänsten svarar inte. Apache har inte laddats om och frontend har inte publicerats. Backup: $backup_root"
fi

systemctl reload apache2
if ! $SKIP_FRONTEND; then publish_frontend; fi

info "Verifierar den publika adressen"
metadata="$(curl --silent --show-error --fail "$PUBLIC_ORIGIN/.well-known/oauth-authorization-server")" || metadata=''
[[ "$metadata" == *'"issuer"'* ]] || die "$PUBLIC_ORIGIN svarar inte med tjänstens JSON. Kontrollera $PROXY_FILE och DNS."
[[ "$(curl --silent --output /dev/null --write-out '%{http_code}' "$PUBLIC_ORIGIN/api/slides")" == "401" ]] \
  || die "$PUBLIC_ORIGIN/api/slides ska kräva inloggning men gör det inte."
if ! grep -q '^GOOGLE_REFRESH_TOKEN=' "$ENV_FILE"; then
  info "Google är inte anslutet än. Se README.md, \"Google-anslutning\", och kör sedan installationen igen."
fi
info "Klart: $PUBLIC_ORIGIN/"
info "Installationsbackup: $backup_root"
