# Memora Core

> **Part of [Memora Checks](https://github.com/danielfullsite/memora-checks)**, the canonical repository: README, examples, benchmark replay, issues and discussions live there. This repository holds the reference gate implementation this package wraps. Star and file issues on memora-checks so everything stays in one place.

Compare two ordered runs of the same retrieval questions. A higher score can hide a newly broken answer. The gate checks each pair, the required accuracy, the regression budget and critical rows. The reference implementation runs locally with Node.js 22.13+ or Python 3.10+ and uses only standard libraries.

## Install and test

The Python distribution is `memora-eval-core`. Import it with `import memora_core`.
Use a dedicated virtual environment to avoid sharing this import name with another distribution.
The npm package is `memora-core`.

In a checkout of this repository, use Node.js 22.13+ and Python 3.10+.
Run these commands in a fresh virtual environment. The test suite uses synthetic inputs.

```sh
python -m pip install '.[test]'
npm test
python -m unittest discover -s tests -v
```

From a separate JavaScript project, install the release candidate from npm with
`npm install memora-core@next`, or install a checkout with `npm install /path/to/memora-core`.
Run `npx --no-install memora-core --help`.
For a Python-only installation run `python -m pip install memora-eval-core==0.2.0rc2`
(or `python -m pip install /path/to/memora-core` from a checkout)
and use `memora-core-py --help`. Each runtime works independently.
The tests generate disposable signing material at runtime.

## Run a check

From this directory, pass two UTF-8 JSON arrays. Each row has a unique question within its category, an expected document ID and an actual ID. Use JSON null for abstention. Preserve row order, questions, categories and expected IDs. Keep the input files private.

```sh
node cli/core.mjs before.json after.json --json --min-accuracy 90 --max-regressions 0
PYTHONPATH=python python3 -m memora_core before.json after.json --json --min-accuracy 90 --max-regressions 0
```

Both commands return 0 for PASS, 1 for FAIL and 2 for invalid input. Every newly incorrect row consumes one unit of the regression budget. Fixing another row does not restore that unit. To compare ranked sources, pass `--integrity input.json` instead. Its outcomes are PASS, BLOCK and HOLD respectively. Treat either nonzero code as a stop.

## Project rules and receipts

```sh
node cli/core.mjs --project project.json candidate.json --json
node cli/core.mjs --paired-receipt project.json candidate.json
```

Use a Memora Contract 0.2 project. Version 1 stores 2–20 runs. Version 2 stores one reviewed run at index 0 and requires a separate candidate. Critical indices start at 0. A critical miss blocks even if the reference already failed. Receipts number cases from 1 and may contain a SHA-256 digest per row. Handle receipts as private artifacts. Preserve the original trace separately.

JavaScript exposes the comparison functions in `src/index.js` and Ed25519 signing and verification in `src/receipt.js`. In Python import `check` from `memora_core` or `paired_receipt` from `memora_core.receipt`. Authentication requires a separately trusted verification key. A signed failure remains a failure. Verify the inputs, build and time window independently before releasing.

## Español

En Python la distribución se llama `memora-eval-core` y se importa con `import memora_core`.
Usa un entorno virtual propio para evitar conflictos de nombres. En npm el paquete se llama `memora-core`.

Instala desde los registros con `npm install memora-core@next` o
`python -m pip install memora-eval-core==0.2.0rc2`, o desde una copia local con
`npm install /ruta/a/memora-core` o `python -m pip install /ruta/a/memora-core`.
Los comandos instalados se llaman
`memora-core` y `memora-core-py`. Para ejecutar las pruebas de ambos lenguajes,
sigue los tres comandos de la sección de instalación.

Compara los mismos casos en el mismo orden. Usa los comandos de arriba para dos archivos JSON locales o para un proyecto con una versión candidata. Cada fila incluye `question`, `expected` y `actual`. El valor nulo representa abstención. Una regresión cuenta aunque suba el promedio. Un fallo crítico siempre bloquea. La versión 2 del proyecto acepta una sola referencia revisada y exige una candidata independiente.

El código 0 indica aprobación para los casos evaluados. Detén la publicación con 1 o 2. El comprobante enumera los resultados y admite una huella por caso. Conserva las trazas en privado. Verifica la firma con una clave pública de confianza y comprueba qué compilación, entradas y periodo cubre la evidencia.

## License / Licencia

Copyright 2026 Daniel Ramonfaur

[Apache License 2.0](LICENSE) · [Attributions / Atribuciones](NOTICE)

## Check source boundaries after reindexing

In this checkout, use `memora-gate check-scoped` or `assessScopedChange` when
each agent's reviewed registry entry lists **every** source it may receive.
For example, a sales assistant may cite the right price while another brand's
sheet enters its context at rank two. A correct structured answer alone
cannot rule that out. The optional check blocks any unlisted candidate top-k
source or final context source, including context added after reranking.
Keep separate agent identities for separate brands. Explicitly include shared
sources. The original check, explain and protect commands retain their existing
behavior. They cannot clear a scope violation.

Run a synthetic failure and repair locally with Node 22.13+ from this checkout:

```sh
node --test --test-name-pattern='scope|post-index' tests/gateCli.test.js
```

In your trusted index completion job, capture fresh traces from the new index,
including the entire delivered context and the structured answer. Keep the
approved registry independent of the candidate. Use stable opaque aliases.
See the fixture in tests/gateCli.test.js for the three input formats.
Use a private history directory outside the repository and a unique filename
per run. Supply the trusted build digest to the job.

```sh
node examples/after-reindex.mjs registry.json release.json answers.json "$BUILD_DIGEST" "$HISTORY_FILE"
```

Permit promotion only on exit 0 and PASS. Exit 1 blocks a violation. Exit 2
holds incomplete checks or a history write failure. Alert the release owner
on any nonzero exit. Compare the row numbers against the private input,
correct the index or context assembly and replay the same cases with fresh
observations. Keep both records. The local report is unsigned and contains
the build digest. Apply your retention policy. This checks supplied traces,
does not enforce runtime permissions, and cannot detect omitted sources,
shared aliases or an incorrectly approved registry. No webhook is installed.
