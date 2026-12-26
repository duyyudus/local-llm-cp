# local-llm-cp

A small web control panel for running [llama.cpp](https://github.com/ggml-org/llama.cpp)
servers on a GPU machine. It replaces a folder of launch scripts and the two SSH windows
(one for `llama-server`, one for `nvtop`) with one page:

- **Profiles**: a saved server executable plus its arguments and environment variables.
  Create, edit, duplicate, delete, start and stop. Drag to reorder. Export to and import
  from JSON or a `.sh` launch script.
- **Console**: the live log of each running server, as you would see it in a terminal.
- **GPUs**: per-GPU VRAM and compute usage, temperature, power, and which running profile
  holds how much VRAM.
- **CPU and memory**: host CPU usage, RAM and swap, and the resident memory of each running
  profile, for models that are partly offloaded to the CPU.

## How it works

The app runs anywhere on your network and controls the GPU host over SSH. Nothing is
installed on the GPU host; it needs `bash`, `nvidia-smi`, a Linux `/proc`, and optionally
`curl` (used to tell "loading" from "ready").

Servers are started detached, so they keep running if the app restarts or the connection
drops. The app picks them up again when it comes back. Each profile logs to
`~/.local/state/local-llm-cp/<profile id>/server.log` on the GPU host, with the previous
five logs kept. Deleting a profile also deletes its log folder.

There is no login. Run it only on a network you trust.

## Run with Docker

```bash
cp .env.local.example .env.local
# edit .env.local: GPU_SSH_HOST, GPU_SSH_USER, and GPU_SSH_KEY_FILE or GPU_SSH_PASSWORD
./docker-build local --env-file .env.local
```

Then open `http://<docker host>:3050`. The API is published on port `8040`. Profiles are
stored in a SQLite file in the `llm-cp-data` Docker volume.

Authentication is by key, password, or both. `GPU_SSH_KEY_FILE` is a private key on the
Docker host whose public key is in the GPU host's `~/.ssh/authorized_keys`; leave it empty
and set `GPU_SSH_PASSWORD` to log in with the user's password instead. The password sits in
plain text in `.env.local`, so a key is the safer choice. Host key checking is off unless
`GPU_SSH_KNOWN_HOSTS` is set.

## Profiles

Common settings have their own fields: executable, model path, multimodal projector, draft
model, alias, host, port, context size, parallel streams and GPU layers. Anything else goes in
**Extra arguments**, one flag per line, so lines from an existing script can be pasted as they
are:

```
--flash-attn on \
--jinja
```

Use the `CUDA_VISIBLE_DEVICES` environment variable to pin a profile to specific GPUs. The
form shows the exact command that will be run.

A profile's **Engine** decides what is launched. Besides llama.cpp there is **ComfyUI**: pick
the ComfyUI repository folder instead of an executable and the server is started there as
`uv run main.py`, using the environment already installed in that folder. Its form offers the
common ComfyUI flags (VRAM mode, preview method, reserved VRAM, output, input and model path
config, and a few switches); the rest goes in **Extra arguments** as before. **uv executable**
defaults to `~/.local/bin/uv`; change it if uv is installed elsewhere on the GPU host.

**tabbyAPI** works the same way: pick the tabbyAPI repository folder and the server is started
with its `start.sh`. Its form has a **Config file**, passed as `--config` (relative paths
resolve from the repository); once the folder is set, the repository's `config*.yml` files are
listed for a one-click choice. Host, port, model name, max sequence length and GPU split are
form fields too. Priority, highest first:

1. The form fields and **Extra arguments** (extra arguments come last, so they win over a field).
2. The config file.
3. `TABBY_*` variables in the profile's environment, then the repository's `config.yml`, then
   tabbyAPI's defaults.

An empty field leaves the value to the config; the form shows that value greyed out, and Tab
in the empty field copies it in. A set value is never replaced. Port is the one field that
cannot stay empty, since the app needs it to check readiness and port conflicts. This relies on
tabbyAPI applying command line values on top of `--config`, which upstream tabbyAPI does not
do; it needs the `config-cli-overrides` change in the fork
(https://github.com/duyyudus/tabbyAPI). Run `start.sh` once by hand first so its interactive GPU
library prompt is answered and saved in `start_options.json`.

Several profiles can run at once as long as their ports differ. Editing a running profile
takes effect at its next start.

Profiles can be exported to a JSON file, one at a time or all together, and imported on
another install. The file holds launch settings only, including environment variables, so
check it for secrets before sharing. When an imported name already exists you choose
whether to skip it, keep both, or overwrite the existing profile. The same is available
from the API as `GET /profiles/export` and `POST /profiles/import?on_conflict=skip|rename|overwrite`.

### Launch scripts

A profile can also be created from an existing `.sh` launch script: choose the file with the
import button, or paste it with the terminal button next to it. The script is read, not run, and
opens as a new profile to check before saving. `cd`, variables, `export`, environment
prefixes, line continuations and redirects are understood; scripts that need a real shell
(command substitution, arrays, wildcards, `if`, pipes other than `tee`) are refused with the
reason. Settings without a form field become extra arguments. The launch command can be
`llama-server`, `uv run main.py` for ComfyUI or `start.sh` for tabbyAPI. **Export .sh** writes a
profile back as a script; the profile's notes are not included.

The API equivalents are `POST /profiles/parse-script` with `{"script": "...", "name": "..."}`,
which returns a body for `POST /profiles`, and `GET /profiles/<id>/script`.

## Development

Backend (Python 3.12, [uv](https://docs.astral.sh/uv/)):

```bash
cd llm-cp-server
cp .env.example .env      # set REMOTE_MODE=local to work without a GPU host
../run-server.sh           # API on port 8040, with auto-reload
uv run pytest
uv run ruff check .
```

Dashboard (Node 22):

```bash
cd dashboard
npm install
../run-ui.sh              # http://localhost:5173, calls the API on port 8040
npm run test
npm run lint
```

See [AGENTS.md](AGENTS.md) for the code layout and conventions.
