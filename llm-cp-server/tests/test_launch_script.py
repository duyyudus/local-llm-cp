from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from api_server.app.remote.launch_script import parse_script, read_launch, render_script
from api_server.app.schemas import ProfileCreate

MUSE = r"""
cd /mnt/data/yllama.cpp
M=models/Muse-30B-GGUF
CUDA_DEVICE_ORDER=PCI_BUS_ID CUDA_VISIBLE_DEVICES=1,2 \
./build/bin/llama-server \
  -m $M/Muse-30B-Q6_K_XL.gguf \
  --mmproj $M/mmproj-Q8_0.gguf -mmdev CUDA1 \
  --spec-type draft-dflash --spec-draft-n-max 7 -md models/draft.gguf -ngld all -devd CUDA0 \
  -ngl all -sm tensor -ts 1,1 -fa on -fit off \
  -c 524288 -np 1 --jinja \
  --temp 1.0 \
  --host 127.0.0.1 --port 8080
"""


def test_parse_llama_script() -> None:
    assert parse_script(MUSE) == {
        "name": "Muse-30B-Q6_K_XL",
        "engine": "llama.cpp",
        "executable_path": "/mnt/data/yllama.cpp/build/bin/llama-server",
        "working_dir": "/mnt/data/yllama.cpp",
        "model_path": "models/Muse-30B-GGUF/Muse-30B-Q6_K_XL.gguf",
        "mmproj_path": "models/Muse-30B-GGUF/mmproj-Q8_0.gguf",
        "draft_model_path": "models/draft.gguf",
        "alias": None,
        "host": "127.0.0.1",
        "port": 8080,
        "ctx_size": 524288,
        "n_parallel": 1,
        # `-ngl all` is not a number, so it stays an argument.
        "n_gpu_layers": None,
        "extra_args": [
            "-mmdev CUDA1",
            "--spec-type draft-dflash",
            "--spec-draft-n-max 7",
            "-ngld all",
            "-devd CUDA0",
            "-ngl all",
            "-sm tensor",
            "-ts 1,1",
            "-fa on",
            "-fit off",
            "--jinja",
            "--temp 1.0",
        ],
        "env": {"CUDA_DEVICE_ORDER": "PCI_BUS_ID", "CUDA_VISIBLE_DEVICES": "1,2"},
    }


@pytest.mark.parametrize(
    "script",
    [
        MUSE.replace("./build/bin/llama-server", "printf '%s\\n'"),
        "A='x y'; B=\"$A\"z\nprintf '%s\\n' $A \"$B\" a${A}b \"it's \\$5\" '' \\# a\\ b # no",
        'P=${P:-9}; export Q="1 $P"\nexec env R=2 printf \'%s\\n\' --p ${P} "$Q" 2>&1 $@ &\nwait',
        "T=' a b '; printf '%s\\n' x${T}y ~/m --dir=~/m \"~/q\" $HOME/z a#b 5 2>/dev/null",
    ],
)
def test_expansion_matches_bash(script: str) -> None:
    home = "/home/tester"
    env = {"HOME": home, "PATH": "/usr/bin:/bin"}
    # The cd target does not exist here and does not affect expansion.
    runnable = script.replace("cd /mnt/data/yllama.cpp", "cd /")
    ran = subprocess.run(["bash", "-c", runnable], env=env, capture_output=True, text=True)
    launch = read_launch(script.replace("printf", "server").replace("%s\\n", "fmt"), home)
    assert launch.argv[:2] == ["server", "fmt"]
    assert launch.argv[2:] == ran.stdout.split("\n")[:-1]


def test_script_boilerplate_is_understood() -> None:
    launch = read_launch(
        '#!/bin/bash\r\nset -euo pipefail\nexport CUDA_VISIBLE_DEVICES=0\nPORT="${1:-9000}"\n'
        'cd ~/llama.cpp || exit 1\ncd build && A=1 nohup ./llama-server --port "$PORT" "$@" '
        "2>&1 | tee server.log\n",
        "/home/me",
    )
    assert launch.argv == ["./llama-server", "--port", "9000"]
    assert launch.env == {"CUDA_VISIBLE_DEVICES": "0", "A": "1"}
    assert launch.cwd == "/home/me/llama.cpp/build"


@pytest.mark.parametrize(
    ("script", "message"),
    [
        ("", "does not launch anything"),
        ("./llama-server -m $MODEL", r"uses \$MODEL"),
        ("./llama-server -m $(ls *.gguf)", "Command substitution"),
        ("./llama-server -m models/*.gguf", "Wildcards"),
        ("ARGS=(-c 1)\n./llama-server", "Arrays"),
        ("./a --x\n./b --y", "exactly one launch command, found: ./a, ./b"),
        ("./llama-server --x 'open", "unclosed single quote"),
        ('./llama-server --x "open', "unclosed double quote"),
        ("./llama-server --x 'a\nb'", "several lines"),
        ("./llama-server --port high", "value of --port"),
        ("numactl --all ./llama-server", "through numactl"),
        ("python main.py", "Cannot tell what"),
    ],
)
def test_unsupported_scripts_are_refused(script: str, message: str) -> None:
    with pytest.raises(ValueError, match=message):
        parse_script(script)


