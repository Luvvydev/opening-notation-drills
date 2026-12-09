export function publicProfileUrl(username) {
  return `/u/?username=${encodeURIComponent(username)}`;
}
