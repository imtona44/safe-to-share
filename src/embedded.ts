/** Unpacks a file that the build stored inside the page as a data URL. */
export const unpack = (dataUrl: string) =>
  Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(',') + 1)), (c) => c.charCodeAt(0))
