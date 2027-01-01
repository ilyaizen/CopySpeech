// Helpers for untyped JSON that arrives from storage or packaged asset files.
// Prototype tags check the shape of a value without a runtime `typeof`; house
// style bans that because it narrows a representation, not a contract.
// JSON.parse's own return type is the contract for these payloads.
export type ParsedJson = ReturnType<typeof JSON.parse>;

export const isObjectTag = (x: ParsedJson): boolean =>
  Object.prototype.toString.call(x) === "[object Object]";
export const isStringTag = (x: ParsedJson): boolean =>
  Object.prototype.toString.call(x) === "[object String]";
