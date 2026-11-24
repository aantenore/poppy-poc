KIT := vendor/implement-personal-agent-protocol
VALIDATE := NODE_EXTRA_CA_CERTS=.local/ca/root.crt node $(KIT)/validate/index.ts
BRAND ?= aurora-outdoor.localhost
MILESTONE ?= foundation
CONTROL_PORT ?= 8088

.PHONY: init up down reset logs test e2e demo eval-chat typecheck ca validator-identity survey validate validate-design

init:
	./scripts/init-secrets.sh
	[ -d $(KIT) ] || ./scripts/fetch-kit.sh

up: init
	docker compose up -d --build --wait
	$(MAKE) ca
	@echo "Pannello: http://localhost:$(CONTROL_PORT)"

down:
	docker compose down

# Restores the seeded state of every service, Session and grant (same as the panel button).
reset:
	curl -fsS -X POST http://localhost:$(CONTROL_PORT)/api/reset

logs:
	docker compose logs -f --tail=100

test:
	npx vitest run

e2e:
	E2E=1 npx vitest run

# Runs one scenario (SCENARIO=S1) or all of them through the agents' control API.
demo:
	node scripts/run-scenarios.ts $(SCENARIO)

# Reference chat conversations against the model (costs API calls). The key is read from
# .local/secrets.env into this command's environment only. CHAT_BRAIN=rules runs them offline.
eval-chat:
	@set -a; [ -f .local/secrets.env ] && . ./.local/secrets.env; set +a; node src/agent/chat/eval.ts $(CASE)

typecheck:
	npx tsc --noEmit

ca:
	docker compose cp edge:/ca/root.crt .local/ca/root.crt

# Test Personal Agent of the kit's validator, hosted at https://pa-validator.localhost.
validator-identity: init
	[ -f .poppy/private-key.jwk ] || node $(KIT)/validate/index.ts keygen --base-url https://pa-validator.localhost
	cp .poppy/agent.json .poppy/jwks.json .local/pa-validator/

survey:
	$(VALIDATE) survey https://$(BRAND) --allow-private-addresses

validate: validator-identity
	$(VALIDATE) check https://$(BRAND) --milestone $(MILESTONE) --allow-private-addresses \
		--probe https://$(BRAND)/api/v1/session --probe-session

# Every check, with progress against plan/design.md.
validate-design: validator-identity
	$(VALIDATE) check --design plan/design.md --allow-private-addresses \
		--probe https://$(BRAND)/api/v1/session --probe-session
