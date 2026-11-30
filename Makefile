.DEFAULT_GOAL := help
SHELL := /bin/bash

UI_DIR := sdlc-ui

.PHONY: help setup up down logs migrate api web fmt lint test clean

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

migrate: ## Apply database migrations manually (the API also applies them on startup)
	npm run migrate --workspace sdlc-admin

api: ## Run the backend API with reload (http://localhost:8000)
	npm run dev --workspace sdlc-admin

web: ## Run the frontend UI (http://localhost:3000)
	cd $(UI_DIR) && npm run dev

fmt: ## Format JavaScript / TypeScript
	npx prettier --write "**/*.{js,jsx,ts,tsx,json}"

lint: ## Type-check the Node.js workspaces
	npm run lint

test: ## Run Node.js tests
	npm test

clean: ## Stop services and delete volumes (DESTRUCTIVE)
	docker compose down -v
