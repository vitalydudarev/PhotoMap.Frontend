import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  NgZone,
  afterNextRender,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
// The default import is Leaflet's own exports object, the one leaflet.markercluster extends through the `L`
// global; a namespace import would be a copy taken before the plugin adds `markerClusterGroup` to it.
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import L from 'leaflet';
import {MapArea, mapAreaOfView, mapAreaView} from 'src/app/core/models/map-area.model';
import {MapboxService} from 'src/app/core/services/mapbox.service';
import 'leaflet.markercluster';

import {
  CLUSTER_RADIUS,
  FIT_MAX_ZOOM,
  FIT_PADDING,
  GeotaggedPhoto,
  MapBasemap,
  PhotoSelection,
  createPhotoMarkerElement,
  createPhotoSpreadElement,
  createRegularMarkerElement,
  MapNoun,
  fitSpreads,
  hasInaccurateLocation,
  inaccuratePhotosById,
  isSinglePoint,
  markHighlighted,
  markSelected,
  markerSize,
  regularMarkerSize,
  selectAround,
  watchInaccurateMarkerHover,
} from './photo-map.model';

const MAX_ZOOM = 19;

interface TileLayerSpec {
  url: string;
  attribution: string;
}

/** The tile layers of the keyless basemaps, drawn from the bottom up; the Esri labels go over its imagery. */
const BASEMAP_TILES: Record<Exclude<MapBasemap, 'mapbox'>, readonly TileLayerSpec[]> = {
  osm: [
    {
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    },
  ],
  esri: [
    {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attribution:
        'Tiles &copy; <a href="https://www.esri.com/">Esri</a> &mdash; Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community',
    },
    {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      attribution: '&copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors, and the GIS user community',
    },
  ],
};