def test_repeated_flags_keep_the_last_value() -> None:
    values = parse_script("llama-server -c 1 -ngl 9 -c 2 -ngl all")
    assert (values["ctx_size"], values["n_gpu_layers"]) == (2, None)
    assert values["extra_args"] == ["-ngl 9", "-ngl all"]
    assert (values["host"], values["port"], values["working_dir"]) == ("127.0.0.1", 8080, None)


PROFILES = [
    {
        "executable_path": "/opt/my llama/llama-server",
        "working_dir": "/srv/models",
        "model_path": "it's $HOME.gguf",
        "mmproj_path": "my mmproj.gguf",
        "draft_model_path": "draft.gguf",
        "alias": "q",
        "ctx_size": 0,
        "n_parallel": 4,
        "n_gpu_layers": -1,
        "extra_args": ["--jinja", "--chat-template 'a b'", "--seed -1"],
        "env": {"CUDA_VISIBLE_DEVICES": "0,1", "NOTE": "a $b"},
    },
    {
        "engine": "comfyui",
        "executable_path": "uv",
        "working_dir": "/srv/ComfyUI",
        "port": 8188,
        "engine_options": {"vram_mode": "lowvram", "reserve_vram": 1.5, "fast": True},
        "extra_args": ["--cuda-device 0"],
    },
    {
        "engine": "tabbyapi",
        "executable_path": "start.sh",
        "working_dir": "/srv/tabbyAPI",
        "port": 5000,
        "engine_options": {"config": "q.yml", "max_seq_len": -1, "gpu_split": [20.5, 24.0]},
        "extra_args": ["--gpu-lib cu12"],
    },
]


@pytest.mark.parametrize("fields", PROFILES, ids=["llama.cpp", "comfyui", "tabbyapi"])
def test_exported_script_imports_to_the_same_profile(fields: dict[str, object]) -> None:
    profile = ProfileCreate(name="p", **fields)
    script = render_script(profile)
    assert subprocess.run(["bash", "-n"], input=script, text=True).returncode == 0
    assert ProfileCreate(**parse_script(script, "p")) == profile


def test_render_script() -> None:
    profile = ProfileCreate(
        name="p", executable_path="/opt/llama-server", extra_args=["-ts 1,1 -fa on"], env={"A": "1"}
    )
    assert render_script(profile) == (
        "#!/usr/bin/env bash\ncd /opt || exit 1\nA=1 \\\n/opt/llama-server \\\n"
        "  --host 0.0.0.0 \\\n  --port 8080 \\\n  -ts 1,1 \\\n  -fa on\n"
    )


async def test_script_endpoints(client, tmp_path: Path) -> None:
    parsed = await client.post("/profiles/parse-script", json={"script": MUSE, "name": "muse"})
    assert parsed.status_code == 200, parsed.text
    # Parsing only reads; saving is a separate step.
    assert (await client.get("/profiles")).json()["total"] == 0
    created = (await client.post("/profiles", json=parsed.json())).json()
    script = await client.get(f"/profiles/{created['id']}/script")
    assert script.headers["content-type"].startswith("text/x-shellscript")
    again = await client.post(
        "/profiles/parse-script", json={"script": script.text, "name": "muse"}
    )
    assert again.json() == parsed.json()

    home = await client.post("/profiles/parse-script", json={"script": "~/llama-server --jinja"})
    assert home.json()["executable_path"] == str(Path.home() / "llama-server")
    bad = await client.post("/profiles/parse-script", json={"script": "llama-server --port 70000"})
    assert bad.status_code == 422
    assert bad.json()["detail"].startswith("port: ")
    assert (await client.get("/profiles/prf_nope/script")).status_code == 404


async def test_tabby_port_comes_from_its_config(client, tmp_path: Path) -> None:
    (tmp_path / "q.yml").write_text("network:\n  port: 5123\n")
    script = f"cd {tmp_path}\n./start.sh --config q.yml"
    parsed = (await client.post("/profiles/parse-script", json={"script": script})).json()
    assert (parsed["engine"], parsed["port"], parsed["host"]) == ("tabbyapi", 5123, "")
    assert parsed["engine_options"] == {"config": "q.yml"}
    (tmp_path / "q.yml").unlink()
    missing = await client.post("/profiles/parse-script", json={"script": script})
    assert missing.status_code == 422
    assert "add --port" in missing.json()["detail"]
