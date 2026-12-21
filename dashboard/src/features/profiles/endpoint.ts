import type { Profile } from "../../api";

const WILDCARD_HOSTS = new Set(["", "0.0.0.0", "::", "[::]", "*"]);

/** The URL clients on the network use to reach a profile's server. */
export function endpointUrl(
  profile: Pick<Profile, "engine" | "host" | "port">,
  hostAddress: string | null | undefined,
): string {
  let host = WILDCARD_HOSTS.has(profile.host) ? hostAddress || "localhost" : profile.host;
  if (host.includes(":") && !host.startsWith("[")) host = `[${host}]`;
  // llama.cpp and tabbyAPI serve an OpenAI-compatible API under /v1.
  const path = profile.engine === "comfyui" ? "" : "/v1";
  return `http://${host}:${profile.port}${path}`;
}
