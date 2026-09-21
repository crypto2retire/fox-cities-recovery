import type { Scope } from "./specialty-contract";
export function scopeDescription(scope: Scope) {
  return [
    "Request from JunkRemoval.net",
    ...scope.selections.map((i) => `${i.quantity} × ${i.itemId}`),
    ...scope.unlisted.map(
      (i) => `${i.quantity} × ${i.label} (company review required)`,
    ),
    `Pickup: ${scope.access.pickup}; stairs: ${scope.access.stairs ?? "not confirmed"}; carry: ${scope.access.carry}`,
    scope.description,
  ]
    .filter(Boolean)
    .join("\n");
}
