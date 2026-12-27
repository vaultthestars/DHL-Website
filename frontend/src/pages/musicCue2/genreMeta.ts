import type { ClusterNode } from "./types";

/**
 * Coarse meta-genres inferred from MusicBrainz tag substrings.
 * More specific patterns are tested first.
 */
export const MAIN_META_CLUSTERS = [
  "hip-hop / rap",
  "r&b / soul",
  "funk",
  "metal",
  "punk",
  "jazz",
  "blues",
  "country",
  "reggae / caribbean",
  "latin",
  "electronic / dance",
  "disco",
  "gospel / christian",
  "classical / soundtrack",
  "folk",
  "rock",
  "pop",
  "indie / alternative",
  "ambient / experimental",
  "world / afro",
] as const;

export type MetaGenreId = (typeof MAIN_META_CLUSTERS)[number];

const META_PATTERNS: Array<{ id: MetaGenreId; patterns: RegExp[] }> = [
  {
    id: "hip-hop / rap",
    patterns: [
      /\bhip[\s-]?hop\b/i,
      /\brap\b/i,
      /\btrap\b/i,
      /\bdrill\b/i,
      /\bgrime\b/i,
      /\bboom\s*bap\b/i,
    ],
  },
  {
    id: "r&b / soul",
    patterns: [
      /\br\s*&\s*b\b/i,
      /\brnb\b/i,
      /\bsoul\b/i,
      /\bmotown\b/i,
      /\bneo[\s-]?soul\b/i,
    ],
  },
  {
    id: "funk",
    patterns: [/\bfunk/i],
  },
  {
    id: "metal",
    patterns: [/\bmetal\b/i, /\bdjent\b/i],
  },
  {
    id: "punk",
    patterns: [/\bpunk\b/i],
  },
  {
    id: "jazz",
    patterns: [/\bjazz\b/i, /\bbebop\b/i],
  },
  {
    id: "blues",
    patterns: [/\bblues\b/i],
  },
  {
    id: "country",
    patterns: [/\bcountry\b/i, /\bamericana\b/i, /\bbluegrass\b/i],
  },
  {
    id: "reggae / caribbean",
    patterns: [/\breggae\b/i, /\bdancehall\b/i, /\bsoca\b/i, /\bdub\b/i],
  },
  {
    id: "latin",
    patterns: [
      /\blatin/i,
      /\breggaeton\b/i,
      /\bsalsa\b/i,
      /\bbossa\b/i,
      /\bcumbia\b/i,
      /\bmambo\b/i,
      /\btango\b/i,
    ],
  },
  {
    id: "electronic / dance",
    patterns: [
      /\belectronic\b/i,
      /\belectronica\b/i,
      /\bedm\b/i,
      /\bhouse\b/i,
      /\btechno\b/i,
      /\btrance\b/i,
      /\bdubstep\b/i,
      /\belectro\b/i,
      /\bidm\b/i,
      /\bsynthwave\b/i,
      /\bbreakcore\b/i,
      /\bchillwave\b/i,
      /\bindietronica\b/i,
      /\bchiptune\b/i,
    ],
  },
  {
    id: "disco",
    patterns: [/\bdisco\b/i],
  },
  {
    id: "gospel / christian",
    patterns: [/\bgospel\b/i, /\bchristian\b/i, /\bworship\b/i],
  },
  {
    id: "classical / soundtrack",
    patterns: [
      /\bclassical\b/i,
      /\borchestr/i,
      /\bopera\b/i,
      /\bbaroque\b/i,
      /\bsoundtrack\b/i,
      /\bvgm\b/i,
      /\bvideo game music\b/i,
    ],
  },
  {
    id: "folk",
    patterns: [/\bfolk\b/i, /singer[-\s]?songwriter/i],
  },
  {
    id: "rock",
    patterns: [
      /\brock\b/i,
      /\bshoegaze\b/i,
      /\bgrunge\b/i,
      /\bemo\b/i,
      /\bnew wave\b/i,
      /\bpsychedelia\b/i,
    ],
  },
  {
    id: "pop",
    patterns: [/\bpop\b/i, /\belectropop\b/i, /\bhyperpop\b/i],
  },
  {
    id: "indie / alternative",
    patterns: [/\bindie\b/i, /\balternative\b/i],
  },
  {
    id: "ambient / experimental",
    patterns: [
      /\bambient\b/i,
      /\bexperimental\b/i,
      /\bdrone\b/i,
      /\bnoise\b/i,
      /\bavant[-\s]?garde\b/i,
      /\blo-?fi\b/i,
      /\bchillout\b/i,
    ],
  },
  {
    id: "world / afro",
    patterns: [/\bafrican\b/i, /\bafro/i, /\bhighlife\b/i, /\bafrobeats\b/i, /\bworld\b/i],
  },
];

