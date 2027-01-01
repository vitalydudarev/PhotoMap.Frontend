import {hasInaccurateLocation, MAX_POSITIONING_ERROR} from 'src/app/core/helpers/photo-location.helper';
import {Photo} from 'src/app/core/models/photo.model';

export {hasInaccurateLocation, MAX_POSITIONING_ERROR};

/** The tile maps Leaflet draws: OpenStreetMap, Esri's satellite imagery with place labels, or Mapbox Satellite Streets. */
export type MapBasemap = 'osm' | 'esri' | 'mapbox';

export type MapProvider = MapBasemap | 'google';

/** What the map shows, as its texts name them: photos, the videos of the Videos page, or items when both. */
export type MapNoun = 'photo' | 'video' | 'item';

export interface GeotaggedPhoto extends Photo {
  latitude: number;
  longitude: number;
}

/** Photos to open in the viewer, starting at `index`. */
export interface PhotoSelection {
  photos: readonly Photo[];
  index: number;
}

/** The zoom a map fits a set of photos into at most, so a single photo does not land on the street level. */
export const FIT_MAX_ZOOM = 15;

/** Padding around the photos, in pixels, when the map fits or zooms to them. */
export const FIT_PADDING = 48;

/** How far apart, in pixels, markers can be and still end up in one cluster. */
export const CLUSTER_RADIUS = 72;

const PHOTO_MARKER_SIZE = 40;
const CLUSTER_MARKER_SIZE = 46;
const REGULAR_MARKER_WIDTH = 24;
const REGULAR_MARKER_HEIGHT = 33;
const REGULAR_CLUSTER_MARKER_WIDTH = 28;
const REGULAR_CLUSTER_MARKER_HEIGHT = 39;

/**
 * The most tiles a spread cluster shows, for as much room as it has on the map, from the most to the fewest; past
 * that, the last tile stands for the photos that did not fit.
 */
const SPREAD_TILE_STEPS = [16, 9, 4];
const SPREAD_GAP = 6;

/** The least room, in pixels, between a spread and whatever else is on the map. */
const SPREAD_MARGIN = 12;

/** The viewer is not meant for thousands of images, so a selection is cut to a window around the clicked photo. */
const MAX_SELECTION = 500;

/** The width and height, in pixels, of the marker of a photo or of a cluster of `count` photos. */
export function markerSize(count = 1): number {
  return count > 1 ? CLUSTER_MARKER_SIZE : PHOTO_MARKER_SIZE;
}

/** The width and height, in pixels, of the regular pin of a photo or of a cluster of `count` photos. */
export function regularMarkerSize(count = 1): {width: number; height: number} {
  return count > 1
    ? {width: REGULAR_CLUSTER_MARKER_WIDTH, height: REGULAR_CLUSTER_MARKER_HEIGHT}
    : {width: REGULAR_MARKER_WIDTH, height: REGULAR_MARKER_HEIGHT};
}

export function isGeotagged(photo: Photo): photo is GeotaggedPhoto {
  return photo.latitude != null && photo.longitude != null;
}

/** What the title of a photo says: its file name, and how far off its location may be when that is too far. */
export function photoTitle(photo: Photo): string {
  return hasInaccurateLocation(photo)
    ? `${photo.fileName}\nThe location may be off by up to ${Math.round(photo.horizontalPositioningError!)} m`
    : photo.fileName;
}

/**
 * The photos whose location may be far off, by their ids as the hovered markers tell them: as text, though the backend
 * sends numbers.
 */
export function inaccuratePhotosById<T extends Photo>(photos: readonly T[]): Map<string, T> {
  return new Map(photos.filter(hasInaccurateLocation).map((photo) => [String(photo.id), photo]));
}

/**
 * Calls `hovered` with the id of the photo whose location may be far off as the pointer comes onto its marker anywhere
 * in `container`, a single photo or a tile of a spread, and with none as it leaves it. Returns what stops listening.
 */
export function watchInaccurateMarkerHover(container: HTMLElement, hovered: (photoId: string | undefined) => void): () => void {
  let current: string | undefined;

  const idOf = (target: EventTarget | null) =>
    target instanceof Element
      ? target.closest<HTMLElement>('.photo-marker--inaccurate, .map-pin--inaccurate')?.dataset['photoId']
      : undefined;
  const update = (photoId: string | undefined) => {
    if (photoId !== current) {
      current = photoId;
      hovered(photoId);
    }
  };
  const onOver = (event: MouseEvent) => update(idOf(event.target));
  const onOut = (event: MouseEvent) => update(idOf(event.relatedTarget));

  container.addEventListener('mouseover', onOver);
  container.addEventListener('mouseout', onOut);

  return () => {
    container.removeEventListener('mouseover', onOver);
    container.removeEventListener('mouseout', onOut);
  };
}

