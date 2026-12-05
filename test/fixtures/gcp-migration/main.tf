terraform {
  backend "gcs" {
    bucket = "acme-tofu-state-abc123"
  }
}
resource "google_cloud_run_v2_service" "api" {
  name     = "api"
  location = var.region
}
resource "google_sql_database_instance" "db" {
  name = "db"
}
resource "google_secret_manager_secret" "api_key" {
  secret_id = "STAGING_API_KEY"
}
resource "google_service_account" "runtime" {
  account_id = "runtime"
}
resource "google_project_service" "apis" {
  service = "run.googleapis.com"
}