export const META_CLUSTER_PREFIX = "__meta__:";

export const isMetaClusterId = (id: string): boolean =>
  id.startsWith(META_CLUSTER_PREFIX);

export const metaIdFromClusterId = (id: string): string | null =>
  isMetaClusterId(id) ? id.slice(META_CLUSTER_PREFIX.length) : null;

/** Map a leaf genre label to a meta id, or null if it stays top-level. */
export const metaForGenre = (genre: string): MetaGenreId | null => {
  const name = genre.trim();
  if (!name || name.toLowerCase() === "unknown genre") {
    return null;
  }
  for (const { id, patterns } of META_PATTERNS) {
    if (patterns.some((re) => re.test(name))) {
      return id;
    }
  }
  return null;
};

const META_LABELS: Record<MetaGenreId, string> = {
  "hip-hop / rap": "Hip-Hop / Rap",
  "r&b / soul": "R&B / Soul",
  funk: "Funk",
  metal: "Metal",
  punk: "Punk",
  jazz: "Jazz",
  blues: "Blues",
  country: "Country",
  "reggae / caribbean": "Reggae / Caribbean",
  latin: "Latin",
  "electronic / dance": "Electronic / Dance",
  disco: "Disco",
  "gospel / christian": "Gospel / Christian",
  "classical / soundtrack": "Classical / Soundtrack",
  folk: "Folk",
  rock: "Rock",
  pop: "Pop",
  "indie / alternative": "Indie / Alternative",
  "ambient / experimental": "Ambient / Experimental",
  "world / afro": "World / Afro",
};

/**
 * Wrap leaf genre clusters in meta rings (≥2 children).
 * Singleton / unmatched genres stay as top-level leaves.
 */
export function attachGenreMetaClusters(
  leaves: ClusterNode[],
  now: number
): ClusterNode[] {
  const groups = new Map<MetaGenreId, ClusterNode[]>();
  const orphans: ClusterNode[] = [];

  for (const leaf of leaves) {
    if (isMetaClusterId(leaf.id)) {
      continue;
    }
    const meta = metaForGenre(leaf.id);
    if (!meta) {
      orphans.push({
        ...leaf,
        kind: "leaf",
        parentMetaId: null,
      });
      continue;
    }
    const list = groups.get(meta);
    if (list) {
      list.push(leaf);
    } else {
      groups.set(meta, [leaf]);
    }
  }

  const metas: ClusterNode[] = [];
  const nested: ClusterNode[] = [];

  for (const metaId of MAIN_META_CLUSTERS) {
    const children = groups.get(metaId);
    if (!children?.length) {
      continue;
    }
    if (children.length < 2) {
      orphans.push({
        ...children[0],
        kind: "leaf",
        parentMetaId: null,
      });
      continue;
    }

    let sx = 0;
    let sy = 0;
    let sz = 0;
    let members = 0;
    for (const child of children) {
      sx += child.x;
      sy += child.y;
      sz += child.z;
      members += child.memberCount;
    }
    const cx = sx / children.length;
    const cy = sy / children.length;
    const cz = sz / children.length;

    let reach = 0;
    for (const child of children) {
      const d = Math.hypot(child.x - cx, child.y - cy, child.z - cz);
      reach = Math.max(reach, d + child.radius);
    }

    const metaClusterId = `${META_CLUSTER_PREFIX}${metaId}`;
    metas.push({
      id: metaClusterId,
      label: META_LABELS[metaId],
      x: cx,
      y: cy,
      z: cz,
      radius: Math.max(48, reach + 28),
      memberCount: members,
      birth: now,
      kind: "meta",
      parentMetaId: null,
    });

    for (const child of children) {
      nested.push({
        ...child,
        kind: "leaf",
        parentMetaId: metaClusterId,
      });
    }
  }

  return [...metas, ...nested, ...orphans];
}
