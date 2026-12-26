import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Profile } from "./api";
import { App } from "./app/App";

class MockEventSource {
  static instances: MockEventSource[] = [];
  listeners: Record<string, ((event: MessageEvent) => void)[]> = {};
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(public url: string) {
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    (this.listeners[type] ??= []).push(listener);
  }

  emit(type: string, data: unknown) {
    for (const listener of this.listeners[type] ?? []) {
      listener({ data: JSON.stringify(data) } as MessageEvent);
    }
  }

  close() {
    this.closed = true;
  }

  static find(fragment: string): MockEventSource {
    const match = MockEventSource.instances.filter(
      (source) => source.url.includes(fragment) && !source.closed,
    );
    return match[match.length - 1];
  }
}

function makeProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: "prf_1",
    name: "qwen",
    engine: "llama.cpp",
    executable_path: "/opt/llama-server",
    working_dir: null,
    model_path: "/models/qwen-coder.gguf",
    mmproj_path: null,
    draft_model_path: null,
    alias: "qwen",
    host: "0.0.0.0",
    port: 8080,
    ctx_size: 32768,
    n_parallel: null,
    n_gpu_layers: null,
    engine_options: {},
    extra_args: [],
    env: {},
    notes: "",
    command: "/opt/llama-server --model /models/qwen-coder.gguf",
    run: { status: "stopped", pid: null, started_at: null, stopped_at: null, command_changed: false },
    created_at: "2026-10-04T00:00:00Z",
    updated_at: "2026-10-04T00:00:00Z",
    ...overrides,
  };
}

let profiles: Profile[] = [];
let hostConnected = true;
const calls: { method: string; path: string; body?: unknown }[] = [];

function mockFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const path = url.pathname;
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ method, path, body });
  const json = (data: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(data), { status }));

  if (path === "/host") {
    return json({
      mode: "ssh",
      target: "me@gpu:22",
      connected: hostConnected,
      error: null,
      gpu_error: null,
      address: "192.168.1.20",
    });
  }
  if (path === "/host/shutdown") {
    return Promise.resolve(new Response(null, { status: 204 }));
  }
  if (path === "/profiles/engine-defaults") {
    const config = (body.engine_options as { config?: string }).config;
    return json(
      config === "config_qwen.yml"
        ? { host: "0.0.0.0", port: 8001, model_name: "Qwen3-32B-exl3", max_seq_len: 32768 }
        : { host: "127.0.0.1", port: 5000 },
    );
  }
  if (path === "/host/browse" && url.searchParams.get("path") === "/srv/tabbyAPI") {
    return json({
      path: "/srv/tabbyAPI",
      parent: "/srv",
      entries: [
        { name: "configs", is_dir: true, size: null },
        { name: "config_qwen.yml", is_dir: false, size: 512 },
        { name: "config.yml", is_dir: false, size: 512 },
        { name: "start.sh", is_dir: false, size: 256 },
      ],
    });
  }
  if (path === "/host/browse") {
    return json({
      path: "/srv/ComfyUI",
      parent: "/srv",
      entries: [
        { name: "models", is_dir: true, size: null },
        { name: "main.py", is_dir: false, size: 1024 },
      ],
    });
  }
  if (path === "/profiles" && method === "GET") {
    return json({ items: profiles, total: profiles.length });
  }
  if (path === "/profiles/order") {
    profiles = (body.ids as string[]).map((id) => profiles.find((profile) => profile.id === id)!);
    return json({ items: profiles, total: profiles.length });
  }
  if (path === "/profiles/export") {
    const payloads = profiles.map(({ id, command, run, created_at, updated_at, ...rest }) => rest);
    return json({ format: "llm-cp-profiles", version: 1, exported_at: null, profiles: payloads });
  }
  if (path === "/profiles/parse-script") {
    if (body.script.includes("$MODEL")) {
      return json({ detail: "The script uses $MODEL, which it does not set" }, 422);
    }
    const { id, command, run, created_at, updated_at, ...payload } = makeProfile({
      name: body.name ?? "from-script",
      extra_args: ["--jinja", "-ts 1,1"],
    });
    return json(payload);
  }
  if (path.endsWith("/script")) {
    return Promise.resolve(new Response("#!/usr/bin/env bash\n/opt/llama-server\n"));
  }
  if (path === "/profiles/import") {
    return json({ created: ["gemma"], updated: [], skipped: ["qwen"] });
  }
  if (path === "/profiles/preview-command") {
    return json({ command: `${body.executable_path} --port ${body.port}`, argv: [] });
  }
  if (path === "/profiles" && method === "POST") {
    profiles = [...profiles, makeProfile({ ...body, id: "prf_new" })];
    return json(profiles[profiles.length - 1], 201);
  }
  if (path.endsWith("/start")) {
    if (profiles[0].port === 9999) return json({ detail: "Port 9999 is in use" }, 409);
    profiles = profiles.map((profile) => ({
      ...profile,
      run: { ...profile.run, status: "starting", pid: 4242, started_at: new Date().toISOString() },
    }));
    return json(profiles[0]);
  }
  if (path.endsWith("/stop")) {
    profiles = profiles.map((profile) => ({
      ...profile,
      run: { ...profile.run, status: "stopped", pid: null },
    }));
    return json(profiles[0]);
  }
  return json({ detail: "not mocked" }, 404);
}

