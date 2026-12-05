#!/usr/bin/env bash
# Copies secrets from the old project into the new one.
old="$1"; new="$2"
for name in $(gcloud secrets list --project="$old" --format='value(name)'); do
  gcloud secrets versions access latest --secret="$name" --project="$old" | gcloud secrets versions add "$name" --project="$new" --data-file=-
done
gcloud run deploy api --project=acme-app-staging --region=europe-west1
