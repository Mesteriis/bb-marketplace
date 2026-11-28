# Пробы S23 (решающие, без секретов)

Воспроизводят утверждения [ADR 0003](../../docs/adr/0003-stage-2b-providers.md) и [аудита](../providers.md).
Учётные данные — только сгенерированные на прогон тестовые значения; в репозиторий они не попадают.
`node_modules/`, `target/`, `Cargo.lock` и каталог стендов вне репозитория.

```sh
# Docker нужен вне песочницы, которая закрывает его сокет. Стенды слушают только 127.0.0.1.
S23_DIR=/tmp/s23 stands/run-stands.sh up           # образы, контейнеры, creds.env, pins.json, garage-key.txt
npm install --ignore-scripts --cache "$TMPDIR/npm-cache"
. /tmp/s23/creds.env; export S23_DIR=/tmp/s23 MINIO_PASS FTP_PASS DAV_PASS SMB_PASS
node s3-conditional.mjs            # MinIO и Garage: PutObject и CompleteMultipartUpload, свежая и устаревшая версия
node tls-pin-trap.mjs              # способы закрепления отпечатка; ловушка считает принятые байты
node redirect-credentials.mjs      # Authorization при редиректе на другой порт
node ftps-pin.mjs                  # FTPS: точный SHA-256 листа до USER; вход и передача на правильном отпечатке
node fake-ftp.mjs                  # EPSV отклонён, PASV с чужим адресом: отказ; код 1, если было подключение к чужому адресу (FAKE_FTP_ALLOW_FOREIGN=1 — самопроверка, ожидается 1)
node ftp-foreign-pasv.mjs          # то же на vsftpd с pasv_address=203.0.113.9
BASE=http://127.0.0.1:19080 node webdav-conditional.mjs   # Apache mod_dav
S23_DIR=/tmp/s23 stands/run-stands.sh down         # всё удалить (образ MinIO не трогается)
```

Счётчик `USER` на стороне сервера FTPS:
`docker exec s23-ftp-explicit sh -c 'grep -c "\"USER" /var/log/vsftpd.log'`.

Перезапускались при ремонте ADR (2026-11-28): `s3-conditional`, `tls-pin-trap`, `redirect-credentials`, `ftps-pin`,
`fake-ftp`, `ftp-foreign-pasv`, `webdav-conditional` (только Apache).
Восстановлены из журнала первого прогона и **не перезапускались**: `smb/` (Rust-пробы `smb` 0.12.1), `smb-js.mjs`;
WebDAV на Go `x/net/webdav` и rclone (стенды не входят в `run-stands.sh`; образы
`hacdias/webdav:latest`, `rclone/rclone:latest` v1.76.0 использовались в первом прогоне).
Сборка Rust-проб исполняет `build.rs` зависимостей — только офлайн в песочнице после `cargo fetch`.
