# Both identifiers are GitHub environment variables (TF_VAR_*), never committed (Decision 8).

variable "cloudflare_account_id" {
  description = "Cloudflare account that owns the Web Analytics site."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.cloudflare_account_id))
    error_message = "cloudflare_account_id must be a 32-character lowercase hex ID."
  }
}

variable "analytics_site_tag" {
  description = "Web Analytics site tag (the site identifier), used only to import the site."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.analytics_site_tag))
    error_message = "analytics_site_tag must be a 32-character lowercase hex ID."
  }
}
