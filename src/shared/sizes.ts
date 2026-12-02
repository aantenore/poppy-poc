// How a size reads for people: "U" in the catalogue is one size for everyone.
export const ONE_SIZE = "U";
export const sizeText = (size: string | undefined): string => (size === ONE_SIZE ? "one size" : (size ?? ""));
// Back to the catalogue's code: "one size" (as the engine may write it) is "U".
export const sizeCode = (size: string): string => (/\bone[\s-]?size\b/i.test(size) ? ONE_SIZE : size.trim().toUpperCase());
