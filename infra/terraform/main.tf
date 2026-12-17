resource "hcloud_ssh_key" "botos" {
  name       = var.server_name
  public_key = var.ssh_public_key
}

resource "hcloud_firewall" "botos" {
  name = var.server_name

  rule {
    description = "SSH"
    direction   = "in"
    protocol    = "tcp"
    port        = "22"
    source_ips  = var.ssh_allowed_cidrs
  }

  rule {
    description = "HTTP (ACME challenge, redirect to HTTPS)"
    direction   = "in"
    protocol    = "tcp"
    port        = "80"
    source_ips  = ["0.0.0.0/0", "::/0"]
  }

  rule {
    description = "HTTPS"
    direction   = "in"
    protocol    = "tcp"
    port        = "443"
    source_ips  = ["0.0.0.0/0", "::/0"]
  }

  rule {
    description = "HTTPS over QUIC (HTTP/3)"
    direction   = "in"
    protocol    = "udp"
    port        = "443"
    source_ips  = ["0.0.0.0/0", "::/0"]
  }
}

resource "hcloud_server" "botos" {
  name         = var.server_name
  server_type  = var.server_type
  location     = var.location
  image        = var.os_image
  ssh_keys     = [hcloud_ssh_key.botos.id]
  firewall_ids = [hcloud_firewall.botos.id]

  public_net {
    ipv4_enabled = true
    ipv6_enabled = true
  }

  # No secrets in here: user_data is visible in Terraform state and the Hetzner console.
  # Database and encryption secrets are generated on the server at first boot.
  user_data = templatefile("${path.module}/cloud-init.yaml.tftpl", {
    botos_domain    = var.botos_domain
    botos_image     = var.botos_image
    compose_b64     = filebase64("${path.module}/../compose.yaml")
    caddyfile_b64   = filebase64("${path.module}/../Caddyfile")
    env_example_b64 = filebase64("${path.module}/../.env.example")
  })

  labels = {
    app = "botos"
  }

  lifecycle {
    # cloud-init only runs at first boot, and the server holds the database. Editing the
    # templates or the image must never replace it; update /opt/botos over SSH instead.
    ignore_changes = [user_data, image, ssh_keys]
  }
}

resource "cloudflare_record" "botos_a" {
  zone_id = var.cloudflare_zone_id
  name    = var.botos_domain
  type    = "A"
  content = hcloud_server.botos.ipv4_address
  proxied = var.cloudflare_proxied
  ttl     = var.cloudflare_proxied ? 1 : 300
  comment = "BotOS (managed by Terraform)"
}

resource "cloudflare_record" "botos_aaaa" {
  zone_id = var.cloudflare_zone_id
  name    = var.botos_domain
  type    = "AAAA"
  content = hcloud_server.botos.ipv6_address
  proxied = var.cloudflare_proxied
  ttl     = var.cloudflare_proxied ? 1 : 300
  comment = "BotOS (managed by Terraform)"
}
