# The account ID is a GitHub environment secret (TF_VAR_*), never committed (Decision 8).

variable "cloudflare_account_id" {
  description = "Cloudflare account that owns the Web Analytics site."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.cloudflare_account_id))
    error_message = "cloudflare_account_id must be a 32-character lowercase hex ID."
  }
}
