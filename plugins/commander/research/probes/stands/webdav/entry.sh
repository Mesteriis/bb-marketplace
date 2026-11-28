#!/bin/sh
set -e
: "${DAV_PASS:?}"
C=/usr/local/apache2/conf
mkdir -p /dav/data /dav/lock && chown -R www-data:www-data /dav
htpasswd -bBc $C/htpasswd s23 "$DAV_PASS" >/dev/null 2>&1
openssl req -x509 -newkey rsa:2048 -nodes -keyout $C/s23.key -out $C/s23.pem -days 2 -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" 2>/dev/null
openssl x509 -in $C/s23.pem -noout -fingerprint -sha256 > /tmp/fingerprint
sed -i -e 's/^#LoadModule dav_module/LoadModule dav_module/' -e 's/^#LoadModule dav_fs_module/LoadModule dav_fs_module/' -e 's/^#LoadModule ssl_module/LoadModule ssl_module/' -e 's/^#LoadModule socache_shmcb_module/LoadModule socache_shmcb_module/' -e 's/^#LoadModule authn_file_module/LoadModule authn_file_module/' -e 's/^#LoadModule auth_basic_module/LoadModule auth_basic_module/' $C/httpd.conf
cat >> $C/httpd.conf <<CONF
ServerName localhost
Listen 8443
DavLockDB /dav/lock/db
LoadModule dav_lock_module modules/mod_dav_lock.so
<VirtualHost *:80>
  DocumentRoot /dav/data
  <Directory /dav/data>
    DAV On
    AuthType Basic
    AuthName "s23"
    AuthUserFile $C/htpasswd
    Require valid-user
  </Directory>
</VirtualHost>
<VirtualHost *:8443>
  SSLEngine on
  SSLCertificateFile $C/s23.pem
  SSLCertificateKeyFile $C/s23.key
  DocumentRoot /dav/data
  <Directory /dav/data>
    DAV On
    AuthType Basic
    AuthName "s23"
    AuthUserFile $C/htpasswd
    Require valid-user
  </Directory>
</VirtualHost>
CONF
exec httpd-foreground
