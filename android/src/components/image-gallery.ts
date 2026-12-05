/** Grouping of pictures in an answer: consecutive image lines become one gallery (pure, no React). */
export type GalleryImage = {id: string; alt: string};

const IMAGE = /!\[([^\]]*)\]\(gora-asset:\/\/([A-Za-z0-9_-]+)\)/gu;
const IMAGES_ONLY = /^\s*(?:!\[[^\]]*\]\(gora-asset:\/\/[A-Za-z0-9_-]+\)\s*)+$/u;

/** The pictures of a line that holds nothing but pictures (one or several, separated by spaces); null for any other line. */
export function imagesOfLine(line: string): GalleryImage[] | null {
  if (!IMAGES_ONLY.test(line)) return null;
  return [...line.matchAll(IMAGE)].map(match => ({id: match[2], alt: match[1]}));
}

/**
 * From `lines[from]` (an image line) take every following image line; blank lines between them do not break the run.
 * `next` is the index of the first line that is not part of it.
 */
export function collectImages(lines: readonly string[], from: number): {images: GalleryImage[]; next: number} {
  const images: GalleryImage[] = [];
  let next = from;
  for (let i = from; i < lines.length; i++) {
    const found = imagesOfLine(lines[i]);
    if (found) {images.push(...found); next = i + 1; continue;}
    if (lines[i].trim()) break;
  }
  return {images, next};
}

/** Grid for `count` pictures: columns, how many tiles are drawn, and N for the «+N» on the last tile (0 = none). One picture is drawn alone, not as a grid. */
export function galleryLayout(count: number): {cols: number; shown: number; more: number} {
  if (count <= 1) return {cols: 1, shown: Math.max(0, count), more: 0};
  const cols = count === 2 || count === 4 ? 2 : 3;
  const shown = Math.min(count, 6);
  return {cols, shown, more: count > 6 ? count - 5 : 0};
}
