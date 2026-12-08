terraform {
  required_version = "~> 1.17.0"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.30"
    }
  }

  # The bucket (portfolio-<qualifier>-tfstate-<account>-<region>, PortfolioToolkit) is passed with
  # -backend-config=bucket=..., so no account ID is committed. Native S3 locking; no DynamoDB.
  backend "s3" {
    key          = "cloudflare/terraform.tfstate"
    region       = "us-east-1"
    use_lockfile = true
    encrypt      = true
  }
}
