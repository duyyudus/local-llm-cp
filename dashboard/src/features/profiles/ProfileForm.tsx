import { FolderOpen, Plus, Trash2, X } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import { api, type EngineDefaults } from "../../api";
import { Select } from "../../components/Select";
import { errorMessage } from "../../lib/format";
import { ContextSizeField } from "./ContextSizeField";
import { PathPicker } from "./PathPicker";
import { RepoConfigs } from "./RepoConfigs";
import {
  COMFY_PATHS,
  COMFY_PREVIEW_METHODS,
  COMFY_SWITCHES,
  COMFY_VRAM_MODES,
  DEFAULT_UV,
  ENGINES,
  payloadFromForm,
  llamaRunDirectory,
  resolvePath,
  validateForm,
  withEngine,
  type ComfyFormState,
  type TabbyFormState,
  type Engine,
  type ProfileFormState,
} from "./form";

type Picker = {
  title: string;
  directory: boolean;
  value: string;
  apply: (form: ProfileFormState, path: string) => ProfileFormState;
};

const EXTRA_ARGS_PLACEHOLDER: Record<Engine, string> = {
  "llama.cpp": "--flash-attn on\n--jinja",
  comfyui: "--cuda-device 0\n--use-pytorch-cross-attention\n--verbose DEBUG",
  tabbyapi: "--gpu-lib cu12\n--model-name Qwen3-32B-exl3",
};


