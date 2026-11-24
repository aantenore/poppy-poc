// How a size reads for people: "U" in the catalogue is one size for everyone.
export const ONE_SIZE = "U";
export const sizeText = (size: string | undefined): string => (size === ONE_SIZE ? "taglia unica" : (size ?? ""));
// Back to the catalogue's code: "taglia unica" (as the engine may write it) is "U".
export const sizeCode = (size: string): string => (/unica/i.test(size) ? ONE_SIZE : size.trim().toUpperCase());
