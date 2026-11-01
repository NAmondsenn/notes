# Adding another site to the `websites` container

Everything lives in one place:

- **Proxmox node:** pve2 at `10.10.0.78`
- **Container:** 105 `websites` at `10.10.0.126` (Debian 13)
- **Tunnel:** the `websites` Cloudflare tunnel runs *inside* this container, so new sites
  share it. Routes are added in the Cloudflare dashboard, not in a local file.
- **Ports in use:** `3000` Magdalena's site, `3005` GetFlashed, `4420` Fried, `8787` Notes, `8790` Tidal.
  Give every new site its own port.

The pattern each time:

1. Put the site in the container.
2. Make it listen on a new port, and keep running on boot.
3. In Cloudflare, point a hostname at `localhost:<port>`.

Do all of this from CT 109, which has the sites' code. Get a shell in the container with:

```bash
ssh websites
```

The same alias runs one command, which is how the upload steps below copy files in.

---

## A static site (plain HTML/CSS/JS)

None of the sites here is static (they are all Node apps), so nginx is not installed yet. The first
static site installs it, and it then takes port `80`:

```bash
apt-get update && apt-get install -y nginx
```

For each new static site, give it a folder and a config matched by its hostname. Here the
example site is `blog.example.com`; change the name and the hostname to yours.

```bash
site=blog                 # short name, no spaces
host=blog.example.com     # the public hostname you'll add in Cloudflare

mkdir -p /var/www/$site
echo "<h1>$site works</h1>" > /var/www/$site/index.html

cat > /etc/nginx/sites-available/$site <<EOF
server {
    listen 80;
    server_name $host;
    root /var/www/$site;
    index index.html;
    location / { try_files \$uri \$uri/ =404; }
}
EOF

ln -sf /etc/nginx/sites-available/$site /etc/nginx/sites-enabled/$site
nginx -t && systemctl reload nginx
```

Upload the real site into `/var/www/<site>/` (replacing `blog`):

```bash
# run this on CT 109, not in the container; ./site is the finished site
tar -czf - -C ./site . | ssh websites 'tar -xzf - -C /var/www/blog'
```

> `pct push` copies one file at a time and has no option for folders, so it is no use here.

All static sites share **one** nginx on port 80; nginx tells them apart by hostname. So in
Cloudflare every static site's hostname points at `localhost:80` (see "Add the hostname").

---

## A Node app (or anything that runs its own server)

Pick a free port (e.g. `8080`). Put the app under `/opt/<name>` and run it as a service.

```bash
name=myapp
port=8080

id $name >/dev/null 2>&1 || useradd --system --home /var/lib/$name --create-home --shell /usr/sbin/nologin $name
mkdir -p /opt/$name
# ...copy your built app into /opt/$name (the same tar | ssh websites trick as above)...

cat > /etc/systemd/system/$name.service <<EOF
[Unit]
Description=$name
After=network-online.target
Wants=network-online.target

[Service]
User=$name
Group=$name
WorkingDirectory=/opt/$name
Environment=PORT=$port
# /usr/bin/node is Node 20. Tidal and GetFlashed run on /opt/node24/bin/node instead (see Tidal's README).
ExecStart=/usr/bin/node /opt/$name/server.js
Restart=on-failure
RestartSec=3
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload && systemctl enable --now $name
systemctl status $name --no-pager
```

Make sure the app reads `PORT` from the environment and listens on `0.0.0.0` or `127.0.0.1`.
In Cloudflare this app's hostname points at `localhost:<port>` (here `localhost:8080`).

---

## Add the hostname in Cloudflare

1. Zero Trust → **Networks → Tunnels** → open **`websites`**.
2. **Public Hostname → Add a public hostname.**
3. Fill in:
   - **Subdomain + Domain:** your new hostname
   - **Service type:** `HTTP`
   - **URL:** `localhost:80` for a static site, or `localhost:<port>` for an app

Give it a few seconds, then open the hostname in a browser. Cloudflare provides the `https`.

---

## Housekeeping

- **Check a port is free before using it:** `ss -tlnp | grep :<port>`
- **Logs:** `journalctl -u <service> -f` (a Node app) or `journalctl -u nginx`
- **Backups:** the container is already in the weekly Proxmox backup, so new sites are covered.
- **Resources:** the container has 512 MB RAM. A few static sites and small apps are fine; if
  something is heavy, raise it on the Proxmox host (`ssh pve2`) with
  `pct set 105 --memory 1024` (and `--cores 2`), then `pct reboot 105`.
- **An optional extra lock:** put a Cloudflare Access policy on a hostname so only you can
  reach it at all, on top of whatever login the site has.
