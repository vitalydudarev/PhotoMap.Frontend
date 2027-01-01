import {
  AfterViewChecked,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {DecimalPipe} from '@angular/common';
import {Params, Router} from '@angular/router';
import {MapArea, formatMapArea, mapAreaContains} from 'src/app/core/models/map-area.model';
import {Photo} from 'src/app/core/models/photo.model';
import {PhotoViewerService} from 'src/app/core/services/photo-viewer.service';
import {ButtonDirective} from 'src/app/shared/ui/button/button.directive';
import {IconComponent} from 'src/app/shared/ui/icon/icon.component';
import {SegmentedComponent, SegmentedOption} from 'src/app/shared/ui/segmented/segmented.component';

import {GooglePhotoMapComponent} from './google-photo-map.component';
import {LeafletPhotoMapComponent} from './leaflet-photo-map.component';
import {PhotoGroupPanelComponent} from './photo-group-panel.component';
import {
  GeotaggedPhoto,
  MapBasemap,
  MapNoun,
  MapProvider,
  PhotoSelection,
  hasInaccurateLocation,
  isGeotagged,
  photoTitle,
} from './photo-map.model';

const PROVIDER_STORAGE_KEY = 'map-provider';
const ACCURACY_STORAGE_KEY = 'map-accuracy-areas';
const PHOTO_MARKERS_STORAGE_KEY = 'map-photo-markers';

/**
 * The geotagged photos among `photos` on a map, as thumbnails that merge into clusters as the map zooms out. The map
 * is Mapbox Satellite by default, with OpenStreetMap, Google Maps and Esri satellite imagery to switch to. The area a
 * photo whose location may be far off may have been taken in is circled while the pointer is over it, or for all such
 * photos at once with the switch for it.
 */
@Component({
  selector: 'app-photos-map-view',
  templateUrl: './photos-map-view.component.html',
  styleUrl: './photos-map-view.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ButtonDirective,
    DecimalPipe,
    GooglePhotoMapComponent,
    IconComponent,
    LeafletPhotoMapComponent,
    PhotoGroupPanelComponent,
    SegmentedComponent,
  ],
})
export class PhotosMapViewComponent implements AfterViewChecked {
  readonly photos = input<readonly Photo[]>([]);

  /** Whether a button opens the gallery on the photos the map shows. */
  readonly showInGallery = input(false);

  /** More of the address the gallery is opened with, such as the locations the photos are narrowed down to. */
  readonly galleryQueryParams = input<Params>({});

  /** What the map shows, as its texts name them: photos, or videos made to look like photos, by their previews. */
  readonly noun = input<MapNoun>('photo');

  /** Whether a photo clicked opens in the photo viewer; otherwise it is only told of, to be opened by the page. */
  readonly openInViewer = input(true);

  /** The photos clicked, with the rest to step through, when they are not opened in the photo viewer. */
  readonly opened = output<PhotoSelection>();

  /** The area the map shows first, such as the one it showed before, rather than one around all the photos. */
  readonly initialArea = input<MapArea | undefined>(undefined);

  /** The area the map shows, each time it has moved or zoomed. */
  readonly areaChange = output<MapArea>();

  readonly geotaggedPhotos = computed(() => this.photos().filter(isGeotagged));

  readonly providers: readonly SegmentedOption<MapProvider>[] = [
    {value: 'osm', label: 'OpenStreetMap'},
    {value: 'google', label: 'Google Maps'},
    {value: 'esri', label: 'Esri Satellite'},
    {value: 'mapbox', label: 'Mapbox Satellite'},
  ];

  readonly provider = signal<MapProvider>(this.readProviderPreference());

  /** The basemap Leaflet draws for the chosen provider: satellite imagery for Esri and Mapbox, else OpenStreetMap. */
  readonly leafletBasemap = computed<MapBasemap>(() => {
    const provider = this.provider();

    return provider === 'google' ? 'osm' : provider;
  });

  /** Whether any photo on the map has a location that may be far off, which is when the switch for the areas shows. */
  readonly hasInaccurateLocations = computed(() => this.geotaggedPhotos().some(hasInaccurateLocation));

  /** Whether the areas of all the photos whose location may be far off are circled, not only the hovered one's. */
  readonly showAccuracyAreas = signal(this.readPreference(ACCURACY_STORAGE_KEY) === 'true');

