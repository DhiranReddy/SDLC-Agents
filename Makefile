.DEFAULT_GOAL := help
SHELL := /bin/bash

WEB_DIR := apps/web

.PHONY: help setup up down logs migrate seed api web fmt lint test clean

help: ## Show this help
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) \
		| awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

setup: ## Copy .env and install Node.js dependencies
	@test -f .env || (cp .env.example .env && echo "created .env from .env.example")
	npm install

up: ## Start postgres, redis, minio
	docker compose up -d --wait postgres redis minio
	docker compose up minio-init

down: ## Stop all services (volumes preserved)
	docker compose down

logs: ## Tail service logs
	docker compose logs -f

migrate: ## Apply database migrations
	npm run migrate --workspace @agentic-sdlc/api

seed: ## Insert a demo org, user, and project
	npm run seed --workspace @agentic-sdlc/api

api: ## Run the API with reload (http://localhost:8000)
	npm run dev --workspace @agentic-sdlc/api

web: ## Run the dashboard (http://localhost:3000)
	cd $(WEB_DIR) && npm run dev

fmt: ## Format JavaScript / TypeScript
	npx prettier --write "**/*.{js,jsx,ts,tsx,json}"

lint: ## Type-check the Node.js workspaces
	npm run lint

test: ## Run Node.js tests
	npm test

clean: ## Stop services and delete volumes (DESTRUCTIVE)
	docker compose down -v
