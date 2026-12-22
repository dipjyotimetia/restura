FROM debian:13-slim
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    krb5-admin-server krb5-kdc krb5-user squid \
  && rm -rf /var/lib/apt/lists/*
COPY krb5.conf /etc/krb5.conf
COPY squid.conf /etc/squid/squid.conf
COPY entrypoint.sh /entrypoint.sh
ENTRYPOINT ["sh", "/entrypoint.sh"]
