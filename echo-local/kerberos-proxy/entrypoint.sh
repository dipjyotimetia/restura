#!/bin/sh
# Throwaway realm: every credential here is made when the container starts.
set -eu
rm -f /tmp/ready
if [ ! -f /var/lib/krb5kdc/principal ]; then
  kdb5_util create -s -r CORP.TEST -P "$(head -c 24 /dev/urandom | base64)"
  kadmin.local -q 'addprinc -pw restura-secret restura@CORP.TEST'
  kadmin.local -q 'addprinc -randkey HTTP/localhost@CORP.TEST'
  kadmin.local -q 'ktadd -k /etc/squid/proxy.keytab HTTP/localhost@CORP.TEST'
  chown proxy /etc/squid/proxy.keytab
fi
# 88 is published for the host; 10088 is the port krb5.conf names, used in here.
cat > /etc/krb5kdc/kdc.conf <<'CONF'
[kdcdefaults]
  kdc_ports = ""
  kdc_tcp_ports = 88,10088
CONF
krb5kdc
echo restura-secret | kinit -c FILE:/tmp/client.ccache restura@CORP.TEST
chmod 644 /tmp/client.ccache
touch /tmp/ready
exec squid -N
