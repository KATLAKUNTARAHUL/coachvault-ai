#!/bin/sh
set -eu
cd -- "$(dirname -- "$0")/.."
if [ -e .env ]; then
    printf '%s\n' 'Using the existing .env file.'
    exit 0
fi
umask 077
password=$(openssl rand -hex 32)
encryption_key=$(openssl rand -hex 32)
# Refuse to overwrite a file created by a concurrent setup.
(
    set -C
    printf 'POSTGRES_PASSWORD=%s\nN8N_ENCRYPTION_KEY=%s\n' "$password" "$encryption_key" > .env
)
printf '%s\n' 'Created .env with unique local secrets.'