/** The Mapbox Satellite Streets layer, drawn with the access token the backend hands out: imagery with streets and labels. */
function mapboxSatelliteTile(token: string): TileLayerSpec {
  return {
    url: `https://api.mapbox.com/styles/v1/mapbox/satellite-streets-v12/tiles/256/{z}/{x}/{y}?access_token=${encodeURIComponent(token)}`,
    attribution:
      '&copy; <a href="https://www.mapbox.com/about/maps/">Mapbox</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  };
}

/** A div icon that builds its element only when Leaflet puts the marker on the map. */
class LazyDivIcon extends L.DivIcon {
  constructor(
    private readonly render: () => HTMLElement,
    options: L.DivIconOptions,
  ) {
    super(options);
  }

  override createIcon(oldIcon?: HTMLElement): HTMLElement {
    this.options.html = this.render();

    return super.createIcon(oldIcon);
  }
}

/** Photos on an OpenStreetMap, Esri or Mapbox satellite map drawn by Leaflet, clustered by leaflet.markercluster. */
@Component({
  selector: 'app-leaflet-photo-map',
  template: `<div
      #map
      class="photo-map photo-map--leaflet"
      [class.photo-map--imagery]="basemap() !== 'osm'"
      role="region"
      [attr.aria-label]="noun() + ' map'"
    ></div>
    @if (error(); as error) {
      <p class="photo-map-error" role="alert">{{ error }}</p>
    }`,
  styleUrl: './photo-map.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LeafletPhotoMapComponent {
  readonly photos = input.required<readonly GeotaggedPhoto[]>();
  /** The tiles the map is drawn on: OpenStreetMap, Esri or Mapbox satellite imagery, both with place labels. */
  readonly basemap = input<MapBasemap>('osm');
  readonly photosSelected = output<PhotoSelection>();
  /** Photos on one spot, too many to spread on the map, to show all together. */
  readonly groupOpened = output<readonly GeotaggedPhoto[]>();
  /** The area the map shows, each time it has moved or zoomed. */
  readonly areaChanged = output<MapArea>();
  /** The area the map shows first, such as the one it showed before, rather than one around all the photos. */
  readonly initialArea = input<MapArea | undefined>(undefined);
  /** Photos whose spot stands out on the map, for as long as they are shown together. */
  readonly highlighted = input<readonly GeotaggedPhoto[] | undefined>(undefined);
  /** The ID of the photo last viewed, whose marker stays marked on the map. */
  readonly selectedPhotoId = input<string | undefined>(undefined);
  /** Whether the areas of all the photos whose location may be far off are circled, not only the hovered one's. */
  readonly showAccuracyAreas = input(false);

  /** Whether the photos are drawn as thumbnails, rather than as regular map pins. */
  readonly showPhotoMarkers = input(true);

  /** What the markers are named in their titles: photos, or videos. */
  readonly noun = input<MapNoun>('photo');

  private readonly container = viewChild.required<ElementRef<HTMLElement>>('map');
  private readonly map = signal<L.Map | undefined>(undefined);
  /** Why the basemap could not be drawn, such as a Mapbox access token not being set. */
  readonly error = signal<string | undefined>(undefined);
  private readonly zone = inject(NgZone);
  private readonly mapbox = inject(MapboxService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly photoByMarker = new WeakMap<L.Layer, GeotaggedPhoto>();
  private basemapLayers: L.Layer[] = [];
  private basemapGeneration = 0;
  private shownBasemap: MapBasemap | undefined;
  private clusterGroup?: L.MarkerClusterGroup;
  /**
   * The area the hovered photo may have been taken in, when its location may be far off, coloured by
   * `src/styles/_map.scss`; one circle, moved from photo to photo.
   */
  private readonly accuracyCircle = this.createAccuracyCircle();
  private inaccurateById = new Map<string, GeotaggedPhoto>();
  /** The areas of all the photos whose location may be far off, while they are all circled. */
  private readonly accuracyLayer = L.layerGroup();
  private highlightedIds: ReadonlySet<string> = new Set();
  private selectedId: string | undefined;
  /** The clusters drawn at the deepest zoom, the only ones spread, and the most tiles each has room for there. */
  private readonly spreadTiles = new WeakMap<L.MarkerCluster, number>();
  private layoutPending = false;
  /** Whether the photos have been put on the map, after which it is fitted around the photos shown, not the initial area. */
  private photosShown = false;
  /** The photos and marker style last drawn, so a change of style alone keeps the view where it is. */
  private drawnPhotos: readonly GeotaggedPhoto[] | undefined;
  private drawnPhotoMarkers: boolean | undefined;

  constructor() {
    // Leaflet fires a stream of DOM events while the map is dragged; none of them need change detection.
    afterNextRender(() => this.zone.runOutsideAngular(() => this.map.set(this.createMap())));

    // switching between the basemaps swaps the tiles under the markers, keeping the view
    effect(() => {
      const map = this.map();
      const basemap = this.basemap();

      if (map && basemap !== this.shownBasemap) {
        this.zone.runOutsideAngular(() => this.showBasemap(map, basemap));
      }
    });

    effect(() => {
      const map = this.map();
      const photos = this.photos();
      const showPhotoMarkers = this.showPhotoMarkers();

      if (!map) {
        return;
      }

      const photosChanged = photos !== this.drawnPhotos;
      const markerStyleChanged = showPhotoMarkers !== this.drawnPhotoMarkers;

      if (!photosChanged && !markerStyleChanged) {
        return;
      }

      this.drawnPhotos = photos;
      this.drawnPhotoMarkers = showPhotoMarkers;
      this.zone.runOutsideAngular(() => this.showPhotos(map, photos, showPhotoMarkers, photosChanged));
    });

    effect(() => {
      const map = this.map();
      const photos = this.photos();
      const show = this.showAccuracyAreas();

      if (map) {
        this.zone.runOutsideAngular(() => this.showAllAccuracyAreas(map, show ? photos : []));
      }
    });

    effect(() => {
      this.highlightedIds = new Set(this.highlighted()?.map((photo) => photo.id));

      // draws the clusters again, cached icons included, so they pick up the new highlight
      if (this.map()) {
        this.zone.runOutsideAngular(() => this.clusterGroup!.refreshClusters());
      }
    });

    effect(() => {
      this.selectedId = this.selectedPhotoId();

      if (this.map()) {
        this.zone.runOutsideAngular(() => this.refreshSelected());
      }
    });

    this.destroyRef.onDestroy(() => this.map()?.remove());
  }

  private createMap(): L.Map {
    const element = this.container().nativeElement;
    const map = L.map(element, {center: [20, 0], zoom: 2, maxZoom: MAX_ZOOM, worldCopyJump: true});

    this.showBasemap(map, untracked(this.basemap));

    this.clusterGroup = L.markerClusterGroup({
      chunkedLoading: true,
      maxClusterRadius: CLUSTER_RADIUS,
      showCoverageOnHover: false,
      spiderfyOnMaxZoom: false,
      zoomToBoundsOnClick: false,
      iconCreateFunction: (cluster) => {
        // markercluster keeps clustering at the deepest zoom, so a cluster there is drawn as its photos side by side,
        // in as many tiles as it has room for, and without room as at the other zooms
        if (this.showPhotoMarkers() && map.getZoom() >= map.getMaxZoom()) {
          const tiles = this.spreadTiles.get(cluster) ?? 1;

          this.spreadTiles.set(cluster, tiles);
          this.scheduleSpreadLayout(map);

          if (tiles > 1) {
            return this.createSpreadIcon(map, cluster, tiles);
          }
        }

        const count = cluster.getChildCount();
        const photos = cluster.getAllChildMarkers().map((marker) => this.photoOf(marker));
        const hasInaccurate = photos.some(hasInaccurateLocation);
        const element = this.showPhotoMarkers()
          ? createPhotoMarkerElement(photos[0], count, this.noun(), hasInaccurate)
          : createRegularMarkerElement(photos[0], count, this.noun(), hasInaccurate);

        markHighlighted(element, photos, this.highlightedIds);
        markSelected(element, photos, this.selectedId);

        // markercluster asks for the icon only when the cluster comes into view
        return this.showPhotoMarkers()
          ? L.divIcon({
              html: element,
              className: 'photo-marker-host',
              iconSize: [markerSize(count), markerSize(count)],
            })
          : this.regularMarkerIcon(element, count);
      },
    });

    this.clusterGroup.on('clusterclick', (event) => this.onClusterClick(map, (event as L.LeafletEvent & {layer: L.MarkerCluster}).layer));
    this.clusterGroup.on('click', (event) => this.onPhotoClick(map, this.photoOf(event.propagatedFrom as L.Marker)));
    this.clusterGroup.addTo(map);
    // clusters that come back into view keep the icons they had, drawn for the room they had then
    map.on('moveend', () => this.scheduleSpreadLayout(map));
    map.on('moveend', () => this.emitArea(map));

    const stopWatchingHover = watchInaccurateMarkerHover(element, (photoId) => this.showAccuracyArea(map, photoId));
    // the hovered marker may be gone into a cluster once the map has zoomed, without the pointer leaving it
    map.on('zoomstart', () => this.accuracyCircle.remove());
    map.on('unload', stopWatchingHover);

    // The map is sized by its container, which changes with the layout and not only with the window.
    const resizeObserver = new ResizeObserver(() => map.invalidateSize());
    resizeObserver.observe(element);
    map.on('unload', () => resizeObserver.disconnect());

    return map;
  }

  /** Draws the tiles of `basemap` in place of the ones before. */
  private showBasemap(map: L.Map, basemap: MapBasemap): void {
    this.basemapLayers.forEach((layer) => layer.remove());
    this.basemapLayers = [];
    this.shownBasemap = basemap;

    const generation = ++this.basemapGeneration;

    this.zone.run(() => this.error.set(undefined));

    if (basemap !== 'mapbox') {
      this.addBasemapLayers(map, BASEMAP_TILES[basemap]);

      return;
    }

    this.mapbox
      .getAccessToken()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((token) => {
        if (generation !== this.basemapGeneration) {
          return;
        }

        if (token) {
          this.addBasemapLayers(map, [mapboxSatelliteTile(token)]);
        } else {
          this.zone.run(() =>
            this.error.set('Mapbox could not be loaded: the backend has no access token for it, or could not be reached.'),
          );
        }
      });
  }

  private addBasemapLayers(map: L.Map, tiles: readonly TileLayerSpec[]): void {
    this.basemapLayers = tiles.map((tile, index) =>
      L.tileLayer(tile.url, {maxZoom: MAX_ZOOM, attribution: tile.attribution, zIndex: index + 1}).addTo(map),
    );
  }

  private emitArea(map: L.Map): void {
    const bounds = map.getBounds();
    const area = mapAreaOfView(bounds.getSouth(), bounds.getWest(), bounds.getNorth(), bounds.getEast());

    this.zone.run(() => this.areaChanged.emit(area));
  }

  private showPhotos(map: L.Map, photos: readonly GeotaggedPhoto[], showPhotoMarkers: boolean, fitView: boolean): void {
    const clusterGroup = this.clusterGroup!;
    const size = markerSize();

    this.selectedId = untracked(this.selectedPhotoId);

    const markers = photos.map((photo) => {
      const marker = L.marker([photo.latitude, photo.longitude], {
        icon: showPhotoMarkers
          ? new LazyDivIcon(
              () => {
                const element = createPhotoMarkerElement(photo);

                markSelected(element, [photo], this.selectedId);

                return element;
              },
              {className: 'photo-marker-host', iconSize: [size, size]},
            )
          : this.regularMarkerIcon(createRegularMarkerElement(photo)),
        keyboard: false,
      });

      this.photoByMarker.set(marker, photo);

      return marker;
    });

    clusterGroup.clearLayers();
    clusterGroup.addLayers(markers);
    this.inaccurateById = inaccuratePhotosById(photos);
    this.accuracyCircle.remove();

    const initialArea = this.photosShown ? undefined : untracked(this.initialArea);
    const {x: width, y: height} = map.getSize();

    this.photosShown = true;

    if (!fitView) {
      return;
    }

    if (initialArea && width > 0 && height > 0) {
      const view = mapAreaView(initialArea, width, height, map.getMinZoom(), map.getMaxZoom());

      map.setView([view.latitude, view.longitude], view.zoom, {animate: false});
    } else if (photos.length > 0) {
      map.fitBounds(L.latLngBounds(photos.map((photo) => [photo.latitude, photo.longitude])), {
        padding: [FIT_PADDING, FIT_PADDING],
        maxZoom: FIT_MAX_ZOOM,
      });
    }
  }

  /** Marks the marker, cluster or spread tile of the selected photo, drawing the clusters again to pick it up. */
  private refreshSelected(): void {
    const container = this.map()?.getContainer();

    this.clusterGroup?.refreshClusters();
    container?.querySelectorAll<HTMLElement>('.photo-marker[data-photo-id]').forEach((element) => {
      element.classList.toggle('photo-map-selected', element.dataset['photoId'] === this.selectedId);
    });
  }

  /** Circles the areas of those of `photos` whose location may be far off, or takes them all off the map for none. */
  private showAllAccuracyAreas(map: L.Map, photos: readonly GeotaggedPhoto[]): void {
    const circles = photos
      .filter(hasInaccurateLocation)
      .map((photo) =>
        this.createAccuracyCircle().setLatLng([photo.latitude, photo.longitude]).setRadius(photo.horizontalPositioningError!),
      );

    this.accuracyLayer.clearLayers();
    circles.forEach((circle) => this.accuracyLayer.addLayer(circle));
    this.accuracyCircle.remove();

    if (circles.length > 0) {
      this.accuracyLayer.addTo(map);
    } else {
      this.accuracyLayer.remove();
    }
  }

  /**
   * Circles the area the photo may have been taken in, as far around it as the camera said it may be off, or none.
   * While all the areas are circled, the photo's is already.
   */
  private showAccuracyArea(map: L.Map, photoId: string | undefined): void {
    const photo = photoId === undefined || this.showAccuracyAreas() ? undefined : this.inaccurateById.get(photoId);

    if (photo) {
      this.accuracyCircle.setLatLng([photo.latitude, photo.longitude]).setRadius(photo.horizontalPositioningError!).addTo(map);
    } else {
      this.accuracyCircle.remove();
    }
  }

  /**
   * Lays out the spreads once the clusters of this round of drawing are all on the map: a microtask still runs before
   * the browser paints them, so a spread without room is never seen.
   */
  private scheduleSpreadLayout(map: L.Map): void {
    if (this.layoutPending) {
      return;
    }

    this.layoutPending = true;
    queueMicrotask(() => {
      this.layoutPending = false;
      this.layoutSpreads(map);
    });
  }

  /** Gives each spread on the map as many tiles as it has room for, and draws again the ones that change. */
  private layoutSpreads(map: L.Map): void {
    const zoom = map.getZoom();

    if (!this.showPhotoMarkers() || zoom < map.getMaxZoom()) {
      return;
    }

    // While the map zooms in, the clusters of the zoom before stay on it for a moment; they were never spread.
    const clusters: L.MarkerCluster[] = [];
    const photos: L.Marker[] = [];

    map.eachLayer((layer) => {
      if (layer instanceof L.MarkerCluster) {
        if (this.spreadTiles.has(layer)) {
          clusters.push(layer);
        }
      } else if (layer instanceof L.Marker && this.photoByMarker.has(layer)) {
        photos.push(layer);
      }
    });

    const pointOf = (marker: L.Marker) => map.project(marker.getLatLng(), zoom);
    const tiles = fitSpreads(
      clusters.map((cluster) => {
        const {x, y} = pointOf(cluster);

        return {x, y, count: cluster.getChildCount()};
      }),
      photos.map(pointOf),
    );
    const changed = clusters.filter((cluster, index) => this.spreadTiles.get(cluster) !== tiles[index]);

    clusters.forEach((cluster, index) => this.spreadTiles.set(cluster, tiles[index]));

    if (changed.length > 0) {
      this.clusterGroup!.refreshClusters(changed.flatMap((cluster) => cluster.getAllChildMarkers()));
    }
  }

  private regularMarkerIcon(element: HTMLElement, count = 1): L.DivIcon {
    const {width, height} = regularMarkerSize(count);

    return L.divIcon({
      html: element,
      className: 'photo-marker-host',
      iconSize: [width, height],
      iconAnchor: [width / 2, height],
    });
  }

  private createSpreadIcon(map: L.Map, cluster: L.MarkerCluster, maxTiles: number): L.DivIcon {
    const photos = cluster.getAllChildMarkers().map((marker) => this.photoOf(marker));
    // the tiles take their clicks before Leaflet can tell a click from the end of a drag; `moved` is in Leaflet's
    // drag handler but not in its typings
    const unlessDragged = (click: () => void) => {
      if (!(map.dragging as L.Handler & {moved(): boolean}).moved()) {
        click();
      }
    };
    const spread = createPhotoSpreadElement(
      photos,
      (photo) => unlessDragged(() => this.onPhotoClick(map, photo)),
      () => unlessDragged(() => this.zone.run(() => this.groupOpened.emit(photos))),
      maxTiles,
      this.noun(),
    );

    markHighlighted(spread.element, photos, this.highlightedIds);
    markSelected(spread.element, photos, this.selectedId);

    return L.divIcon({html: spread.element, className: 'photo-marker-host', iconSize: [spread.width, spread.height]});
  }

  /**
   * Zooms into a cluster, straight to the deepest zoom when its photos all sit on one spot. There the cluster is a
   * spread whose photos take their own clicks, and a click between them does nothing; a cluster without room to
   * spread shows all its photos together.
   */
  private onClusterClick(map: L.Map, cluster: L.MarkerCluster): void {
    const photos = cluster.getAllChildMarkers().map((marker) => this.photoOf(marker));

    if (map.getZoom() >= map.getMaxZoom()) {
      this.zone.run(() => this.groupOpened.emit(photos));

      return;
    }

    if (isSinglePoint(photos)) {
      map.setView(cluster.getLatLng(), map.getMaxZoom());
    } else {
      cluster.zoomToBounds({padding: [FIT_PADDING, FIT_PADDING]});
    }
  }

  /** Opens the photo together with the other photos in view, so the viewer can page through the area. */
  private onPhotoClick(map: L.Map, photo: GeotaggedPhoto): void {
    const bounds = map.getBounds();
    const inView = this.photos().filter((p) => bounds.contains([p.latitude, p.longitude]));

    this.select(selectAround(inView, photo));
  }

  private select(selection: PhotoSelection): void {
    this.zone.run(() => this.photosSelected.emit(selection));
  }

  private createAccuracyCircle(): L.Circle {
    return L.circle([0, 0], {radius: 1, className: 'photo-map-accuracy', interactive: false});
  }

  private photoOf(marker: L.Layer): GeotaggedPhoto {
    return this.photoByMarker.get(marker)!;
  }
}
