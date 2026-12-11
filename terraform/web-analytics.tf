# The existing Web Analytics site behind the beacon in the frontend build. The site stays
# gray-clouded and Cloudflare's automatic injection stays off (ROADMAP #22): the frontend injects
# the beacon itself. Its state holds only the public beacon site token.
resource "cloudflare_web_analytics_site" "portfolio" {
  account_id   = var.cloudflare_account_id
  host         = "iwamototech.ca"
  auto_install = false

  # Cloudflare's read API returns no host for a gray-clouded site, so every plan would show
  # `null -> host` as an update. A host change is a #22 decision, made without this ignore.
  lifecycle {
    ignore_changes = [host]
  }
}

# Adopt the existing site instead of creating a second one.
import {
  to = cloudflare_web_analytics_site.portfolio
  id = "${var.cloudflare_account_id}/${var.analytics_site_tag}"
}