  /** Whether the photos are drawn as thumbnails, rather than as regular map pins. */
  readonly photoMarkers = signal(this.readPreference(PHOTO_MARKERS_STORAGE_KEY) !== 'false');

  /** Whether the list of the photos on the map is open, for keyboard and screen reader users. */
  readonly listOpen = signal(false);

  readonly photoTitle = photoTitle;

  /** The area the map shows, once it has been drawn. */
  readonly area = signal<MapArea | undefined>(undefined);

  /** How many of the photos are within the area the map shows. */
  readonly photosInArea = computed(() => {
    const area = this.area();

    return area ? this.geotaggedPhotos().filter((photo) => mapAreaContains(area, photo.latitude, photo.longitude)).length : 0;
  });

  /** The photos of a crowded spot shown all together in a panel, if one is open. */
  readonly group = signal<readonly GeotaggedPhoto[] | undefined>(undefined);

  /** The ID of the photo last shown in the viewer, kept marked on the map after the viewer closes. */
  readonly selectedPhotoId = signal<string | undefined>(undefined);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly photoViewerService = inject(PhotoViewerService);
  private readonly router = inject(Router);
  /** The selection the open list was last scrolled to, so it scrolls only when the list opens or the selection changes. */
  private revealedSelection: string | null = null;

  constructor() {
    effect(() => this.writePreference(PROVIDER_STORAGE_KEY, this.provider()));
    effect(() => this.writePreference(ACCURACY_STORAGE_KEY, String(this.showAccuracyAreas())));
    effect(() => this.writePreference(PHOTO_MARKERS_STORAGE_KEY, String(this.photoMarkers())));

    // a group from the photos shown before would no longer match the map
    effect(() => {
      this.geotaggedPhotos();
      this.group.set(undefined);
    });

    // the latest photo shown in the viewer stays selected once the viewer closes
    effect(() => {
      const photo = this.photoViewerService.photo();

      if (photo) {
        this.selectedPhotoId.set(String(photo.id));
      }
    });
  }

  ngAfterViewChecked(): void {
    if (!this.listOpen()) {
      this.revealedSelection = null;

      return;
    }

    const selectedPhotoId = this.selectedPhotoId();

    if (selectedPhotoId === undefined || selectedPhotoId === this.revealedSelection) {
      return;
    }

    // the list follows the photo selected on the map, scrolling to it when it is out of view
    const item = this.host.nativeElement.querySelector<HTMLElement>('.photo-list-item--selected');

    if (item) {
      item.scrollIntoView?.({block: 'nearest'});
      this.revealedSelection = selectedPhotoId;
    }
  }

  /**
   * The area the map of a provider shows first: the one the map of the other showed, when the provider is switched,
   * so that switching keeps the view.
   */
  readonly startArea = computed(() => this.area() ?? this.initialArea());

  areaChanged(area: MapArea): void {
    this.area.set(area);
    this.areaChange.emit(area);
  }

  openPhotos(selection: PhotoSelection): void {
    if (this.openInViewer()) {
      this.photoViewerService.open(selection.photos, selection.index);
    } else {
      this.opened.emit(selection);
    }
  }

  /** Whether the photo is the one last shown in the viewer, kept selected on the map. */
  isSelected(photo: Photo): boolean {
    return this.selectedPhotoId() === String(photo.id);
  }

  /** Opens the photo of the list at `index`, as its marker would. */
  openPhoto(index: number): void {
    const photos = this.geotaggedPhotos();

    if (photos[index]) {
      this.openPhotos({photos, index});
    }
  }

  /**
   * Opens the gallery on the photos the map shows. Those of every folder are asked for, as the map shows them all, so
   * that the gallery has as many as the button said.
   */
  openInGallery(): void {
    const area = this.area();

    if (area) {
      void this.router.navigate(['/gallery'], {
        queryParams: {...this.galleryQueryParams(), area: formatMapArea(area), allFolders: true},
      });
    }
  }

  private readProviderPreference(): MapProvider {
    const preference = this.readPreference(PROVIDER_STORAGE_KEY);

    return preference === 'osm' || preference === 'google' || preference === 'esri' || preference === 'mapbox' ? preference : 'mapbox';
  }

  private readPreference(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      // Storage can be unavailable (private mode, blocked cookies); the default is fine.
      return null;
    }
  }

  private writePreference(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Ignore: the preference just will not survive a reload.
    }
  }
}