beforeEach(() => {
  profiles = [];
  hostConnected = true;
  calls.length = 0;
  MockEventSource.instances = [];
  localStorage.clear();
  vi.stubGlobal("EventSource", MockEventSource);
  vi.stubGlobal("fetch", vi.fn(mockFetch));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(0), 0),
  );
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => window.clearTimeout(handle));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("App", () => {
  it("lists profiles with their settings and the host connection", async () => {
    profiles = [makeProfile()];
    render(<App />);
    const row = (await screen.findByText("qwen")).closest("li")!;
    expect(within(row).getByText("qwen-coder.gguf")).toBeInTheDocument();
    expect(within(row).getByText("0.0.0.0:8080")).toBeInTheDocument();
    expect(within(row).getByText("ctx 32768")).toBeInTheDocument();
    expect(within(row).getByText("stopped")).toBeInTheDocument();
    expect(await screen.findByText("me@gpu:22")).toBeInTheDocument();
  });

  it("copies the profile endpoint URL with the host address", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    vi.stubGlobal("isSecureContext", true);
    profiles = [makeProfile()];
    render(<App />);
    await screen.findByText("me@gpu:22");
    fireEvent.click(await screen.findByRole("button", { name: "Copy URL" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("http://192.168.1.20:8080/v1"));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("starts a profile and streams its log into the console", async () => {
    profiles = [makeProfile()];
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));
    await waitFor(() => expect(screen.getAllByText("loading").length).toBeGreaterThan(0));
    expect(calls.some((call) => call.path === "/profiles/prf_1/start")).toBe(true);

    const source = MockEventSource.find("/profiles/prf_1/logs/stream");
    act(() => {
      source.emit("reset", {});
      source.emit("lines", { lines: ["loading model", "server is listening"] });
    });
    await waitFor(() =>
      expect(screen.getByTestId("console-output")).toHaveTextContent(
        "loading model server is listening",
      ),
    );
    // A relaunch resets the view instead of appending to the old run's output.
    act(() => {
      source.emit("reset", {});
      source.emit("lines", { lines: ["second launch"] });
    });
    await waitFor(() =>
      expect(screen.getByTestId("console-output")).toHaveTextContent(/^second launch$/),
    );
  });

  it("asks for confirmation before stopping", async () => {
    profiles = [
      makeProfile({
        run: {
          status: "ready",
          pid: 4242,
          started_at: new Date().toISOString(),
          stopped_at: null,
          command_changed: true,
        },
      }),
    ];
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect(calls.some((call) => call.path.endsWith("/stop"))).toBe(false);
    expect(screen.getByText("Edited since launch. Restart to apply.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stop server" }));
    await waitFor(() => expect(calls.some((call) => call.path.endsWith("/stop"))).toBe(true));
    await screen.findByRole("button", { name: "Start" });
  });

  it("shuts the host down after confirmation", async () => {
    render(<App />);
    await screen.findByText("me@gpu:22");
    const button = screen.getByRole("button", { name: "Shut down host" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(calls.some((call) => call.path === "/host/shutdown")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Shut down" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Shutdown requested");
    expect(calls.some((call) => call.path === "/host/shutdown" && call.method === "POST")).toBe(
      true,
    );
  });

  it("disables the shutdown button while the host is offline", async () => {
    hostConnected = false;
    render(<App />);
    await screen.findByText(/me@gpu:22 offline/);
    expect(screen.getByRole("button", { name: "Shut down host" })).toBeDisabled();
  });

  it("shows the backend error when a start is refused", async () => {
    profiles = [makeProfile({ port: 9999 })];
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("qwen: Port 9999 is in use");
  });

  it("creates a profile from the form with a command preview", async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "New profile" }));
    const create = screen.getByRole("button", { name: "Create profile" });
    expect(create).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "new one" } });
    fireEvent.change(screen.getByPlaceholderText("/path/to/llama-server"), {
      target: { value: "/opt/llama-server" },
    });
    fireEvent.change(screen.getByLabelText("Port"), { target: { value: "9001" } });
    fireEvent.change(screen.getByLabelText("Extra arguments", { exact: false }), {
      target: { value: "--jinja\n--parallel 2" },
    });
    expect(create).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Extra arguments", { exact: false }), {
      target: { value: "--jinja" },
    });
    fireEvent.change(screen.getByLabelText("Parallel streams"), { target: { value: "2" } });
    fireEvent.change(screen.getByPlaceholderText("/path/to/mmproj.gguf"), {
      target: { value: "/models/mmproj.gguf" },
    });
    fireEvent.change(screen.getByPlaceholderText("/path/to/draft-model.gguf"), {
      target: { value: "/models/draft.gguf" },
    });
    fireEvent.click(screen.getByLabelText("Context size"));
    fireEvent.click(screen.getByRole("option", { name: "262144 (256K)" }));
    expect(screen.queryByLabelText("Custom context size")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("command-preview")).toHaveTextContent(
        "/opt/llama-server --port 9001",
      ),
    );
    fireEvent.click(create);
    await screen.findByText("new one");
    const created = calls.find((call) => call.method === "POST" && call.path === "/profiles");
    expect(created?.body).toMatchObject({
      name: "new one",
      port: 9001,
      model_path: null,
      mmproj_path: "/models/mmproj.gguf",
      draft_model_path: "/models/draft.gguf",
      ctx_size: 262144,
      n_parallel: 2,
      extra_args: ["--jinja"],
    });
  });

  it("takes any context size through the custom choice", async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "New profile" }));
    const select = screen.getByLabelText("Context size");
    expect(select).toHaveTextContent("model default");
    fireEvent.click(select);
    fireEvent.click(screen.getByRole("option", { name: "custom" }));
    const input = screen.getByLabelText("Custom context size");
    fireEvent.change(input, { target: { value: "8192" } });
    expect(input).toHaveValue("8192");
    // Typing a listed size does not close the field.
    fireEvent.change(input, { target: { value: "131072" } });
    expect(input).toBeInTheDocument();
    expect(select).toHaveTextContent("custom");
    fireEvent.click(select);
    fireEvent.click(screen.getByRole("option", { name: "model default" }));
    expect(input).not.toBeInTheDocument();
  });

  it("creates a ComfyUI profile from a repository folder", async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "New profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "comfy" } });
    fireEvent.click(screen.getByLabelText("Engine"));
    fireEvent.click(screen.getByRole("option", { name: "ComfyUI" }));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.queryByText("Model path")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Port")).toHaveValue("8188");
    expect(screen.getByLabelText("uv executable")).toHaveValue("");
    const create = screen.getByRole("button", { name: "Create profile" });
    expect(create).toBeDisabled();

    const directory = screen.getByPlaceholderText("/path/to/ComfyUI");
    fireEvent.click(within(directory.parentElement as HTMLElement).getByText("Browse"));
    const picker = await screen.findByRole("dialog", { name: "Choose the ComfyUI repository" });
    // Only folders can be picked, so the files in one are not selectable.
    expect((await within(picker).findByText("main.py")).closest("button")).toBeDisabled();
    fireEvent.click(within(picker).getByRole("button", { name: "Use this folder" }));
    expect(directory).toHaveValue("/srv/ComfyUI");

    fireEvent.click(screen.getByLabelText("VRAM mode"));
    fireEvent.click(screen.getByRole("option", { name: "--lowvram" }));
    expect(screen.getByLabelText("VRAM mode")).toHaveTextContent("--lowvram");
    fireEvent.click(screen.getByLabelText("--fast"));
    expect(screen.getByLabelText("--enable-manager").closest("label")).toHaveAttribute(
      "title",
      "Turn on ComfyUI-Manager",
    );
    await waitFor(() =>
      expect(screen.getByTestId("command-preview")).toHaveTextContent(
        "~/.local/bin/uv --port 8188",
      ),
    );
    fireEvent.click(create);
    await screen.findByText("comfy");
    const created = calls.find((call) => call.method === "POST" && call.path === "/profiles");
    expect(created?.body).toMatchObject({
      name: "comfy",
      engine: "comfyui",
      executable_path: "~/.local/bin/uv",
      working_dir: "/srv/ComfyUI",
      port: 8188,
      model_path: null,
      engine_options: { vram_mode: "lowvram", fast: true },
    });
  });

  it("creates a tabbyAPI profile whose fields override its config file", async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "New profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "tabby" } });
    fireEvent.click(screen.getByLabelText("Engine"));
    fireEvent.click(screen.getByRole("option", { name: "tabbyAPI" }));
    expect(screen.queryByText("Model path")).not.toBeInTheDocument();
    const host = screen.getByLabelText("Host");
    const port = screen.getByLabelText("Port");
    expect(port).toHaveValue("");
    fireEvent.change(screen.getByPlaceholderText("/path/to/tabbyAPI"), {
      target: { value: "/srv/tabbyAPI" },
    });
    // Empty host and port show what tabbyAPI would use, and stay empty until Tab copies it in.
    await waitFor(() =>
      expect(port).toHaveAttribute("placeholder", "5000 (from config, Tab to use)"),
    );
    expect(host).toHaveAttribute("placeholder", "127.0.0.1 (from config, Tab to use)");
    expect(port).toHaveValue("");
    expect(screen.getByText("Port is required; press Tab in it to use the config's")).toBeVisible();

    // The repository's config files are offered for a one-click choice.
    const qwen = await screen.findByRole("button", { name: "config_qwen.yml" });
    expect(
      screen.getAllByRole("button", { pressed: false }).map((button) => button.textContent),
    ).toEqual(["config.yml", "config_qwen.yml"]);
    fireEvent.click(qwen);
    expect(screen.getByPlaceholderText("config.yml in the repository")).toHaveValue(
      "config_qwen.yml",
    );
    expect(qwen).toHaveAttribute("aria-pressed", "true");
    // The hints follow the chosen config.
    await waitFor(() =>
      expect(port).toHaveAttribute("placeholder", "8001 (from config, Tab to use)"),
    );
    expect(fireEvent.keyDown(port, { key: "Tab" })).toBe(false);
    expect(port).toHaveValue("8001");
    expect(screen.getByLabelText("Model name")).toHaveAttribute(
      "placeholder",
      "Qwen3-32B-exl3 (from config, Tab to use)",
    );
    expect(screen.getByLabelText("Max sequence length")).toHaveAttribute(
      "placeholder",
      "32768 (from config, Tab to use)",
    );
    // Tab copies the config's value into an empty field; once filled, Tab moves on as usual.
    const seqLen = screen.getByLabelText("Max sequence length");
    expect(fireEvent.keyDown(seqLen, { key: "Tab" })).toBe(false);
    expect(seqLen).toHaveValue("32768");
    expect(fireEvent.keyDown(seqLen, { key: "Tab" })).toBe(true);
    fireEvent.change(seqLen, { target: { value: "" } });
    expect(fireEvent.keyDown(seqLen, { key: "Tab", shiftKey: true })).toBe(true);
    expect(seqLen).toHaveValue("");
    expect(fireEvent.keyDown(screen.getByLabelText("GPU split (GB)"), { key: "Tab" })).toBe(true);

    // A set value is never replaced by the config.
    fireEvent.change(port, { target: { value: "9000" } });
    fireEvent.click(qwen);
    await waitFor(() =>
      expect(host).toHaveAttribute("placeholder", "127.0.0.1 (from config, Tab to use)"),
    );
    expect(port).toHaveValue("9000");
    fireEvent.click(qwen);
    await waitFor(() =>
      expect(host).toHaveAttribute("placeholder", "0.0.0.0 (from config, Tab to use)"),
    );

    fireEvent.change(screen.getByLabelText("Model name"), { target: { value: "GLM" } });
    fireEvent.change(screen.getByLabelText("GPU split (GB)"), { target: { value: "20, 24" } });
    fireEvent.click(screen.getByRole("button", { name: "Create profile" }));
    await screen.findByText("tabby");
    const created = calls.find((call) => call.method === "POST" && call.path === "/profiles");
    expect(created?.body).toMatchObject({
      name: "tabby",
      engine: "tabbyapi",
      executable_path: "start.sh",
      working_dir: "/srv/tabbyAPI",
      // Left empty, the host is not passed and comes from the config.
      host: "",
      port: 9000,
      engine_options: { config: "config_qwen.yml", model_name: "GLM", gpu_split: [20, 24] },
    });
  });

  it("reorders profiles by dragging or with the arrow keys", async () => {
    profiles = ["a", "b", "c"].map((name) => makeProfile({ id: `prf_${name}`, name }));
    const names = () =>
      screen
        .getAllByRole("button", { name: /^Reorder / })
        .map((handle) => handle.getAttribute("aria-label")!.slice("Reorder ".length));
    const orders = () =>
      calls.filter((call) => call.path === "/profiles/order").map((call) => call.body);
    render(<App />);
    const handle = await screen.findByRole("button", { name: "Reorder a" });
    const target = screen.getByText("c").closest("li")!;
    target.getBoundingClientRect = () => ({ top: 100, height: 40 }) as DOMRect;
    const dataTransfer = { setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: "" };

    fireEvent.dragStart(handle, { dataTransfer });
    // jsdom has no DragEvent, so the pointer position has to be set by hand.
    const over = createEvent.dragOver(target, { dataTransfer });
    Object.defineProperty(over, "clientY", { value: 130 });
    fireEvent(target, over);
    expect(screen.getByTestId("drop-indicator")).toHaveClass("bottom-0");
    fireEvent.drop(target, { dataTransfer });
    fireEvent.dragEnd(handle, { dataTransfer });
    // The list moves at once, without waiting for the API.
    expect(names()).toEqual(["b", "c", "a"]);
    expect(screen.queryByTestId("drop-indicator")).not.toBeInTheDocument();
    await waitFor(() => expect(orders()).toEqual([{ ids: ["prf_b", "prf_c", "prf_a"] }]));

    fireEvent.keyDown(screen.getByRole("button", { name: "Reorder c" }), { key: "ArrowUp" });
    await waitFor(() => expect(orders()[1]).toEqual({ ids: ["prf_c", "prf_b", "prf_a"] }));
    expect(names()).toEqual(["c", "b", "a"]);
    // Nothing is sent for a move past either end of the list.
    fireEvent.keyDown(screen.getByRole("button", { name: "Reorder c" }), { key: "ArrowUp" });
    expect(orders()).toHaveLength(2);
  });

  it("exports all profiles to a JSON download", async () => {
    profiles = [makeProfile()];
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => (blobs.push(blob), "blob:export"));
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<App />);
    await screen.findByText("qwen");
    fireEvent.click(screen.getByRole("button", { name: "Export all profiles" }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    const exported = JSON.parse(await blobs[0].text());
    expect(exported.format).toBe("llm-cp-profiles");
    expect(exported.profiles[0]).toMatchObject({ name: "qwen", port: 8080 });
    expect(exported.profiles[0]).not.toHaveProperty("id");
    click.mockRestore();
  });

  it("asks how to handle existing profiles before importing", async () => {
    profiles = [makeProfile()];
    render(<App />);
    await screen.findByText("qwen");
    const document = {
      format: "llm-cp-profiles",
      version: 1,
      profiles: [{ name: "qwen" }, { name: "gemma" }],
    };
    fireEvent.change(screen.getByTestId("import-file"), {
      target: { files: [new File([JSON.stringify(document)], "profiles.json")] },
    });
    const dialog = await screen.findByRole("dialog", { name: "Import profiles" });
    expect(dialog).toHaveTextContent("1 of 2 profiles in this file already exist");
    expect(calls.some((call) => call.path === "/profiles/import")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Skip existing" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Import finished: 1 created, 1 skipped.",
    );
    const imported = calls.find((call) => call.path === "/profiles/import");
    expect(imported?.body).toMatchObject({ profiles: [{ name: "qwen" }, { name: "gemma" }] });
  });

  it("exports a profile as a launch script", async () => {
    profiles = [makeProfile({ name: "my qwen" })];
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => (blobs.push(blob), "blob:script"));
    URL.revokeObjectURL = vi.fn();
    let fileName = "";
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        fileName = this.download;
      });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Export .sh" }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(fileName).toBe("my-qwen.sh");
    expect(await blobs[0].text()).toContain("/opt/llama-server");
    click.mockRestore();
  });

  it("opens an imported .sh file as a new profile to review", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Import profiles" });
    fireEvent.change(screen.getByTestId("import-file"), {
      target: { files: [new File(["./llama-server --jinja"], "muse.sh")] },
    });
    expect(await screen.findByDisplayValue("muse")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "New profile" })).toBeInTheDocument();
    expect(calls.some((call) => call.path === "/profiles" && call.method === "POST")).toBe(false);
  });

  it("keeps a pasted script open when it cannot be read", async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Paste launch script" }));
    const dialog = screen.getByRole("dialog", { name: "Paste launch script" });
    const script = within(dialog).getByRole("textbox", { name: "Launch script" });
    fireEvent.change(script, { target: { value: "./llama-server -m $MODEL" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("uses $MODEL");
    fireEvent.change(script, { target: { value: "./llama-server --jinja" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    expect(await screen.findByDisplayValue("from-script")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Paste launch script" })).toBeNull();
  });

  it("rejects a file that is not a profile export", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Import profiles" });
    fireEvent.change(screen.getByTestId("import-file"), {
      target: { files: [new File(["{}"], "other.json")] },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Import: The file is not a profile export",
    );
  });

  it("renders GPU meters from the stream", async () => {
    render(<App />);
    await screen.findByText("Waiting for GPU data", { exact: false }).catch(() => null);
    const gpu = {
      index: 0,
      uuid: "GPU-a",
      name: "NVIDIA GeForce RTX 3090",
      memory_used_mb: 12288,
      memory_total_mb: 24576,
      utilization_pct: 87,
      temperature_c: 71,
      power_w: 312,
      processes: [{ pid: 4242, used_mb: 11264, profile_id: "prf_1", profile_name: "qwen" }],
    };
    act(() => {
      MockEventSource.find("/host/stream").emit("gpu_history", {
        snapshots: [{ ts: 1, gpus: [gpu] }],
      });
    });
    expect(screen.getByText("GeForce RTX 3090", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("12.0 / 24.0 GiB")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Compute 87%" })).toHaveAttribute(
      "aria-valuenow",
      "87",
    );
    expect(screen.getByText("11.0 GiB")).toBeInTheDocument();
  });

  it("renders CPU and memory meters next to the GPUs", async () => {
    render(<App />);
    expect(await screen.findAllByText("Connecting to the API")).toHaveLength(2);
    const system = {
      ts: 1,
      cpu_name: "AMD Ryzen 9 5950X 16-Core Processor",
      cpu_threads: 32,
      cpu_utilization_pct: 42.4,
      memory_used_mb: 49152,
      memory_total_mb: 65536,
      swap_used_mb: 1024,
      swap_total_mb: 8192,
      processes: [{ pid: 4242, rss_mb: 21504, profile_id: "prf_1", profile_name: "qwen" }],
    };
    const source = MockEventSource.find("/host/stream");
    act(() => {
      source.emit("system_history", { snapshots: [system] });
      source.emit("system_snapshot", { ...system, ts: 2, cpu_utilization_pct: 90 });
    });
    expect(screen.getByText("AMD Ryzen 9 5950X 16-Core Processor")).toBeInTheDocument();
    expect(screen.getByText("48.0 / 64.0 GiB")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "CPU 90%" })).toHaveAttribute(
      "aria-valuenow",
      "90",
    );
    expect(screen.getByText("swap 1.0 / 8.0 GiB", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("21.0 GiB")).toBeInTheDocument();
    // The GPU side reports its own failure without hiding the system card.
    act(() => source.emit("gpu_status", { error: "nvidia-smi failed: not found" }));
    expect(screen.getByText("nvidia-smi failed: not found")).toBeInTheDocument();
    expect(screen.getByText("48.0 / 64.0 GiB")).toBeInTheDocument();
  });
});
