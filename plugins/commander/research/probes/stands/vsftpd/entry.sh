#!/bin/sh
# vsftpd 3.0.3 (Debian bookworm). Options ssl_tlsv1_2 / ssl_tlsv1_3 do not exist in 3.0.3 (silent exit 2).
set -e
: "${FTP_PASS:?}" "${FTP_MODE:=explicit}" "${PASV_ADDR:=127.0.0.1}" "${PASV_MIN:=19100}" "${PASV_MAX:=19110}" "${CTRL_PORT:=21}"
id s23 >/dev/null 2>&1 || useradd -m -d /home/s23 -s /bin/sh s23
touch /var/log/vsftpd.log; chmod 666 /var/log/vsftpd.log
echo "s23:$FTP_PASS" | chpasswd
mkdir -p /home/s23/data && chown s23 /home/s23/data
[ -f /etc/ssl/s23.pem ] || { openssl req -x509 -newkey rsa:2048 -nodes -keyout /etc/ssl/s23.key -out /etc/ssl/s23.pem -days 2 -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" 2>/dev/null; }
openssl x509 -in /etc/ssl/s23.pem -noout -fingerprint -sha256 > /tmp/fingerprint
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
rsa_cert_file=/etc/ssl/s23.pem
rsa_private_key_file=/etc/ssl/s23.key
force_local_logins_ssl=YES
force_local_data_ssl=YES
ssl_tlsv1=NO
ssl_sslv2=NO
ssl_sslv3=NO
require_ssl_reuse=NO
CONF
fi
[ "$FTP_MODE" = implicit ] && echo implicit_ssl=YES >> /etc/vsftpd.conf
exec vsftpd /etc/vsftpd.conf
