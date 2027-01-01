# NameLeaf: everyday commands. `make` or `make help` lists them.
#
# Thin wrappers: the logic lives in scripts/ and deploy/. Must work with the
# GNU Make 3.81 that macOS ships. Claude Code may run only help, dev, test,
# check and snapshot (.claude/hooks/guard.py); the rest are the user's.
#
# The server targets read SITE_URL, ALIAS and SSH_KEY from local.mk
# (gitignored; copy local.mk.example). Only those targets see the values, so
# `make check` never builds the frontend with the server's SITE_URL.
#
# Make itself exits 2 whenever a command fails. The command's own code is in
# "make: *** [deploy] Error N", and server-ops.sh explains it.

SHELL := /bin/bash
.DEFAULT_GOAL := help

-include local.mk

SERVER_TARGETS := deploy status logs rollback recreate timing pins admin

.PHONY: help dev test check snapshot $(SERVER_TARGETS)

unexport SITE_URL ALIAS SSH_KEY
$(SERVER_TARGETS): export SITE_URL := $(strip $(SITE_URL))
$(SERVER_TARGETS): export ALIAS := $(strip $(ALIAS))
$(SERVER_TARGETS): export SSH_KEY := $(strip $(SSH_KEY))

export LABEL SERVICE WORDS WIDTH DEPTH

help: ## List the targets
	@awk -F ':.*## ' '/^[a-z]+:.*## / { printf "  %-10s %s\n", $$1, $$2 }' Makefile

dev: ## Local database, API and web together (Ctrl-C stops API and web)
	@bash scripts/dev.sh

test: ## Backend tests
	backend/.venv/bin/python -m pytest

check: test ## Tests, then frontend lint and build
	cd frontend && npm run lint && npm run build

snapshot: ## Zip the working tree, notes included [LABEL=name]
	@bash scripts/create-working-snapshot.sh "$$LABEL"

deploy: ## Full redeploy of main: push, build, CI, ship, activate (safe to re-run)
	@bash scripts/server-ops.sh deploy

status: ## Server state: tags, releases, images, containers
	@bash scripts/server-ops.sh status

logs: ## Follow a service's logs [SERVICE=backend]
	@bash scripts/server-ops.sh logs

rollback: ## Go back to the previous deployed tag (asks first)
	@bash scripts/server-ops.sh rollback

recreate: ## Recreate one container: SERVICE=caddy|backend|frontend
	@bash scripts/server-ops.sh recreate

timing: ## Time live searches: WORDS=a,b [WIDTH=1 DEPTH=1]
	@bash scripts/server-ops.sh timing

pins: ## Send the Mac's pinned meanings to the live site (asks first)
	@bash scripts/server-ops.sh pins

admin: ## Open the admin page; saving a pin there sends it live
	@bash scripts/server-ops.sh admin
