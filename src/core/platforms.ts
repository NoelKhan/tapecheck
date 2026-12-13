// Platform presets (presets/platforms.yaml, built into presets.json) and file naming.

export interface Source {
  url: string;
  title: string;
  page_modified: string | null;
  read: string;
}

export interface Platform {
  name: string;
  verified: string;
  max_size_mb: number | null;
  max_seconds: number | null;
  formats: { accepted: string[]; disputed: string[] };
  recommended: { height: number | null };
  naming: string;
  naming_source: string;
  hdr: "avoid" | null;
  notes: string;
  conflicts: string[];
  unconfirmed: string[];
  sources: Source[];
}

export type Platforms = Record<string, Platform>;

const REQUIRED = ["name", "verified", "max_size_mb", "max_seconds", "formats", "naming", "sources"];

/** Validate the parsed YAML; throws with every problem listed. Dates may arrive as Date objects. */
export function validatePlatforms(doc: unknown): Platforms {
  const errors: string[] = [];
  const root = (doc as { platforms?: Record<string, Record<string, unknown>> })?.platforms;
  if (!root || typeof root !== "object") throw new Error("platforms.yaml: missing top-level `platforms`");
  const out: Platforms = {};
  for (const [id, p] of Object.entries(root)) {
    for (const k of REQUIRED) if (!(k in p)) errors.push(`${id}: missing ${k}`);
    const iso = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v === null ? null : String(v));
    const verified = iso(p.verified);
    if (!verified || !/^\d{4}-\d{2}-\d{2}$/.test(verified)) errors.push(`${id}: verified must be YYYY-MM-DD`);
    const sources = ((p.sources as Record<string, unknown>[]) ?? []).map((s) => ({
      url: String(s.url),
      title: String(s.title ?? ""),
      page_modified: iso(s.page_modified ?? null),
      read: iso(s.read) ?? "",
    }));
    if (!sources.length) errors.push(`${id}: needs at least one source`);
    for (const s of sources) if (!/^https:\/\//.test(s.url)) errors.push(`${id}: source url must be https: ${s.url}`);
    const unconfirmed = (p.unconfirmed as string[]) ?? [];
    for (const k of ["max_size_mb", "max_seconds"]) {
      if (p[k] === null && !unconfirmed.includes(k)) errors.push(`${id}: ${k} is null but not listed as unconfirmed`);
    }
    const formats = (p.formats as Platform["formats"]) ?? { accepted: [], disputed: [] };
    out[id] = {
      name: String(p.name),
      verified: verified ?? "",
      max_size_mb: (p.max_size_mb as number | null) ?? null,
      max_seconds: (p.max_seconds as number | null) ?? null,
      formats: { accepted: formats.accepted ?? [], disputed: formats.disputed ?? [] },
      recommended: (p.recommended as Platform["recommended"]) ?? { height: null },
      naming: String(p.naming),
      naming_source: String(p.naming_source ?? "tapecheck default"),
      hdr: (p.hdr as "avoid" | null) ?? null,
      notes: String(p.notes ?? "").trim(),
      conflicts: (p.conflicts as string[]) ?? [],
      unconfirmed,
      sources,
    };
  }
  if (errors.length) throw new Error("platforms.yaml:\n  " + errors.join("\n  "));
  return out;
}

export interface NameFields {
  first?: string;
  last?: string;
  role?: string;
  project?: string;
  scene?: string;
  take?: string;
}

function slug(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ'’]/g, "") // accents and apostrophes: Zoë O'Brien -> Zoe OBrien
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Fill a naming template; empty fields drop out with their separator. Never returns "". */
export function fileName(template: string, fields: NameFields, ext = "mp4"): string {
  const parts = template.split(/(\{[a-z]+\})/).map((tok) => {
    const m = /^\{([a-z]+)\}$/.exec(tok);
    return m ? slug((fields as Record<string, string | undefined>)[m[1]] ?? "") : tok;
  });
  const name = parts
    .join("")
    .replace(/_{2,}/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "");
  return `${name || "self-tape"}.${ext}`;
}
