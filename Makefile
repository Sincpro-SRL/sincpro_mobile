.DEFAULT_GOAL := help

PACKAGE := @sincpro/mobile
VERSION := $(shell node -p "require('./package.json').version")

prepare-environment:
	@pipx install pre-commit
	@pipx ensurepath
	@pre-commit install

init: prepare-environment
	@echo "Installing Node.js dependencies..."
	@yarn install


typecheck:
	@npx tsc --noEmit

doctor:
	@bash scripts/doctor.sh

format:
	@echo "🔤 Ordenando imports + auto-fix (eslint)..."
	@npx eslint . --fix
	@echo "🎨 Formateando (prettier)..."
	@npx prettier --experimental-cli --write "**/*.{ts,tsx,js,jsx,json,yml,yaml,md}" --ignore-path .prettierignore --ignore-unknown
	@echo "Check types after formatting..."
	@make typecheck

build:
	@echo "🏗️  Compilando $(PACKAGE) -> dist (tsc, React Compiler en la capa UI, tsc-alias)..."
	@rm -rf dist
	@npx tsc -p tsconfig.build.json
	@node scripts/build-react.mjs
	@npx tsc-alias -p tsconfig.build.json --resolve-full-paths
	@printf '%s\n' '{"type":"module"}' > dist/package.json
	@$(MAKE) test-example
	@node --test tests/package/*.test.mjs
	@echo "✓ Build listo en ./dist (JS + .d.ts, capa React con React Compiler, alias @ resuelto a relativo)"

# Optional. Run with a Python environment that has sincpro-framework installed.
test-python-contract: build
	@MOBILE_CONTRACT_PYTHON="$(or $(PYTHON),python3)" node --test tests/package/generated-client.test.mjs

test-python-embedded: build
	@MOBILE_CONTRACT_PYTHON="$(or $(PYTHON),python3)" MOBILE_EMBEDDED=1 node --test --test-name-pattern="generated POS client" tests/package/generated-client.test.mjs

test-example:
	@npx tsc -p tests/package/tsconfig.json
	@cd examples/customers && node --import tsx --test customers.test.ts
	@cd examples/composer && node --import tsx --test composer.test.ts
	@cd examples/collections && node --import tsx --test collections.test.ts
	@cd examples/pos && node --require ../../tests/cjs-stubs.cjs --import tsx --test pos.test.ts

# The shared CI workflow calls only "make test" after formatting. Package tests need dist.
test: $(if $(filter 1 true,$(CI)),build)
	@echo "🧪 Running tests..."
	@node --require ./tests/cjs-stubs.cjs --import tsx --import ./tests/loader.mjs --test "tests/**/*.test.ts" "examples/**/*.test.ts"

verify-format: format doctor storybook-check
	@if ! git diff --quiet; then \
	  echo >&2 "✘ El formateo ha modificado archivos. Por favor agrégalos al commit."; \
	  git --no-pager diff --name-only HEAD -- >&2; \
	  exit 1; \
	fi
	@echo "✓ Format verification passed"

update-version:
ifndef VERSION
	$(error VERSION is required. Usage: make update-version VERSION=1.2.3)
endif
	@CURRENT_VERSION=$$(node -p "require('./package.json').version"); \
	if [ "$$CURRENT_VERSION" = "$(VERSION)" ]; then \
		echo "✓ Version is already $(VERSION), skipping update"; \
	else \
		npm version $(VERSION) --no-git-tag-version && echo "✓ Version updated to $(VERSION)"; \
	fi

publish: build
	@echo "📦 Publishing $(PACKAGE) to NPM..."
	@if [ -n "$$NPM_TOKEN" ]; then \
		echo "//registry.npmjs.org/:_authToken=$$NPM_TOKEN" > .npmrc.tmp; \
		chmod 600 .npmrc.tmp; \
		npm publish --access public --userconfig .npmrc.tmp; \
		rm -f .npmrc.tmp; \
	elif [ -n "$$NODE_AUTH_TOKEN" ]; then \
		npm publish --access public; \
	else \
		npm publish --access public; \
	fi
	@echo "✓ Published successfully"

deploy:
	@echo "Deploy not applicable for library modules"

clean:
	@rm -rf dist node_modules
	@echo "✓ Cleaned"

storybook:
	npx patch-package
	npx expo start -c

storybook-android:
	@npx expo start --android --go --port $(or $(PORT),8081)

storybook-bundle:
	@out=$$(mktemp -d) && trap 'rm -rf "$$out"' EXIT && CI=1 npx expo export --platform android --max-workers 2 --output-dir "$$out"

storybook-check:
	npx tsc -p tsconfig.stories.json --noEmit

.PHONY: prepare-environment init format typecheck doctor build test test-example test-python-contract test-python-embedded verify-format update-version publish deploy clean storybook storybook-check storybook-bundle storybook-android
