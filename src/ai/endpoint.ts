/** A server on this computer, which may need no key. */
export function isLoopback(base: string) {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname);
  } catch {
    return false;
  }
}
export function endpoint(base: string) {
  const url = new URL(base);
  if (url.username || url.password || url.search || url.hash)
    throw new Error(
      "Use a base URL without credentials, query parameters, or a fragment.",
    );
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && isLoopback(base))
  )
    throw new Error("Use HTTPS, or HTTP on this device’s loopback address.");
  return url.href.replace(/\/+$/, "");
}