/** True when every photo sits on the same spot, so no amount of zooming will pull them apart. */
export function isSinglePoint(photos: readonly GeotaggedPhoto[]): boolean {
  return photos.every((photo) => photo.latitude === photos[0].latitude && photo.longitude === photos[0].longitude);
}

/**
 * The photos to page through when `photo` is opened: the given ones in the order they were taken, cut to a window
 * around `photo` when there are too many.
 */
export function selectAround(photos: readonly Photo[], photo: Photo): PhotoSelection {
  const sorted = [...photos].sort((a, b) => new Date(a.dateTimeTaken).getTime() - new Date(b.dateTimeTaken).getTime());
  let index = Math.max(
    sorted.findIndex((p) => p.id === photo.id),
    0,
  );

  if (sorted.length > MAX_SELECTION) {
    const start = Math.min(Math.max(index - MAX_SELECTION / 2, 0), sorted.length - MAX_SELECTION);

    index -= start;

    return {photos: sorted.slice(start, start + MAX_SELECTION), index};
  }

  return {photos: sorted, index};
}

/** A marker element together with its size in pixels, which the map libraries need to place it. */
export interface SizedElement {
  element: HTMLElement;
  width: number;
  height: number;
}

/** Photos taken on one calendar day, in local time. */
export interface PhotoDay {
  /** Midnight of the day. */
  date: Date;
  photos: readonly GeotaggedPhoto[];
}

/** The photos split by the day they were taken, the days and the photos within each in the order they were taken. */
export function groupByDay(photos: readonly GeotaggedPhoto[]): PhotoDay[] {
  const sorted = [...photos].sort((a, b) => new Date(a.dateTimeTaken).getTime() - new Date(b.dateTimeTaken).getTime());
  const days: {date: Date; photos: GeotaggedPhoto[]}[] = [];

  for (const photo of sorted) {
    const taken = new Date(photo.dateTimeTaken);
    const date = new Date(taken.getFullYear(), taken.getMonth(), taken.getDate());
    const last = days.at(-1);

    if (last?.date.getTime() === date.getTime()) {
      last.photos.push(photo);
    } else {
      days.push({date, photos: [photo]});
    }
  }

  return days;
}

/**
 * The marker drawn for a cluster the map cannot zoom into any further: its photos side by side in a grid, so each one
 * can be clicked. Photos past the grid are behind a last tile that counts them. `onClick` gets the photo of the tile
 * clicked and `onMore` is called for that last tile, which stands for all of the cluster's photos. The clicks go no
 * further, so the map does not see them as a click on the cluster.
 */
export function createPhotoSpreadElement(
  photos: readonly GeotaggedPhoto[],
  onClick: (photo: GeotaggedPhoto) => void,
  onMore: () => void,
  maxTiles = SPREAD_TILE_STEPS[0],
  noun: MapNoun = 'photo',
): SizedElement {
  const sorted = [...photos].sort((a, b) => new Date(a.dateTimeTaken).getTime() - new Date(b.dateTimeTaken).getTime());
  const shown = sorted.length > maxTiles ? maxTiles - 1 : sorted.length;
  const tiles = sorted.length > shown ? shown + 1 : shown;
  const {columns, width, height} = spreadLayout(tiles);
  const size = markerSize();

  const spread = document.createElement('div');
  spread.className = 'photo-spread';
  // The list of the map opens the photos for keyboards and screen readers; the markers are for the mouse.
  spread.setAttribute('aria-hidden', 'true');
  spread.style.gridTemplateColumns = `repeat(${columns}, ${size}px)`;
  spread.style.gap = `${SPREAD_GAP}px`;

  const addTile = (tile: HTMLElement, click: () => void) => {
    tile.addEventListener('click', (event) => {
      event.stopPropagation();
      click();
    });
    spread.appendChild(tile);
  };

  sorted.slice(0, shown).forEach((photo) => addTile(createPhotoMarkerElement(photo), () => onClick(photo)));

  if (tiles > shown) {
    const hidden = sorted.length - shown;
    const more = document.createElement('div');

    more.className = 'photo-marker photo-marker--more';
    more.style.width = `${size}px`;
    more.style.height = `${size}px`;
    more.textContent = `+${hidden}`;
    more.title = `Show all ${sorted.length} ${noun}s`;
    addTile(more, onMore);
  }

  return {element: spread, width, height};
}

