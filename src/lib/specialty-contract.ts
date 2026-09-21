export class SpecialtyError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export type Scope = {
  selections: { itemId: string; quantity: number }[];
  unlisted: { label: string; quantity: number }[];
  access: {
    pickup: "curbside" | "inside";
    stairs: number | null;
    carry: "under_50ft" | "50_to_100ft" | "over_100ft" | "unknown";
  };
  description: string;
};
export type PriceResult =
  | {
      status: "available";
      lowCents: number;
      highCents: number;
      currency: "USD";
      basis: "regional" | "company";
      pricingRevision: string;
      assumptions: string[];
      exclusions: string[];
    }
  | {
      status: "unavailable";
      reason: "no_rates" | "scope_review" | "stale_rates";
    };
export type EstimateSnapshot = {
  intakeId: string;
  revision: number;
  sourceSite: "junkremoval.net";
  zip: string;
  catalogRevision: string;
  scope: Scope;
  photoIds: string[];
  volumeLowCy: number | null;
  volumeHighCy: number | null;
  price: PriceResult;
};
export function object(raw: unknown, keys: string[]): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new SpecialtyError(422, "Expected an object");
  if (Object.keys(raw).some((k) => !keys.includes(k)))
    throw new SpecialtyError(422, "Unsupported field");
  return raw as Record<string, unknown>;
}
export function emptyScope(): Scope {
  return {
    selections: [],
    unlisted: [],
    access: { pickup: "curbside", stairs: 0, carry: "under_50ft" },
    description: "",
  };
}
export function parseScope(raw: unknown): Scope {
  const s = object(raw, ["selections", "unlisted", "access", "description"]);
  if (
    !Array.isArray(s.selections) ||
    !Array.isArray(s.unlisted) ||
    s.selections.length + s.unlisted.length > 100 ||
    typeof s.description !== "string" ||
    s.description.length > 2000
  )
    throw new SpecialtyError(422, "Invalid scope");
  const selections = s.selections.map((v) => {
    const i = object(v, ["itemId", "quantity"]);
    if (
      typeof i.itemId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(i.itemId) ||
      !Number.isInteger(i.quantity) ||
      Number(i.quantity) < 1 ||
      Number(i.quantity) > 100
    )
      throw new SpecialtyError(422, "Invalid item");
    return { itemId: i.itemId, quantity: Number(i.quantity) };
  });
  if (new Set(selections.map((i) => i.itemId)).size !== selections.length)
    throw new SpecialtyError(422, "Duplicate item");
  const unlisted = s.unlisted.map((v) => {
    const i = object(v, ["label", "quantity"]);
    if (
      typeof i.label !== "string" ||
      !i.label.trim() ||
      i.label.length > 150 ||
      !Number.isInteger(i.quantity) ||
      Number(i.quantity) < 1 ||
      Number(i.quantity) > 100
    )
      throw new SpecialtyError(422, "Invalid unlisted item");
    return { label: i.label.trim(), quantity: Number(i.quantity) };
  });
  const a = object(s.access, ["pickup", "stairs", "carry"]);
  if (
    !["curbside", "inside"].includes(String(a.pickup)) ||
    !["under_50ft", "50_to_100ft", "over_100ft", "unknown"].includes(
      String(a.carry),
    ) ||
    (a.stairs !== null &&
      (!Number.isInteger(a.stairs) ||
        Number(a.stairs) < 0 ||
        Number(a.stairs) > 20))
  )
    throw new SpecialtyError(422, "Invalid access details");
  return {
    selections,
    unlisted,
    description: s.description,
    access: a as Scope["access"],
  };
}
export function uuid(value: string) {
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      value,
    )
  )
    throw new SpecialtyError(422, "Invalid identifier");
  return value;
}
