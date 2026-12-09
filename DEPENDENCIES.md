# DEPENDENCIES.md

Status: local dependency declaration for `data-federation-map-for-globalgrid2050-all-repos`.

## Operating doctrine

This repository is governed by local files first:

```text
every-drop-is-the-ocean/FEDERATION_LEDGER_SCOPE_EMPLOYERS_REQUIREMENT.md
every-drop-is-the-ocean/AUDIT_AND_COMMIT_EMPLOYERS_REQUIREMENT.md
every-drop-is-the-ocean/README.md
README.md
DATA_CONTRACT.md
IMPLEMENTATION.md
```

The ledger must remain self-sufficient. External doctrine may provide historical context only; it is not the operating brain of this repository.

## Runtime and build dependencies

```text
GitHub API metadata
GitHub Actions
Python 3.11
requests
DuckDB
Parquet with zstd compression
```

## Explicit non-dependencies

```text
no homepage repo seed import
no homepage CSV import
no leaf-repo source-tree copying
no cross-repo workflow triggering at current scope
no GitHub App, webhook, gossip, CRDT, or P2P machinery at current scope
```

Temporary consumers may read the permanent ledger. The permanent ledger must not depend on temporary consumers.

<!-- federation-publish-json:start -->

## Federation publish bridge

```text
scripts/publish_federation_json.py
source: data/federation_map/current/nodes.parquet
source: data/federation_map/current/edges.parquet
target: live_sandbox/federation_control_ledger/data/nodes.json
target: live_sandbox/federation_control_ledger/data/edges.json
runtime: Python 3.11 standard library plus DuckDB
additional dependencies introduced: none
```

<!-- federation-publish-json:end -->

## Trueself documentation

```text
trueself/20260812-globalgrid2050-federation-trueself-chatgpt.md
role: governance context and operating identity
runtime dependency: none
build dependency: none
authority: subordinate to the binding local employer's requirements and data contracts
```

The Trueself adds no external dependency and does not alter the federation ledger's runtime, data, workflow or source-tree dependency boundaries.

## CC-001 roads and paths federation

The [dataset index](data/federation_map/datasets/cc001-roads/README.md) records ten commit-pinned public road and path payload repositories. The index commits only manifests and part metadata. A bounded consumer can verify and read JSON Lines columns over HTTPS, or query the optional Zstandard Parquet metadata index with the existing DuckDB dependency.