export function ProfileForm({
  form,
  isNew,
  saving,
  error,
  setForm,
  onSave,
  onCancel,
}: {
  form: ProfileFormState;
  isNew: boolean;
  saving: boolean;
  error: string | null;
  setForm: (value: ProfileFormState) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const [picker, setPicker] = useState<Picker | null>(null);
  const [preview, setPreview] = useState("");
  const extraArgsRef = useRef<HTMLTextAreaElement>(null);

  // Fit the arguments to their text once on open; later resizing is left to the user.
  useLayoutEffect(() => {
    const area = extraArgsRef.current;
    if (!area) return;
    area.style.height = `${area.scrollHeight + area.offsetHeight - area.clientHeight}px`;
  }, []);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [tabbyDefaults, setTabbyDefaults] = useState<EngineDefaults | null>(null);
  const invalid = validateForm(form);

  function update<K extends keyof ProfileFormState>(key: K, value: ProfileFormState[K]) {
    setForm({ ...form, [key]: value });
  }

  function updateTabby<K extends keyof TabbyFormState>(key: K, value: TabbyFormState[K]) {
    setForm({ ...form, tabby: { ...form.tabby, [key]: value } });
  }

  function updateComfy<K extends keyof ComfyFormState>(key: K, value: ComfyFormState[K]) {
    setForm({ ...form, comfy: { ...form.comfy, [key]: value } });
  }

  // The backend owns quoting and flag names, so the preview comes from it.
  useEffect(() => {
    if (validateForm(form)) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api
        .previewCommand(payloadFromForm(form), controller.signal)
        .then((result) => {
          setPreview(result.command);
          setPreviewError(null);
        })
        .catch((reason) => {
          if (!controller.signal.aborted) setPreviewError(errorMessage(reason));
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [form]);

  // Whatever the profile leaves empty, tabbyAPI takes from its config files; show what that is.
  const tabbyRepo = form.engine === "tabbyapi" ? form.working_dir.trim() : "";
  const tabbyConfig = form.tabby.config.trim();
  const tabbyEnv = JSON.stringify(payloadFromForm(form).env);
  useEffect(() => {
    setTabbyDefaults(null);
    if (!tabbyRepo) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api
        .engineDefaults(
          {
            engine: "tabbyapi",
            working_dir: tabbyRepo,
            engine_options: tabbyConfig ? { config: tabbyConfig } : {},
            env: JSON.parse(tabbyEnv),
          },
          controller.signal,
        )
        .then(setTabbyDefaults)
        .catch(() => undefined);
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [tabbyRepo, tabbyConfig, tabbyEnv]);

  const pathField = (
    label: string,
    placeholder: string,
    value: string,
    apply: Picker["apply"],
    pickerTitle: string,
    directory = false,
    browseFrom = value,
  ) => (
    <label className="form-control sm:col-span-2" key={label}>
      <span className="label-text">{label}</span>
      <div className="flex gap-2">
        <input
          className="input input-bordered input-sm min-w-0 flex-1 font-mono text-xs"
          onChange={(event) => setForm(apply(form, event.target.value))}
          placeholder={placeholder}
          value={value}
        />
        <button
          className="btn btn-sm btn-outline shrink-0"
          onClick={() => setPicker({ title: pickerTitle, directory, value: browseFrom, apply })}
          type="button"
        >
          <FolderOpen className="h-4 w-4" />
          Browse
        </button>
      </div>
    </label>
  );

  // Tab in an empty field copies the config's value in.
  const configHint = (value: string, hint: string | undefined, fill: (hint: string) => void) => ({
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== "Tab" || event.shiftKey || !hint || value !== "") return;
      event.preventDefault();
      fill(hint);
    },
    placeholder: hint ? `${hint} (from config, Tab to use)` : undefined,
  });

  const tabby = form.engine === "tabbyapi";
  const hostAndPort = (
    <>
      <label className="form-control">
        <span className="label-text">Host</span>
        <input
          className="input input-bordered input-sm font-mono text-xs"
          onChange={(event) => update("host", event.target.value)}
          {...(tabby
            ? configHint(form.host, tabbyDefaults?.host, (value) => update("host", value))
            : {})}
          value={form.host}
        />
      </label>
      <label className="form-control">
        <span className="label-text">Port</span>
        <input
          className="input input-bordered input-sm font-mono text-xs"
          inputMode="numeric"
          onChange={(event) => update("port", event.target.value)}
          {...(tabby
            ? configHint(form.port, tabbyDefaults?.port?.toString(), (value) =>
                update("port", value),
              )
            : {})}
          value={form.port}
        />
      </label>
    </>
  );

  const llamaFields = (
    <>
      {pathField(
        "Working directory",
        "folder of the server executable",
        form.working_dir,
        (current, path) => ({ ...current, working_dir: path }),
        "Choose the working directory",
        true,
      )}
      <p className="-mt-2 text-xs text-zinc-500 sm:col-span-2">
        Relative paths in the executable and arguments below are resolved from here.
      </p>
      {pathField(
        "Server executable",
        "/path/to/llama-server",
        form.executable_path,
        (current, path) => ({ ...current, executable_path: path }),
        "Choose the server executable",
        false,
        resolvePath(form.working_dir, form.executable_path, true),
      )}
      {pathField(
        "Model path",
        "/path/to/model.gguf",
        form.model_path,
        (current, path) => ({ ...current, model_path: path }),
        "Choose a model file",
        false,
        resolvePath(llamaRunDirectory(form), form.model_path),
      )}
      {pathField(
        "Multimodal projector (--mmproj)",
        "/path/to/mmproj.gguf",
        form.mmproj_path,
        (current, path) => ({ ...current, mmproj_path: path }),
        "Choose a multimodal projector file",
        false,
        resolvePath(llamaRunDirectory(form), form.mmproj_path),
      )}
      {pathField(
        "Draft model path (-md)",
        "/path/to/draft-model.gguf",
        form.draft_model_path,
        (current, path) => ({ ...current, draft_model_path: path }),
        "Choose a draft model file",
        false,
        resolvePath(llamaRunDirectory(form), form.draft_model_path),
      )}
      <label className="form-control sm:col-span-2">
        <span className="label-text">Alias</span>
        <input
          className="input input-bordered input-sm"
          onChange={(event) => update("alias", event.target.value)}
          placeholder="model name reported by the API"
          value={form.alias}
        />
      </label>
      {hostAndPort}
      <ContextSizeField onChange={(value) => update("ctx_size", value)} value={form.ctx_size} />
      <label className="form-control">
        <span className="label-text">Parallel streams</span>
        <input
          className="input input-bordered input-sm font-mono text-xs"
          inputMode="numeric"
          onChange={(event) => update("n_parallel", event.target.value)}
          placeholder="llama.cpp default"
          title="Requests served at the same time (--parallel)"
          value={form.n_parallel}
        />
      </label>
      <label className="form-control">
        <span className="label-text">GPU layers</span>
        <input
          className="input input-bordered input-sm font-mono text-xs"
          inputMode="numeric"
          onChange={(event) => update("n_gpu_layers", event.target.value)}
          placeholder="llama.cpp default"
          value={form.n_gpu_layers}
        />
      </label>
    </>
  );

  const comfyFields = (
    <>
      {pathField(
        "ComfyUI directory",
        "/path/to/ComfyUI",
        form.working_dir,
        (current, path) => ({ ...current, working_dir: path }),
        "Choose the ComfyUI repository",
        true,
      )}
      <p className="-mt-2 text-xs text-zinc-500 sm:col-span-2">
        The repository that holds main.py. The server is started there with uv run, using the
        environment already installed in it.
      </p>
      {hostAndPort}
      <Select
        label="VRAM mode"
        mono
        onChange={(value) => updateComfy("vram_mode", value)}
        options={[
          { value: "", label: "automatic" },
          ...COMFY_VRAM_MODES.map((mode) => ({ value: mode, label: `--${mode}` })),
        ]}
        value={form.comfy.vram_mode}
      />
      <Select
        label="Preview method"
        mono
        onChange={(value) => updateComfy("preview_method", value)}
        options={[
          { value: "", label: "ComfyUI default" },
          ...COMFY_PREVIEW_METHODS.map((method) => ({ value: method, label: method })),
        ]}
        value={form.comfy.preview_method}
      />
      <label className="form-control">
        <span className="label-text">Reserved VRAM (GB)</span>
        <input
          className="input input-bordered input-sm font-mono text-xs"
          inputMode="decimal"
          onChange={(event) => updateComfy("reserve_vram", event.target.value)}
          placeholder="ComfyUI default"
          value={form.comfy.reserve_vram}
        />
      </label>
      <label className="form-control">
        <span className="label-text">uv executable</span>
        <input
          className="input input-bordered input-sm font-mono text-xs"
          onChange={(event) => update("executable_path", event.target.value)}
          placeholder={DEFAULT_UV}
          value={form.executable_path}
        />
      </label>
      {COMFY_PATHS.map(({ key, label, directory }) =>
        pathField(
          label,
          "ComfyUI default",
          form.comfy[key],
          (current, path) => ({ ...current, comfy: { ...current.comfy, [key]: path } }),
          `Choose the ${label.toLowerCase()}`,
          directory,
        ),
      )}
      <div className="grid gap-x-3 gap-y-1 sm:col-span-2 sm:grid-cols-2">
        {COMFY_SWITCHES.map(({ key, flag, hint }) => (
          <label className="flex cursor-pointer items-center gap-2 py-1" key={key} title={hint}>
            <input
              checked={form.comfy[key]}
              className="checkbox checkbox-sm"
              onChange={(event) => updateComfy(key, event.target.checked)}
              type="checkbox"
            />
            <span className="font-mono text-xs text-zinc-200">{flag}</span>
          </label>
        ))}
      </div>
    </>
  );

  // An empty field shows the config's value; Tab copies it in to start editing from it.
  const tabbyField = (
    key: Exclude<keyof TabbyFormState, "config">,
    label: string,
    fallback: string,
    { hint, wide = false, numeric = false, title }: {
      hint?: string;
      wide?: boolean;
      numeric?: boolean;
      title?: string;
    },
  ) => (
    <label className={wide ? "form-control sm:col-span-2" : "form-control"}>
      <span className="label-text">{label}</span>
      <input
        className="input input-bordered input-sm font-mono text-xs"
        inputMode={numeric ? "numeric" : undefined}
        onChange={(event) => updateTabby(key, event.target.value)}
        {...configHint(form.tabby[key], hint, (value) => updateTabby(key, value))}
        placeholder={hint ? `${hint} (from config, Tab to use)` : fallback}
        title={title}
        value={form.tabby[key]}
      />
    </label>
  );

  const tabbyFields = (
    <>
      {pathField(
        "tabbyAPI directory",
        "/path/to/tabbyAPI",
        form.working_dir,
        (current, path) => ({ ...current, working_dir: path }),
        "Choose the tabbyAPI repository",
        true,
      )}
      <p className="-mt-2 text-xs text-zinc-500 sm:col-span-2">
        The repository that holds start.sh. The server is started with that script, which sets
        up and activates the repository&apos;s venv.
      </p>
      {pathField(
        "Config file",
        "config.yml in the repository",
        form.tabby.config,
        (current, path) => ({ ...current, tabby: { ...current.tabby, config: path } }),
        "Choose a tabbyAPI config file",
      )}
      <RepoConfigs
        onChange={(value) => updateTabby("config", value)}
        repo={form.working_dir}
        value={form.tabby.config}
      />
      <p className="-mt-2 text-xs text-zinc-500 sm:col-span-2">
        Passed as --config; relative paths resolve from the repository. Every field below that is
        set overrides the file, and so do the extra arguments. Empty fields keep the
        file&apos;s value, shown greyed out; press Tab in one to copy it in.
      </p>
      {hostAndPort}
      {tabbyField("model_name", "Model name", "no model loaded at start", {
        wide: true,
        hint: tabbyDefaults?.model_name,
      })}
      {tabbyField("max_seq_len", "Max sequence length", "tabbyAPI default", {
        hint: tabbyDefaults?.max_seq_len?.toString(),
        numeric: true,
        title: "-1 takes the length from the model's config.json",
      })}
      {tabbyField("gpu_split", "GPU split (GB)", "automatic", {
        hint: tabbyDefaults?.gpu_split?.join(", "),
        title: "VRAM to use on each GPU, e.g. 20, 24",
      })}
    </>
  );

  const engineFields = { "llama.cpp": llamaFields, comfyui: comfyFields, tabbyapi: tabbyFields };

  return (
    <div
      className="fixed inset-0 z-30 flex justify-end lg:justify-start lg:pl-[calc(var(--sidebar)+0.25rem)]"
      role="dialog"
      aria-label="Profile editor"
    >
      <div className="absolute inset-0 bg-black/50" onClick={onCancel} />
      <form
        className="relative flex h-full w-full max-w-2xl flex-col border-l border-zinc-800 lg:border-l-0 lg:border-r bg-zinc-900 shadow-2xl"
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3">
          <h2 className="text-sm font-bold uppercase tracking-widest text-zinc-200">
            {isNew ? "New profile" : "Edit profile"}
          </h2>
          <button aria-label="Close" className="btn btn-sm btn-ghost" onClick={onCancel} type="button">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="form-control">
              <span className="label-text">Profile name</span>
              <input
                autoFocus
                className="input input-bordered input-sm"
                onChange={(event) => update("name", event.target.value)}
                value={form.name}
              />
            </label>
            <Select
              label="Engine"
              onChange={(value) => setForm(withEngine(form, value as Engine))}
              options={ENGINES}
              value={form.engine}
            />
            {engineFields[form.engine]}
          </div>

          <label className="form-control">
            <span className="label-text">Extra arguments</span>
            <textarea
              className="textarea textarea-bordered h-32 min-h-32 font-mono text-xs leading-5"
              onChange={(event) => update("extra_args", event.target.value)}
              placeholder={EXTRA_ARGS_PLACEHOLDER[form.engine]}
              ref={extraArgsRef}
              spellCheck={false}
              value={form.extra_args}
            />
            <span className="mt-1 text-xs text-zinc-500">
              One flag per line, as in a shell script. Trailing backslashes and # comments are
              ignored.
            </span>
          </label>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="label-text">Environment variables</span>
              <button
                className="btn btn-xs btn-ghost"
                onClick={() => update("env", [...form.env, { key: "", value: "" }])}
                type="button"
              >
                <Plus className="h-3.5 w-3.5" />
                Add variable
              </button>
            </div>
            {form.env.length === 0 ? (
              <p className="text-xs text-zinc-500">
                None. Use CUDA_VISIBLE_DEVICES to pin the server to specific GPUs.
              </p>
            ) : null}
            <div className="space-y-2">
              {form.env.map((row, index) => (
                <div className="flex gap-2" key={index}>
                  <input
                    aria-label="Variable name"
                    className="input input-bordered input-sm w-2/5 font-mono text-xs"
                    onChange={(event) =>
                      update(
                        "env",
                        form.env.map((item, i) =>
                          i === index ? { ...item, key: event.target.value } : item,
                        ),
                      )
                    }
                    placeholder="CUDA_VISIBLE_DEVICES"
                    value={row.key}
                  />
                  <input
                    aria-label="Variable value"
                    className="input input-bordered input-sm min-w-0 flex-1 font-mono text-xs"
                    onChange={(event) =>
                      update(
                        "env",
                        form.env.map((item, i) =>
                          i === index ? { ...item, value: event.target.value } : item,
                        ),
                      )
                    }
                    placeholder="0,1"
                    value={row.value}
                  />
                  <button
                    aria-label="Remove variable"
                    className="btn btn-sm btn-ghost"
                    onClick={() =>
                      update(
                        "env",
                        form.env.filter((_, i) => i !== index),
                      )
                    }
                    type="button"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <label className="form-control">
            <span className="label-text">Notes</span>
            <textarea
              className="textarea textarea-bordered h-16 text-sm"
              onChange={(event) => update("notes", event.target.value)}
              value={form.notes}
            />
          </label>

          <div>
            <span className="label-text">Command preview</span>
            <pre
              className="console-output mt-1 whitespace-pre-wrap break-all rounded-md border border-zinc-800 bg-zinc-950 p-3 text-zinc-300"
              data-testid="command-preview"
            >
              {invalid ? "Fill in the required fields to see the command." : preview}
            </pre>
            {previewError && !invalid ? (
              <p className="mt-1 text-xs text-error">{previewError}</p>
            ) : null}
          </div>
        </div>

        <div className="border-t border-zinc-800 px-5 py-3">
          {error ? <div className="alert alert-error mb-3 text-sm">{error}</div> : null}
          <div className="flex items-center justify-end gap-2">
            {invalid ? <span className="mr-auto text-xs text-zinc-500">{invalid}</span> : null}
            <button className="btn btn-sm btn-ghost" onClick={onCancel} type="button">
              Cancel
            </button>
            <button className="btn btn-sm btn-primary" disabled={saving || !!invalid} type="submit">
              {isNew ? "Create profile" : "Save changes"}
            </button>
          </div>
        </div>
      </form>

      {picker ? (
        <PathPicker
          directory={picker.directory}
          initialValue={picker.value}
          onCancel={() => setPicker(null)}
          onSelect={(path) => {
            setForm(picker.apply(form, path));
            setPicker(null);
          }}
          title={picker.title}
        />
      ) : null}
    </div>
  );
}
