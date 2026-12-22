variable "hcloud_token" {
  description = "Hetzner Cloud API token (read/write). Prefer TF_VAR_hcloud_token over a tfvars file."
  type        = string
  sensitive   = true
}

variable "cloudflare_api_token" {
  description = "Cloudflare API token with Zone.DNS edit on the zone. Prefer TF_VAR_cloudflare_api_token."
  type        = string
  sensitive   = true
}

variable "cloudflare_zone_id" {
  description = "Cloudflare zone ID that contains botos_domain."
  type        = string
}

variable "botos_domain" {
  description = "Fully qualified domain BotOS is served on, e.g. bots.example.com."
  type        = string

  validation {
    condition     = can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$", var.botos_domain))
    error_message = "botos_domain must be a lowercase fully qualified domain name, e.g. bots.example.com."
  }
}

variable "cloudflare_proxied" {
  description = "Put the records behind Cloudflare's proxy. Off by default so Caddy terminates TLS directly."
  type        = bool
  default     = false
}

variable "server_name" {
  description = "Name of the Hetzner server, firewall and SSH key."
  type        = string
  default     = "botos"
}

variable "server_type" {
  description = "Hetzner server type, e.g. cx22 (2 vCPU / 4 GB) or cpx21 (3 vCPU / 4 GB)."
  type        = string
  default     = "cx22"
}

variable "location" {
  description = "Hetzner location, e.g. nbg1, fsn1, hel1, ash, hil."
  type        = string
  default     = "nbg1"
}

variable "os_image" {
  description = "Server OS image. cloud-init expects Ubuntu 24.04 or newer."
  type        = string
  default     = "ubuntu-24.04"
}

variable "ssh_public_key" {
  description = "SSH public key installed for root, e.g. file(\"~/.ssh/id_ed25519.pub\")."
  type        = string
}

variable "ssh_allowed_cidrs" {
  description = "Source ranges allowed to reach SSH (22). Narrow this to your own address."
  type        = list(string)
  default     = ["0.0.0.0/0", "::/0"]
}

variable "botos_image" {
  description = "BotOS container image written into /opt/botos/.env. Pin a version tag in production."
  type        = string
  default     = "ghcr.io/arisylafeta/supabots:latest"
}
