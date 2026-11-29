#!/bin/sh
# vsftpd 3.0.3. Options ssl_tlsv1_2 / ssl_tlsv1_3 do not exist in 3.0.3 (silent exit 2). The certificate is made once per
# container and survives restarts (vsftpd 3.0.3 dies on a TLS handshake that is cut short; compose restarts it).
set -e
: "${FTP_PASS:?}" "${FTP_MODE:=explicit}" "${PASV_ADDR:=127.0.0.1}" "${PASV_MIN:?}" "${PASV_MAX:?}" "${CTRL_PORT:?}"
id stand >/dev/null 2>&1 || useradd -m -d /home/stand -s /bin/sh stand
touch /var/log/vsftpd.log; chmod 666 /var/log/vsftpd.log
echo "stand:$FTP_PASS" | chpasswd
mkdir -p /home/stand/data && chown stand /home/stand/data
[ -f /etc/ssl/stand.pem ] || openssl req -x509 -newkey rsa:2048 -nodes -keyout /etc/ssl/stand.key -out /etc/ssl/stand.pem -days 2 -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" 2>/dev/null
cat > /etc/vsftpd.conf <<CONF
listen=YES
listen_ipv6=NO
listen_port=$CTRL_PORT
anonymous_enable=NO
local_enable=YES
write_enable=YES
local_umask=022
chroot_local_user=YES
allow_writeable_chroot=YES
pasv_enable=YES
pasv_min_port=$PASV_MIN
pasv_max_port=$PASV_MAX
pasv_address=$PASV_ADDR
seccomp_sandbox=NO
secure_chroot_dir=/var/run/vsftpd/empty
use_localtime=NO
xferlog_enable=YES
log_ftp_protocol=YES
vsftpd_log_file=/var/log/vsftpd.log
dual_log_enable=NO
syslog_enable=NO
CONF
if [ "$FTP_MODE" != plain ]; then cat >> /etc/vsftpd.conf <<CONF
ssl_enable=YES
rsa_cert_file=/etc/ssl/stand.pem
rsa_private_key_file=/etc/ssl/stand.key
force_local_logins_ssl=YES
force_local_data_ssl=YES
ssl_tlsv1=NO
ssl_sslv2=NO
ssl_sslv3=NO
require_ssl_reuse=NO
CONF
fi
[ "$FTP_MODE" = implicit ] && echo implicit_ssl=YES >> /etc/vsftpd.conf
[ -n "$VSFTPD_EXTRA" ] && echo "$VSFTPD_EXTRA" >> /etc/vsftpd.conf
# vsftpd 3.0.3 exits (status 0) after a TLS session ends; measured on this stand. Docker's restart policy backs off for seconds
# after a few quick exits, so the container keeps its own loop and the server is back in a fraction of a second.
trap 'exit 0' TERM INT
while true; do
  vsftpd /etc/vsftpd.conf || true
  echo "vsftpd exited; starting it again" >&2
  sleep 0.2
done
