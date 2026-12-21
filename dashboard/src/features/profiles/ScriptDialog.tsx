import { SquareTerminal } from "lucide-react";
import { useState } from "react";

import { errorMessage } from "../../lib/format";

const PLACEHOLDER = `cd /srv/llama.cpp
CUDA_VISIBLE_DEVICES=0 \\
./build/bin/llama-server \\
  -m models/model.gguf \\
  -c 32768 --jinja \\
  --host 127.0.0.1 --port 8080`;

export function ScriptDialog({
  onImport,
  onCancel,
}: {
  onImport: (script: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [script, setScript] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  async function submit() {
    setReading(true);
    setError(null);
    try {
      await onImport(script);
    } catch (reason) {
      setError(errorMessage(reason));
      setReading(false);
    }
  }

  return (
    <div className="modal modal-open" role="dialog" aria-label="Paste launch script">
      <div className="modal-box max-w-3xl border border-zinc-700 bg-zinc-900">
        <div className="flex items-start gap-3">
          <SquareTerminal className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-bold text-zinc-100">Paste launch script</h3>
            <p className="mt-1 text-sm text-zinc-400">
              The script is read, not run. You can check the profile before saving it.
            </p>
            <textarea
              aria-label="Launch script"
              autoFocus
              className="textarea textarea-bordered mt-3 h-72 w-full whitespace-pre font-mono text-xs"
              onChange={(event) => setScript(event.target.value)}
              placeholder={PLACEHOLDER}
              spellCheck={false}
              value={script}
            />
            {error ? (
              <div className="alert alert-error mt-2 py-2 text-sm" role="alert">
                {error}
              </div>
            ) : null}
          </div>
        </div>
        <div className="modal-action">
          <button className="btn btn-sm btn-ghost" onClick={onCancel} type="button">
            Cancel
          </button>
          <button
            className="btn btn-sm btn-primary"
            disabled={reading || !script.trim()}
            onClick={() => void submit()}
            type="button"
          >
            Continue
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={onCancel} />
    </div>
  );
}
