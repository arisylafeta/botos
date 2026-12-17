output "ipv4_address" {
  description = "Public IPv4 address of the server."
  value       = hcloud_server.botos.ipv4_address
}

output "ipv6_address" {
  description = "Public IPv6 address of the server."
  value       = hcloud_server.botos.ipv6_address
}

output "url" {
  description = "Where BotOS is served once configured and started."
  value       = "https://${var.botos_domain}"
}

output "ssh_command" {
  description = "SSH into the server."
  value       = "ssh root@${hcloud_server.botos.ipv4_address}"
}
