# Navalu NEO inference: Otari + llamafile

Navalu's own model gateway (CLAUDE.md §2, §12). The browser calls Otari at
`http://127.0.0.1:8042/api/v1`; only Otari can reach llamafile.

## First run

1. Download the model and Mozilla's CUDA backend into `models/` (both gitignored), and
   check them against the hashes below:

   ```sh
   cd infra/otari/models
   curl -fLO https://huggingface.co/mozilla-ai/llamafile_0.10/resolve/main/gpt-oss-20b-mxfp4.llamafile
   curl -fLO https://huggingface.co/mozilla-ai/llamafile_0.10/resolve/main/ggml-cuda.so
   sha256sum gpt-oss-20b-mxfp4.llamafile ggml-cuda.so
   ```

2. Make the keys: `./make-keys.sh` writes `key.env` (mode 600, gitignored).
3. Start: `docker compose -f infra/otari/docker-compose.yml up -d --build`
4. Check: `npm run test:integration`

The duty controller pastes `NAVALU_MISSION_KEY` from `key.env` into Navalu's settings panel.

## Pinned files

| File | Source | sha256 |
|---|---|---|
| `gpt-oss-20b-mxfp4.llamafile` | `huggingface.co/mozilla-ai/llamafile_0.10` (llamafile 0.10.7, Apache-2.0) | `d9d1a903449c43bb501fe028286bc94da02fd0aa1cbbe9f12e1527fc16015c79` |
| `ggml-cuda.so` | same repo | `749a4c91c341d2561753ecec4b601d1794e3a779de6128c77efb10327236badb` |
| Otari image | `mzdotai/otari:0.76.0` | |

## What it needs, and why

- **NVIDIA GPU with the NVIDIA container runtime.** Tested on an RTX 4090 (24 GB): the
  model uses about 13 GB with 4 slots of 16k context.
- **`ggml-cuda.so` next to the model.** llamafile 0.10 model files do not bundle the CUDA
  backend. Mozilla publishes it separately; llamafile loads it from the model's folder.
- **A Debian trixie image with a C compiler** (`llamafile/Dockerfile`). The CUDA library
  needs glibc 2.38 or later, and llamafile, a Cosmopolitan binary, loads native libraries
  on Linux through a helper it compiles with the system C compiler. Without one it
  says `dlopen() isn't supported on this platform` and runs on CPU.
- **`--gpu nvidia`** makes a missing GPU a hard error instead of a silent CPU fallback.

## Keys and budgets

| Key | Budget | Used by |
|---|---|---|
| `navalu-mission` (`NAVALU_MISSION_KEY`) | `mission-nv031`: 2,000 requests, 20M tokens, 14 days | Navalu's page |
| `integration-budget-test` (`OTARI_BUDGET_TEST_KEY`) | 2 requests a minute | `tests/integration/otari.test.ts` only |

Local inference is priced at $0, so caps count requests and tokens, not dollars. A refusal
is `403` with `Otari-Error-Code: budget_exceeded`. Otari exposes that header to the page
(`Access-Control-Expose-Headers`), and the JSON body repeats it as `code`.

The budget database lives in the `otari-data` volume, so restarts keep the spend.
`docker compose down -v` deletes it and resets every budget.

## Browser access

`cors_inference_origins` in `config.yml` lists the exact page origins allowed to call the
model endpoints with an API key. Any other origin gets no `Access-Control-Allow-Origin`,
so the browser blocks it. Add a new Navalu origin there, then restart Otari.

## Cloud failover (optional)

Uncomment a provider in `config.yml`, put its key in `key.env` and list it under the
`navalu-relief` policy's `on_failure`. Otari fails over only before the first response
byte, never in the middle of a tool loop.
