provider "aws" {
  region = "me-south-1"
}
resource "aws_s3_bucket" "assets" {
  bucket = "acme-assets"
}
resource "aws_lambda_function" "fn" {
  function_name = "fn"
}
resource "aws_ssm_parameter" "db_url" {
  name  = "/acme/prod/DATABASE_URL"
  type  = "SecureString"
  value = "FIXTURE_SSM_SECRET_DO_NOT_PRINT"
}
provider "cloudflare" {}