/** The grid a spread of `tiles` tiles is laid out in, as square as it gets, and its size in pixels. */
function spreadLayout(tiles: number): {columns: number; width: number; height: number} {
  const columns = Math.ceil(Math.sqrt(tiles));
  const rows = Math.ceil(tiles / columns);
  const size = markerSize();

  return {columns, width: columns * size + (columns - 1) * SPREAD_GAP, height: rows * size + (rows - 1) * SPREAD_GAP};
}

/** A point on the map in pixels, at the zoom the map is at. */
export interface MapPoint {
  x: number;
  y: number;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * How many tiles, at most, the spread of each of `clusters` can have at the deepest zoom without covering another
 * cluster or one of `photos`, the photos drawn on their own. Clusters get as much room as there is in turn, the ones
 * with the most photos first, and a cluster left with no room for even the smallest spread gets 1: it keeps the marker
 * it has at the other zooms, as the other clusters leave room for that anyway.
 */
export function fitSpreads(clusters: readonly (MapPoint & {count: number})[], photos: readonly MapPoint[]): number[] {
  // every box is grown by half the margin on each side, so boxes that do not overlap are a margin apart
  const boxAround = ({x, y}: MapPoint, width: number, height: number): Box => ({
    left: x - (width + SPREAD_MARGIN) / 2,
    top: y - (height + SPREAD_MARGIN) / 2,
    right: x + (width + SPREAD_MARGIN) / 2,
    bottom: y + (height + SPREAD_MARGIN) / 2,
  });
  const overlap = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

  // the stack drawn under a cluster marker sticks out on the bottom right
  const markerBox = (point: MapPoint) => boxAround(point, CLUSTER_MARKER_SIZE + 12, CLUSTER_MARKER_SIZE + 12);
  const boxes = [...clusters.map(markerBox), ...photos.map((point) => boxAround(point, PHOTO_MARKER_SIZE, PHOTO_MARKER_SIZE))];

  // Boxes are looked up in a grid of cells as wide as the widest box, so each is checked against those of its own
  // cell and the eight around it only: at the deepest zoom of Google Maps, all the clusters in the world are laid out.
  const cellSize = spreadLayout(SPREAD_TILE_STEPS[0]).width + SPREAD_MARGIN;
  const cellOf = ({x, y}: MapPoint) => [Math.floor(x / cellSize), Math.floor(y / cellSize)];
  const cells = new Map<string, number[]>();

  [...clusters, ...photos].forEach((point, index) => {
    const [column, row] = cellOf(point);
    const key = `${column},${row}`;
    const cell = cells.get(key);

    if (cell) {
      cell.push(index);
    } else {
      cells.set(key, [index]);
    }
  });

  const neighboursOf = (point: MapPoint) => {
    const [column, row] = cellOf(point);

    return [-1, 0, 1].flatMap((dx) => [-1, 0, 1].flatMap((dy) => cells.get(`${column + dx},${row + dy}`) ?? []));
  };

  const tiles = clusters.map(() => 1);
  const order = clusters.map((_, index) => index).sort((a, b) => clusters[b].count - clusters[a].count);

  for (const index of order) {
    const cluster = clusters[index];
    const neighbours = neighboursOf(cluster).filter((other) => other !== index);

    for (const maxTiles of SPREAD_TILE_STEPS) {
      const {width, height} = spreadLayout(Math.min(cluster.count, maxTiles));
      const box = boxAround(cluster, width, height);

      if (!neighbours.some((other) => overlap(box, boxes[other]))) {
        tiles[index] = maxTiles;
        boxes[index] = box;
        break;
      }
    }
  }

  return tiles;
}

/**
 * Marks the marker of a cluster as the spot of the photos in `highlighted`, a set of photo ids, when it holds any of
 * them, and unmarks it otherwise.
 */
export function markHighlighted(element: HTMLElement, photos: readonly GeotaggedPhoto[], highlighted: ReadonlySet<string>): void {
  element.classList.toggle('photo-map-highlight', highlighted.size > 0 && photos.some((photo) => highlighted.has(photo.id)));
}

/**
 * Marks the marker of the last viewed photo, or the marker of the cluster holding it, and the tile of a spread showing
 * it; one hidden behind the last tile of a spread is marked on that last tile instead.
 */
export function markSelected(element: HTMLElement, photos: readonly GeotaggedPhoto[], selectedPhotoId: string | undefined): void {
  if (element.classList.contains('photo-spread')) {
    let shown = false;

    for (const tile of element.querySelectorAll<HTMLElement>('.photo-marker[data-photo-id]')) {
      const selected = selectedPhotoId !== undefined && tile.dataset['photoId'] === selectedPhotoId;

      tile.classList.toggle('photo-map-selected', selected);
      shown ||= selected;
    }

    const more = element.querySelector<HTMLElement>('.photo-marker--more');

    more?.classList.toggle(
      'photo-map-selected',
      selectedPhotoId !== undefined && !shown && photos.some((photo) => String(photo.id) === selectedPhotoId),
    );

    return;
  }

  element.classList.toggle(
    'photo-map-selected',
    selectedPhotoId !== undefined && photos.some((photo) => String(photo.id) === selectedPhotoId),
  );
}

/**
 * The marker drawn for a photo or, with `count`, for a cluster of photos: the photo's thumbnail in a frame, with the
 * number of photos on a badge. A photo whose location may be far off is framed in red, with an exclamation mark on a
 * badge; a cluster holding any such photo is framed in yellow, `hasInaccurate` telling whether it does. The thumbnail
 * is a background image, so it is only downloaded once the marker is actually on the screen. Styled by
 * `src/styles/_map.scss`, as map libraries render markers outside the component.
 */
export function createPhotoMarkerElement(
  photo: Photo,
  count = 1,
  noun: MapNoun = 'photo',
  hasInaccurate = hasInaccurateLocation(photo),
): HTMLElement {
  const marker = document.createElement('div');
  const size = markerSize(count);

  marker.className = count > 1 ? 'photo-marker photo-marker--cluster' : 'photo-marker';
  marker.style.width = `${size}px`;
  marker.style.height = `${size}px`;
  // The list of the map opens the photos for keyboards and screen readers; the markers are for the mouse.
  marker.setAttribute('aria-hidden', 'true');

  const image = document.createElement('div');
  image.className = 'photo-marker__image';
  // percent-encode what would end the CSS string
  image.style.backgroundImage = `url("${photo.thumbnailSmallUrl.replace(/["\\\n\r]/g, encodeURIComponent)}")`;
  marker.appendChild(image);

  if (count > 1) {
    const badge = document.createElement('span');
    badge.className = 'photo-marker__count';
    badge.textContent = clusterCount(count);
    marker.appendChild(badge);
    marker.title = `${count} ${noun}s`;

    if (hasInaccurate) {
      marker.classList.add('photo-marker--inaccurate-cluster');
    }
  } else {
    marker.title = photoTitle(photo);
    marker.dataset['photoId'] = String(photo.id);

    if (hasInaccurateLocation(photo)) {
      const warning = document.createElement('span');
      warning.className = 'photo-marker__warning';
      warning.textContent = '!';
      marker.classList.add('photo-marker--inaccurate');
      marker.appendChild(warning);
    }
  }

  return marker;
}

/**
 * The regular map pin drawn for a photo or, with `count`, for a cluster of photos: a pin in the accent colour, with a
 * dot for a photo and the number of photos for a cluster. A pin whose location may be far off is red, with an
 * exclamation mark badge, and a cluster holding any such photo is yellow. Styled by `src/styles/_map.scss`, as map
 * libraries render markers outside the component.
 */
export function createRegularMarkerElement(
  photo: Photo,
  count = 1,
  noun: MapNoun = 'photo',
  hasInaccurate = hasInaccurateLocation(photo),
): HTMLElement {
  const marker = document.createElement('div');
  const {width, height} = regularMarkerSize(count);

  marker.className = count > 1 ? 'map-pin map-pin--cluster' : 'map-pin';
  marker.style.width = `${width}px`;
  marker.style.height = `${height}px`;
  // The list of the map opens the photos for keyboards and screen readers; the markers are for the mouse.
  marker.setAttribute('aria-hidden', 'true');

  const shape = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');

  shape.setAttribute('class', 'map-pin__shape');
  shape.setAttribute('viewBox', '0 0 30 42');
  shape.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', 'M15 1C7.82 1 2 6.82 2 14c0 8.5 13 27 13 27s13-18.5 13-27C28 6.82 22.18 1 15 1Z');
  shape.appendChild(path);
  marker.appendChild(shape);

  if (count > 1) {
    const label = document.createElement('span');
    label.className = 'map-pin__label';
    label.textContent = clusterCount(count);
    marker.appendChild(label);
    marker.title = `${count} ${noun}s`;

    if (hasInaccurate) {
      marker.classList.add('map-pin--inaccurate-cluster');
    }
  } else {
    const dot = document.createElement('span');
    dot.className = 'map-pin__dot';
    marker.appendChild(dot);
    marker.title = photoTitle(photo);
    marker.dataset['photoId'] = String(photo.id);

    if (hasInaccurateLocation(photo)) {
      const warning = document.createElement('span');
      warning.className = 'photo-marker__warning';
      warning.textContent = '!';
      marker.classList.add('map-pin--inaccurate');
      marker.appendChild(warning);
    }
  }

  return marker;
}

function clusterCount(count: number): string {
  return count >= 10000 ? `${Math.floor(count / 1000)}k` : String(count);
}
