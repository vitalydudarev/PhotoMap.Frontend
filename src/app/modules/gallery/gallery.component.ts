import {DOCUMENT, DecimalPipe, Location} from '@angular/common';
import {HttpParams} from '@angular/common/http';
import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {ActivatedRoute, Router} from '@angular/router';
import {Observable, Subscription, catchError, forkJoin, from, map, mergeMap, of} from 'rxjs';
import {PhotoCategory} from 'src/app/core/models/photo-category.model';
import {MapArea, formatMapArea, parseMapArea} from 'src/app/core/models/map-area.model';
import {facetCounts} from 'src/app/core/models/facets.model';
import {PhotoFilter} from 'src/app/core/models/photo-filter.model';
import {PhotoMonth, photoMonthKey, splitDates} from 'src/app/core/models/photo-month.model';
import {PagedResponse} from 'src/app/core/models/paged-response.model';
import {PhotoSortOrder} from 'src/app/core/models/photo-sort-order.model';
import {PhotoTag, PhotoTags} from 'src/app/core/models/photo-tag.model';
import {Photo, PhotoDuplicateGroup} from 'src/app/core/models/photo.model';
import {Video, VideoDuplicateGroup} from 'src/app/core/models/video.model';
import {UsersPhotoSourcesClient} from 'src/app/shared/models/photomap-backend.swagger';
import {ButtonDirective} from 'src/app/shared/ui/button/button.directive';
import {IconComponent} from 'src/app/shared/ui/icon/icon.component';
import {MultiselectOption} from 'src/app/shared/ui/multiselect/multiselect.component';
import {PageEvent, PaginatorComponent} from 'src/app/shared/ui/paginator/paginator.component';
import {SegmentedComponent, SegmentedOption} from 'src/app/shared/ui/segmented/segmented.component';
import {SpinnerComponent} from 'src/app/shared/ui/spinner/spinner.component';

import {folderLabel} from '../../core/helpers/file-labels.helper';
import {PhotoViewerService} from '../../core/services/photo-viewer.service';
import {ToastService} from '../../core/services/toast.service';
import {UserPhotosService} from '../../core/services/user-photos.service';
import {VideosService} from '../../core/services/videos.service';
import {PhotoSelection} from '../shared/photos-map-view/photo-map.model';
import {PhotosMapViewComponent} from '../shared/photos-map-view/photos-map-view.component';
import {PhotoTagsChange, PhotosThumbViewComponent} from '../shared/photos-thumb-view/photos-thumb-view.component';
import {isNarrowScreen, sidebarOpen} from '../shared/sidebar-page/sidebar-open';
import {ConfirmDialogComponent} from '../../shared/ui/confirm/confirm-dialog.component';
import {DeleteCopiesDialogComponent} from './delete-copies-dialog/delete-copies-dialog.component';
import {CATEGORY_OPTIONS} from '../shared/filter-panel/category-options';
import {FilterPanelComponent, FilterPanelItem} from '../shared/filter-panel/filter-panel.component';
import {GalleryFilter, dateCounts, dateOptions, takenIn} from '../shared/filter-panel/gallery-filter';
import {UNKNOWN_LOCATION, locationOptions} from '../shared/filter-panel/location-options';
import {UNTAGGED, tagOptions} from '../shared/filter-panel/tag-options';
import {VideoDuplicatesComponent} from '../videos/video-duplicates/video-duplicates.component';
import {VideoPlayerComponent} from '../videos/video-player/video-player.component';
import {GalleryTimelineComponent} from './gallery-timeline/gallery-timeline.component';
import {PhotoDuplicatesComponent} from './photo-duplicates/photo-duplicates.component';

type ViewMode = 'thumb' | 'map';
type GalleryWidth = 'contained' | 'full';

/**
 * What the page lists: the camera uploads, the photos of the folders the sources are processed from (the Фотокамера
 * folder of Yandex.Disk, the Camera Uploads folder of Dropbox); all the photos, those of the other folders too; the
 * photos that are copies of one another; or the deleted photos, of every folder.
 */
/** How many photos are deleted at once when many are deleted together. */
const DELETE_CONCURRENCY = 4;

export type GalleryView = 'camera' | 'all' | 'duplicates' | 'deleted';

const WIDTH_STORAGE_KEY = 'gallery-width';
const SIDEBAR_OPEN_STORAGE_KEY = 'gallery-sidebar-open';

/**
 * The folders the phones upload to, as the videos page asked for the camera uploads by them: the photostream of
 * Yandex.Disk, named for the language of the disk, and the Camera Uploads folder of Dropbox.
 */
const CAMERA_FOLDERS = ['disk:/Фотокамера', 'disk:/Camera Uploads', '/Camera Uploads'];

/** The videos stand in for a photo in the grid, by an ID made of this and their own, so the two never collide. */
const VIDEO_ID_PREFIX = 'video:';

/** The most items the backend takes at once (`top` must be between 1 and 1000); a longer prefix is asked for in chunks. */
const MAX_TOP = 1000;

/** The photo a video stands in for in the grid and on the map, by its preview, see `VIDEO_ID_PREFIX`. */
function videoAdapter(video: Video): Photo {
  return {
    id: `${VIDEO_ID_PREFIX}${video.id}`,
    photoUrl: video.videoUrl,
    thumbnailSmallUrl: video.previewUrl,
    thumbnailLargeUrl: video.previewUrl,
    dateTimeTaken: video.dateTimeTaken,
    fileName: video.fileName,
    latitude: video.latitude,
    longitude: video.longitude,
    tags: video.tags,
    path: video.folderPath ? `${video.folderPath}/${video.fileName}` : undefined,
  };
}

const WITH_GPS = 1;
const WITHOUT_GPS = 0;

const GPS_OPTIONS: readonly MultiselectOption<number>[] = [
  {value: WITH_GPS, label: 'With GPS'},
  {value: WITHOUT_GPS, label: 'Without GPS'},
];

/** What kind of media the page lists, both by default: the photos, and the videos among them. */
const MEDIA_OPTIONS: readonly MultiselectOption<string>[] = [
  {value: 'photo', label: 'Photos'},
  {value: 'video', label: 'Videos'},
];

@Component({
  selector: 'app-gallery-page',
  templateUrl: './gallery.component.html',
  styleUrls: ['./gallery.component.scss'],
  imports: [
    ButtonDirective,
    ConfirmDialogComponent,
    DecimalPipe,
    DeleteCopiesDialogComponent,
    FilterPanelComponent,
    GalleryTimelineComponent,
    IconComponent,
    PaginatorComponent,
    PhotoDuplicatesComponent,
    PhotosMapViewComponent,
    PhotosThumbViewComponent,
    SegmentedComponent,
    SpinnerComponent,
    VideoDuplicatesComponent,
    VideoPlayerComponent,
  ],
  host: {
    '(window:scroll)': 'scheduleActiveMonth()',
    '(window:resize)': 'scheduleActiveMonth()',
  },
})
export class GalleryComponent implements OnInit {
  /** The photos and the videos of the page, by their dates; a video stands in for a photo, see `videoAdapter`. */
  readonly photos = signal<Photo[]>([]);
  readonly showSpinner = signal(false);
  readonly failed = signal(false);
  private readonly photoTotal = signal(0);
  private readonly videoTotal = signal(0);
  /** The photos and the videos the filters take, together. */
  readonly totalCount = computed(() => this.photoTotal() + this.videoTotal());

  /** The videos of the page, in the order the grid shows them, to play one of them. */
  readonly videos = signal<Video[]>([]);

  /** The videos among `photos`, by the made-up ID of the photo each stands in for. */
  readonly videosByAdapterId = computed(() => new Map(this.videos().map((video) => [`${VIDEO_ID_PREFIX}${video.id}`, video])));

  /** The videos the player steps through; null while it is closed. */
  readonly playlistVideos = signal<Video[] | null>(null);
  readonly playingIndex = signal<number | null>(null);

  /**
   * Whether the videos are shown along with the photos: not of the deleted photos nor of their copies, and not while
   * a filter the videos cannot be asked by narrows them down -- a source, a category, the GPS, or an area of the map.
   */
  readonly showsVideos = computed(
    () =>
      !this.showDuplicates() &&
      !this.showDeleted() &&
      !this.area() &&
      this.sourceFilter.values().length === 0 &&
      this.categoryFilter.values().length === 0 &&
      this.gpsFilter.values().length === 0 &&
      (this.mediaFilter.values().length === 0 || this.mediaFilter.values().includes('video')),
  );

  /**
   * Whether the photos are asked for: while the copies or the deleted photos are listed they always are, and otherwise
   * unless the media filter asks for the videos alone.
   */
  readonly showsPhotos = computed(
    () =>
      this.showDuplicates() || this.showDeleted() || this.mediaFilter.values().length === 0 || this.mediaFilter.values().includes('photo'),
  );

  private photoPage: Photo[] = [];
  private videoPage: Video[] = [];

  readonly viewModes: readonly SegmentedOption<ViewMode>[] = [
    {value: 'thumb', label: 'Thumbnails', icon: 'grid'},
    {value: 'map', label: 'Map', icon: 'map'},
  ];

  readonly selectedViewMode = signal<ViewMode>('thumb');

  readonly widthModes: readonly SegmentedOption<GalleryWidth>[] = [
    {value: 'contained', label: 'Fit to page', icon: 'fit-width'},
    {value: 'full', label: 'Use the full width', icon: 'full-width'},
  ];

  readonly selectedWidth = signal<GalleryWidth>(this.readWidthPreference());
  readonly isFullWidth = computed(() => this.selectedWidth() === 'full');

  readonly sortOrders: readonly SegmentedOption<PhotoSortOrder>[] = [
    {value: 'asc', label: 'Oldest first', icon: 'sort-asc'},
    {value: 'desc', label: 'Newest first', icon: 'sort-desc'},
  ];

  readonly selectedSortOrder = signal<PhotoSortOrder>('asc');

  /**
   * The photo sources of the user, the years their photos were taken in, the categories of the photos, and whether
   * they have a GPS location, to narrow the photos down to.
   */
  readonly sourceFilter = new GalleryFilter();
  readonly yearFilter = new GalleryFilter();
  readonly categoryFilter = new GalleryFilter<number>();
  readonly gpsFilter = new GalleryFilter();
  readonly tagFilter = new GalleryFilter();
  /** The countries, regions, cities, localities and postcodes the photos were taken in, as their geocoding tells. */
  readonly locationFilter = new GalleryFilter();
  /**
   * The folders the photos are in, without the file names, to narrow all the photos down to. Only all the photos are
   * narrowed down by them, as the camera uploads are of the folders the sources are processed from.
   */
  readonly folderFilter = new GalleryFilter<string>([], (value) => value || undefined);

  /** Whether the photos, the videos, or both are listed; the videos alone leave the filters only they cannot be asked by. */
  readonly mediaFilter = new GalleryFilter<string>([], (value) => value || undefined);

  /** Whether the page lists the deleted photos, of every folder, rather than those of the camera uploads or all of them. */
  readonly showDeleted = signal(false);

  /**
   * The filters that narrow the photos of the view down: the deleted photos are not of a category, the copies are
   * narrowed down by the years alone, only all the photos by their folders, and the videos alone not by the filters
   * only the photos can be asked by -- a source, a category, the GPS.
   */
  readonly viewFilters = computed<readonly GalleryFilter<number | string>[]>(() => {
    if (this.showDuplicates()) {
      return [this.yearFilter];
    }

    if (this.showDeleted()) {
      return [this.sourceFilter, this.yearFilter, this.gpsFilter, this.tagFilter, this.locationFilter];
    }

    const videosOnly = this.mediaFilter.values().length > 0 && !this.mediaFilter.values().includes('photo');
    const common: readonly GalleryFilter<number | string>[] = this.allFolders()
      ? [this.mediaFilter, this.folderFilter, this.yearFilter, this.tagFilter, this.locationFilter]
      : [this.mediaFilter, this.yearFilter, this.tagFilter, this.locationFilter];

    return videosOnly
      ? common
      : this.allFolders()
        ? [
            this.mediaFilter,
            this.sourceFilter,
            this.folderFilter,
            this.yearFilter,
            this.categoryFilter,
            this.gpsFilter,
            this.tagFilter,
            this.locationFilter,
          ]
        : [this.mediaFilter, this.sourceFilter, this.yearFilter, this.categoryFilter, this.gpsFilter, this.tagFilter, this.locationFilter];
  });

  /**
   * The filters the sidebar lists, those of the view with options to pick from; the categories and GPS are listed
   * before their options load, as they are always there.
   */
  readonly filterItems = computed<readonly FilterPanelItem[]>(() => {
    const viewFilters = this.viewFilters();
    const items: FilterPanelItem[] = [
      {filter: this.mediaFilter, label: 'Media'},
      {filter: this.sourceFilter, label: 'Sources'},
      {filter: this.folderFilter, label: 'Folders', searchable: true},
      {filter: this.yearFilter, label: 'Years'},
      {filter: this.categoryFilter, label: 'Category'},
      {filter: this.gpsFilter, label: 'GPS'},
      {filter: this.tagFilter, label: 'Tags'},
      {filter: this.locationFilter, label: 'Location', searchable: true, fill: true},
    ];
    const listedEmpty: readonly GalleryFilter<number | string>[] = [this.categoryFilter, this.gpsFilter];

    return items.filter(({filter}) => viewFilters.includes(filter) && (filter.options().length > 0 || listedEmpty.includes(filter)));
  });

  readonly nothingSelected = computed(() => this.viewFilters().some((filter) => filter.noneSelected()));

  /** The tags of the user, to give the photos and to filter them by; null until they are loaded. */
  readonly tags = signal<PhotoTag[] | null>(null);

  /**
   * Whether the photos of every folder are shown, those outside the folders the sources are processed from too, such as
   * the other uploads of Yandex.Disk. Only the camera uploads, the photos of the folders the sources are processed
   * from, until the user picks all the photos.
   */
  readonly allFolders = signal(false);

  /** The area of the map the photos were taken within, as the map asked for it; the photos taken anywhere when none. */
  readonly area = signal<MapArea | undefined>(undefined);

  /**
   * The views and the filters sit in a sidebar on the left, which the user can hide to give the photos the whole
   * width. On a narrow screen it slides over the photos instead, so it starts hidden there.
   */
  readonly sidebarOpen = sidebarOpen(SIDEBAR_OPEN_STORAGE_KEY);

  /** How many filters narrow the photos down, so that a filter hidden with the sidebar is not forgotten. */
  readonly activeFilterCount = computed(
    () => this.viewFilters().filter((filter) => filter.active()).length + (this.area() && !this.showDuplicates() ? 1 : 0),
  );

  /** Whether the page lists the photos that are copies of one another, by their groups, rather than the filtered ones. */
  readonly showDuplicates = signal(false);
  readonly duplicateGroups = signal<PhotoDuplicateGroup[]>([]);
  readonly videoDuplicateGroups = signal<VideoDuplicateGroup[]>([]);

  /** The groups of video copies listed, those with a copy taken in one of the years picked. */
  readonly shownVideoDuplicateGroups = computed(() => {
    const years = this.yearFilter.values();

    return this.videoDuplicateGroups().filter((group) => group.videos.some((video) => takenIn(video.dateTimeTaken, years)));
  });

  /** The view of the sidebar the page shows, the camera uploads until the user picks another. */
  readonly view = computed<GalleryView>(() =>
    this.showDuplicates() ? 'duplicates' : this.showDeleted() ? 'deleted' : this.allFolders() ? 'all' : 'camera',
  );

  /**
   * The groups of copies listed, those with a copy taken in one of the years picked. The copies of a group are all
   * listed, so that they can still be told apart and picked from.
   */
  readonly shownDuplicateGroups = computed(() => {
    const years = this.yearFilter.values();

    return this.duplicateGroups().filter((group) => group.photos.some((photo) => takenIn(photo.dateTimeTaken, years)));
  });

  readonly duplicateCount = computed(() => this.shownDuplicateGroups().reduce((count, group) => count + group.photos.length, 0));

  /** How many copies each photo that has any has, besides itself, by the ID of the photo, to mark it in the grid. */
  readonly duplicateCopies = computed(() => {
    const copies = new Map<string, number>();

    for (const group of this.duplicateGroups()) {
      for (const photo of group.photos) {
        copies.set(photo.id, group.photos.length - 1);
      }
    }

    return copies;
  });

  /** The group of copies each photo that has any is in, by the ID of the photo. */
  private readonly duplicateGroupOf = computed(() => {
    const groups = new Map<string, PhotoDuplicateGroup>();

    for (const group of this.duplicateGroups()) {
      for (const photo of group.photos) {
        groups.set(photo.id, group);
      }
    }

    return groups;
  });

  /** The photo of the grid the user asked to delete, with its copies to pick from, while they pick them. */
  readonly deletingCopies = signal<{photo: Photo; copies: readonly Photo[]} | null>(null);

  /** The photo of the grid the user asked to delete, before they confirm it. */
  readonly pendingDelete = signal<Photo | null>(null);

  /** The names of the photo sources of the user, by their ID, to tell where each copy is kept. */
  readonly sourceNames = computed(() => new Map(this.sourceFilter.allOptions().map((option) => [option.value, option.label])));

  /** Whether the photos of the grid are being selected, to add tags to them all at once. */
  readonly selecting = signal(false);

  /** The photos being deleted or restored. */
  readonly busyPhotoIds = signal<ReadonlySet<string>>(new Set());

  /** The months the photos of the page were taken in, in the order they are shown in, with how many of them each. */
  readonly timelineMonths = computed(() => {
    const months: PhotoMonth[] = [];

    for (const photo of this.photos()) {
      const date = new Date(photo.dateTimeTaken);
      const year = date.getUTCFullYear();
      const month = date.getUTCMonth() + 1;
      const last = months.at(-1);

      if (last?.year === year && last.month === month) {
        last.count++;
      } else {
        months.push({year, month, count: 1});
      }
    }

    return months;
  });

  /** The month of the photos at the top of the window, by its key, see `photoMonthKey`. */
  readonly activeMonth = signal<string | null>(null);

  /** The toolbar sticks under the header, and the timeline under it, so it is measured as it wraps and the filters open. */
  readonly toolbarHeight = signal(0);

  pageIndex = 0;
  pageSize = 1000;
  pageSizes: number[] = [100, 250, 500, 1000];

  private readonly destroyRef = inject(DestroyRef);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly document = inject(DOCUMENT);
  private readonly activatedRoute = inject(ActivatedRoute);
  private readonly userPhotosService = inject(UserPhotosService);
  private readonly videosService = inject(VideosService);
  private readonly photoViewerService = inject(PhotoViewerService);
  private readonly usersPhotoSourcesClient = inject(UsersPhotoSourcesClient);
  private readonly toastService = inject(ToastService);

  private userId = 1;
  private pageConst = 'page';
  private pageSizeConst = 'pageSize';
  private sortConst = 'sort';
  private sourceConst = 'source';
  private yearConst = 'year';
  private monthConst = 'month';
  private categoryConst = 'category';
  private gpsConst = 'gps';
  private tagConst = 'tag';
  private locationConst = 'location';
  private folderConst = 'folder';
  private allFoldersConst = 'allFolders';
  private areaConst = 'area';
  private duplicatesConst = 'duplicates';
  private deletedConst = 'deleted';
  private mediaConst = 'media';

  private photosRequest?: Subscription;
  private videosRequest?: Subscription;
  private facetsRequest?: Subscription;
  /** The filter the options of the filters were last narrowed down for, so that they are asked for once for each. */
  private facetsFilter: string | null = null;

  private activeMonthFrame: number | null = null;

  private readonly injector = inject(Injector);
  private readonly toolbar = viewChild.required<ElementRef<HTMLElement>>('toolbar');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    effect(() => this.writeWidthPreference(this.selectedWidth()));

    // the selection is of the photos of the grid, so leaving it for the map or the duplicates leaves the selection
    effect(() => {
      if (this.showDuplicates() || this.selectedViewMode() !== 'thumb') {
        this.selecting.set(false);
      }
    });

    // the copies are narrowed down by the years and the months alone, so those of the copies are listed, with how many
    // groups each takes; all of them until the copies load
    effect(() => {
      if (this.showDuplicates()) {
        this.narrowDatesToDuplicates(this.duplicateGroups());
      }
    });

    afterNextRender(() => {
      const toolbar = this.toolbar().nativeElement;
      const observer = new ResizeObserver(() => this.toolbarHeight.set(toolbar.offsetHeight));

      observer.observe(toolbar);
      this.destroyRef.onDestroy(() => observer.disconnect());
    });

    // the grid is shown again, from the map or the duplicates
    effect(() => {
      if (this.selectedViewMode() === 'thumb' && !this.showDuplicates()) {
        afterNextRender(() => this.updateActiveMonth(), {injector: this.injector});
      }
    });

    this.destroyRef.onDestroy(() => {
      if (this.activeMonthFrame !== null) {
        cancelAnimationFrame(this.activeMonthFrame);
      }
    });
  }

  ngOnInit(): void {
    this.activatedRoute.queryParams.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (params) => {
        const pageIndex = params[this.pageConst];
        const pageSize = params[this.pageSizeConst];

        if (pageIndex) {
          this.pageIndex = parseInt(pageIndex) - 1;
        }

        if (pageSize) {
          this.pageSize = parseInt(pageSize);
        }

        const sort = params[this.sortConst];

        if (sort === 'asc' || sort === 'desc') {
          this.selectedSortOrder.set(sort);
        }

        this.sourceFilter.request(params[this.sourceConst]);
        this.yearFilter.request(([] as string[]).concat(params[this.yearConst] ?? [], params[this.monthConst] ?? []));
        this.categoryFilter.request(params[this.categoryConst]);
        this.gpsFilter.request(params[this.gpsConst]);
        this.tagFilter.request(params[this.tagConst]);
        this.locationFilter.request(params[this.locationConst]);
        this.folderFilter.request(params[this.folderConst]);
        this.allFolders.set(params[this.allFoldersConst] === 'true');
        // an address that is not an area leaves the photos taken anywhere, rather than none
        this.area.set(parseMapArea(params[this.areaConst]));
        this.mediaFilter.request(params[this.mediaConst]);
        this.showDuplicates.set(params[this.duplicatesConst] === 'true');
        this.showDeleted.set(!this.showDuplicates() && params[this.deletedConst] === 'true');
      },
    });

    // these options are known up front, so a value the address asks for that is not one is dropped before asking
    this.categoryFilter.setOptions(CATEGORY_OPTIONS);
    this.gpsFilter.setOptions(GPS_OPTIONS);
    this.mediaFilter.setOptions(MEDIA_OPTIONS);

    this.setImages();
    this.addQueryString();
    this.loadSources();
    this.loadYears();
    this.loadTags();
    this.loadLocations();
    this.loadFolders();

    // the duplicates list loads them itself
    if (!this.showDuplicates()) {
      this.loadDuplicateMarks();
    }
  }

  pageUpdated(event: PageEvent) {
    this.pageIndex = event.pageIndex;
    this.pageSize = event.pageSize;

    this.addQueryString();

    this.setImages();

    // the toolbar stays in view, but the photos of the new page start at the top
    this.document.defaultView?.scrollTo({top: 0});
  }

  sortOrderUpdated(sortOrder: PhotoSortOrder): void {
    this.selectedSortOrder.set(sortOrder);

    // a photo sits on a different page in the other order, so the first page is the only one worth keeping
    this.pageIndex = 0;

    this.addQueryString();
    this.setImages();
  }

  /**
   * Shows the photos of the page in the grid, or every photo with a location the filters take on the map, which
   * clusters them, rather than the page of the grid only.
   */
  viewModeUpdated(viewMode: ViewMode): void {
    if (viewMode !== this.selectedViewMode()) {
      this.selectedViewMode.set(viewMode);
      this.setImages();
    }
  }

  filterUpdated<T extends number | string>(filter: GalleryFilter<T>, values: readonly T[]): void {
    filter.pick(values);

    // the other photos fill the pages differently, so the first page is the only one worth keeping
    this.pageIndex = 0;

    this.addQueryString();

    // the copies are all loaded, and narrowed down by the years as they are listed
    if (!this.showDuplicates()) {
      this.setImages();
    }
  }

  /** Shows the photos taken anywhere again, not only those within the area of the map. */
  clearArea(): void {
    this.area.set(undefined);

    // the other photos fill the pages differently, so the first page is the only one worth keeping
    this.pageIndex = 0;

    this.addQueryString();
    this.setImages();
  }

  /** Lets every photo of the view through the filters again, those taken anywhere too. */
  resetFilters(): void {
    // the filters of the photos are left as they are while the copies, which only the years apply to, are listed
    if (this.showDuplicates()) {
      this.yearFilter.reset();
      this.addQueryString();

      return;
    }

    for (const filter of [
      this.mediaFilter,
      this.sourceFilter,
      this.folderFilter,
      this.yearFilter,
      this.categoryFilter,
      this.gpsFilter,
      this.tagFilter,
      this.locationFilter,
    ]) {
      filter.reset();
    }

    this.area.set(undefined);

    // the other photos fill the pages differently, so the first page is the only one worth keeping
    this.pageIndex = 0;

    this.addQueryString();
    this.setImages();
  }

  /** Shows the camera uploads, all the photos, the photos that are copies of one another, or the deleted ones. */
  selectView(view: GalleryView): void {
    if (view !== this.view()) {
      // the duplicates and the deleted photos are of all the folders, so the folders shown when coming back are kept
      if ((view === 'camera' || view === 'all') && this.allFolders() !== (view === 'all')) {
        this.allFolders.set(view === 'all');
      }

      // the other photos fill the pages differently, so the first page is the only one worth keeping
      if (view !== 'duplicates') {
        this.pageIndex = 0;
      }

      this.showDuplicates.set(view === 'duplicates');
      this.showDeleted.set(view === 'deleted');

      this.addQueryString();
      this.setImages();

      this.document.defaultView?.scrollTo({top: 0});
    }

    // on a narrow screen the sidebar covers the photos, so it goes once the user has picked what to see
    if (isNarrowScreen()) {
      this.sidebarOpen.set(false);
    }
  }

  toggleDuplicates(): void {
    this.showDuplicates.update((showDuplicates) => !showDuplicates);

    this.addQueryString();
    this.setImages();

    this.document.defaultView?.scrollTo({top: 0});
  }

  /** Deletes a copy, which leaves its group, and the group too once a single photo is left in it. */
  deleteDuplicate(photo: Photo): void {
    this.deleteDuplicates([photo]);
  }

  /**
   * Deletes the copies a few at a time, each leaving its group as soon as it is deleted, and the group too once a single
   * photo is left in it. The copies that could not be deleted stay, and a toast tells how many.
   */
  deleteDuplicates(photos: readonly Photo[]): void {
    photos.forEach((photo) => this.setBusy(photo.id, true));

    let failures = 0;
    let firstError: unknown;

    from(photos)
      .pipe(
        mergeMap(
          (photo) =>
            this.userPhotosService.markPhotoAsDeleted(this.userId, photo.id).pipe(
              map(() => ({photo, deleted: true})),
              catchError((error) => {
                failures++;
                firstError ??= error;

                return of({photo, deleted: false});
              }),
            ),
          DELETE_CONCURRENCY,
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ({photo, deleted}) => {
          this.setBusy(photo.id, false);

          if (deleted) {
            this.duplicateGroups.update((groups) =>
              groups
                .map((group) => ({...group, photos: group.photos.filter((copy) => copy.id !== photo.id)}))
                .filter((group) => group.photos.length > 1),
            );
          }
        },
        complete: () => {
          if (failures === 0) {
            return;
          }

          const message =
            photos.length === 1
              ? 'Could not delete the photo.'
              : failures === photos.length
                ? 'Could not delete the copies.'
                : `Could not delete ${failures} of the copies.`;

          this.toastService.error(message, firstError);
        },
      });
  }

  /** A photo with copies asks which of them to delete first; one without asks before it is moved to the deleted photos. */
  markPhotoAsDeleted(photo: Photo): void {
    const group = this.duplicateGroupOf().get(photo.id);

    if (group) {
      this.deletingCopies.set({photo, copies: group.photos});

      return;
    }

    this.pendingDelete.set(photo);
  }

  /** Deletes the photo the user agreed to move to the deleted photos. */
  confirmDeletePhoto(): void {
    const photo = this.pendingDelete();

    this.pendingDelete.set(null);

    if (photo) {
      this.changeDeleted(
        photo,
        this.userPhotosService.markPhotoAsDeleted(this.userId, photo.id),
        new Date(),
        'Could not delete the photo.',
      );
    }
  }

  /** Asks for the photos again, after they could not be loaded. */
  retry(): void {
    this.addQueryString();
    this.setImages();
  }

  /** Plays the video, stepping through the videos of the page in the order the grid shows them. */
  playVideo(video: Video): void {
    const playlist = this.photos()
      .map((photo) => this.videosByAdapterId().get(photo.id))
      .filter((shown): shown is Video => shown !== undefined);

    this.playlistVideos.set(playlist.length > 0 ? playlist : this.videos());
    this.playingIndex.set(this.playlistVideos()!.indexOf(video));
  }

  /** Plays the copy of the duplicates, stepping through every video copy listed. */
  playVideoCopy(video: Video): void {
    this.playlistVideos.set(this.shownVideoDuplicateGroups().flatMap((group) => group.videos));
    this.playingIndex.set(this.playlistVideos()!.indexOf(video));
  }

  /**
   * A click on the map: a video plays, stepping through the videos of its spot; a photo opens in the viewer, stepping
   * through the photos of its spot.
   */
  onMapOpened(selection: PhotoSelection): void {
    const byAdapterId = this.videosByAdapterId();
    const clicked = selection.photos[selection.index];
    const video = clicked ? byAdapterId.get(clicked.id) : undefined;

    if (video) {
      const playlist = selection.photos.map((photo) => byAdapterId.get(photo.id)).filter((shown): shown is Video => shown !== undefined);

      this.playlistVideos.set(playlist);
      this.playingIndex.set(playlist.indexOf(video));

      return;
    }

    const photos = selection.photos.filter((photo) => !byAdapterId.has(photo.id));

    this.photoViewerService.open(
      photos,
      photos.findIndex((photo) => photo.id === clicked?.id),
    );
  }

  /**
   * Deletes the copies picked of the photo of the grid. They leave their group, and the group goes once a single photo
   * is left in it. When the photo of the grid is one of them, a copy left takes its place, as the server would show
   * that copy now; it leaves the grid when none is left, or the filters leave the copies left out.
   */
  deleteCopies(photo: Photo, copies: readonly Photo[], picked: readonly Photo[]): void {
    this.setBusy(photo.id, true);

    forkJoin(
      picked.map((copy) =>
        this.userPhotosService.markPhotoAsDeleted(this.userId, copy.id).pipe(
          map(() => copy.id),
          catchError((error) => of({error})),
        ),
      ),
    )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((results) => {
        this.setBusy(photo.id, false);

        const deletedIds = new Set(results.filter((result): result is string => typeof result === 'string'));
        const failures = results.filter((result) => typeof result !== 'string');

        if (failures.length > 0) {
          this.toastService.error(
            failures.length === results.length ? 'Could not delete the copies.' : `Could not delete ${failures.length} of the copies.`,
            failures[0].error,
          );
        }

        if (deletedIds.size === 0) {
          return;
        }

        this.duplicateGroups.update((groups) =>
          groups
            .map((group) => ({...group, photos: group.photos.filter((copy) => !deletedIds.has(copy.id))}))
            .filter((group) => group.photos.length > 1),
        );

        if (!deletedIds.has(photo.id)) {
          return;
        }

        const sources = this.sourceFilter.values();
        const replacement = copies.find(
          (copy) =>
            !deletedIds.has(copy.id) &&
            (sources.length === 0 || (copy.photoSourceId !== undefined && sources.includes(copy.photoSourceId))),
        );

        // the deleted photos are not shown along with the others, so the copy left can take its place
        if (replacement && !this.shows(true)) {
          this.photos.update((photos) => photos.map((shown) => (shown.id === photo.id ? replacement : shown)));

          return;
        }

        this.applyDeleted(photo.id, new Date());
      });
  }

  restorePhoto(photo: Photo): void {
    this.changeDeleted(photo, this.userPhotosService.restorePhoto(this.userId, photo.id), null, 'Could not restore the photo.');
  }

  /**
   * Takes the tags the server saved for the photo. The photo stays in place, even when the tags it is now given are
   * not the ones the photos are filtered by, so that it does not vanish while its tags are being edited.
   */
  tagsUpdated({photo, tags}: PhotoTagsChange): void {
    this.photos.update((photos) => photos.map((shown) => (shown.id === photo.id ? {...shown, tags} : shown)));

    const video = this.videosByAdapterId().get(photo.id);

    if (video) {
      this.videos.update((videos) => videos.map((shown) => (shown.id === video.id ? {...shown, tags} : shown)));
    }

    // a tag may have been made, or taken off its last photo, and the counts have changed
    this.loadTags(true);
    this.loadFacets(true);
  }

  /** Tags were added to several photos at once. */
  photosTagsUpdated(photoTags: PhotoTags[]): void {
    // the backend gives the IDs as numbers, which the photos are typed as strings of
    const tagsById = new Map(photoTags.map((photo) => [String(photo.photoId), photo.tags]));

    this.photos.update((photos) =>
      photos.map((shown) => {
        const video = this.videosByAdapterId().get(shown.id);
        const tags = tagsById.get(String(shown.id)) ?? (video ? tagsById.get(String(video.id)) : undefined);

        return tags ? {...shown, tags} : shown;
      }),
    );

    this.videos.update((videos) =>
      videos.map((shown) => {
        const tags = tagsById.get(String(shown.id));

        return tags ? {...shown, tags} : shown;
      }),
    );

    this.toastService.success(`Tagged ${photoTags.length} ${photoTags.length === 1 ? 'photo' : 'photos'}.`);

    // tags may have been made, and the counts have changed
    this.loadTags(true);
    this.loadFacets(true);
  }

  /** Scrolls to the first photo of the month on the page. */
  monthSelected(month: PhotoMonth): void {
    this.scrollToMonth(photoMonthKey(month.year, month.month));
  }

  /** Finds the month of the photos at the top of the window once a frame, however often the window scrolls. */
  scheduleActiveMonth(): void {
    if (this.activeMonthFrame !== null) {
      return;
    }

    this.activeMonthFrame = requestAnimationFrame(() => {
      this.activeMonthFrame = null;
      this.updateActiveMonth();
    });
  }

  /** Whether the photos are narrowed down by any of the filters. */
  isFiltered(): boolean {
    return this.area() !== undefined || this.viewFilters().some((filter) => filter.values().length > 0);
  }

  private loadSources(): void {
    this.usersPhotoSourcesClient
      .getUserPhotoSources(this.userId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (sources) =>
          this.setFilterOptions(
            this.sourceFilter,
            sources
              .filter((source) => source.photoSourceId !== undefined)
              .map((source) => ({value: source.photoSourceId!, label: source.photoSourceName ?? `Source ${source.photoSourceId}`})),
          ),
        // the header already reports that the sources could not be loaded; the photos are just not filtered by them
        error: () => this.sourceFilter.setOptions([]),
      });
  }

  private loadYears(): void {
    this.userPhotosService
      .getUserPhotoYears(this.userId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (years) => this.setFilterOptions(this.yearFilter, dateOptions(years)),
        error: (error) => {
          this.yearFilter.setOptions([]);
          this.toastService.error('Could not load the years to filter the photos by.', error);
        },
      });
  }

  /**
   * @param keepSelection Whether the tags picked are kept, rather than the ones the address asked for: a tag made
   * since is then picked only when all of them were, and the photos are left as they are unless a tag picked is gone.
   */
  private loadTags(keepSelection = false): void {
    this.userPhotosService
      .getUserPhotoTags(this.userId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (tags) => {
          this.tags.set(tags);

          if (keepSelection) {
            this.tagFilter.request(this.tagFilter.values().map(String));
          }

          // with no tag at all, there is nothing to filter by
          this.setFilterOptions(this.tagFilter, tagOptions(tags));
        },
        error: (error) => {
          // the photos can still be tagged, with new tags
          this.tags.update((tags) => tags ?? []);

          if (!keepSelection) {
            this.tagFilter.setOptions([]);
            this.toastService.error('Could not load the tags to filter the photos by.', error);
          }
        },
      });
  }

  /**
   * The locations the photos were taken in, listed under their levels, from the countries down, after the photos in
   * no location.
   */
  private loadLocations(): void {
    this.userPhotosService
      .getUserPhotoLocations(this.userId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (locations) => this.setFilterOptions(this.locationFilter, locationOptions(locations)),
        error: (error) => {
          this.locationFilter.setOptions([]);
          this.toastService.error('Could not load the locations to filter the photos by.', error);
        },
      });
  }

  /** The folders the photos are in, by name, to narrow all the photos down to. */
  private loadFolders(): void {
    this.userPhotosService
      .getUserPhotoFolders(this.userId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (folderPaths) =>
          this.setFilterOptions(
            this.folderFilter,
            folderPaths.map((folderPath) => ({value: folderPath, label: folderLabel(folderPath)})),
            this.view() === 'all',
          ),
        error: (error) => {
          this.folderFilter.setOptions([]);
          this.toastService.error('Could not load the folders to filter the photos by.', error);
        },
      });
  }

  /**
   * @param applies Whether the filter narrows down the photos of the view, which are asked for again when the address
   * asked for a value there is no photo for.
   */
  private setFilterOptions<T extends number | string>(filter: GalleryFilter<T>, options: MultiselectOption<T>[], applies = true): void {
    // the address asked for a value there is no photo for, so the photos shown are not the ones now selected
    if (filter.setOptions(options)) {
      this.pageIndex = 0;
      this.addQueryString();

      // the duplicates are not filtered
      if (applies && !this.showDuplicates()) {
        this.setImages();
      }
    }
  }

  private addQueryString() {
    let params = new HttpParams()
      .append(this.pageConst, (this.pageIndex + 1).toString())
      .append(this.pageSizeConst, this.pageSize.toString())
      .append(this.sortConst, this.selectedSortOrder());

    for (const media of this.mediaFilter.values()) {
      params = params.append(this.mediaConst, media);
    }

    for (const sourceId of this.sourceFilter.values()) {
      params = params.append(this.sourceConst, sourceId.toString());
    }

    const dates = splitDates(this.yearFilter.values());

    for (const year of dates.years) {
      params = params.append(this.yearConst, year.toString());
    }

    for (const month of dates.months) {
      params = params.append(this.monthConst, month.toString());
    }

    for (const category of this.categoryFilter.values()) {
      params = params.append(this.categoryConst, category.toString());
    }

    for (const gps of this.gpsFilter.values()) {
      params = params.append(this.gpsConst, gps.toString());
    }

    for (const tag of this.tagFilter.values()) {
      params = params.append(this.tagConst, tag.toString());
    }

    for (const location of this.locationFilter.values()) {
      params = params.append(this.locationConst, location.toString());
    }

    if (this.allFolders()) {
      params = params.append(this.allFoldersConst, 'true');
    }

    // only all the photos are narrowed down by their folders
    if (this.view() === 'all') {
      for (const folderPath of this.folderFilter.values()) {
        params = params.append(this.folderConst, folderPath);
      }
    }

    const area = this.area();

    if (area) {
      params = params.append(this.areaConst, formatMapArea(area));
    }

    if (this.showDuplicates()) {
      params = params.append(this.duplicatesConst, 'true');
    }

    if (this.showDeleted()) {
      params = params.append(this.deletedConst, 'true');
    }

    this.location.go(this.router.url.split('?')[0], params.toString());
  }

  private setImages() {
    this.photosRequest?.unsubscribe();
    this.videosRequest?.unsubscribe();
    this.playlistVideos.set(null);
    this.playingIndex.set(null);
    this.photoPage = [];
    this.videoPage = [];
    this.videos.set([]);

    if (this.showDuplicates()) {
      this.loadDuplicates();
      this.loadVideoDuplicates();
      this.loadFacets();

      return;
    }

    // the photos may be left out by a filter that picks nothing, but the options of the others are still narrowed down
    this.loadFacets();

    if (this.nothingSelected()) {
      this.photos.set([]);
      this.photoTotal.set(0);
      this.videoTotal.set(0);
      this.failed.set(false);
      this.showSpinner.set(false);

      return;
    }

    this.showSpinner.set(true);
    this.failed.set(false);

    const filter = this.photoFilter();

    if (this.selectedViewMode() === 'map') {
      if (this.showsPhotos()) {
        this.loadMapPhotos(this.mapFilter());
      } else {
        this.photoTotal.set(0);
      }

      if (this.showsVideos()) {
        this.loadMapVideos();
      } else {
        this.videoTotal.set(0);
      }

      return;
    }

    // a page of the photos and of the videos of the page is asked for of each, so that the two together land on it
    const top = this.pageSize * (this.pageIndex + 1);

    if (!this.showsPhotos()) {
      this.photoTotal.set(0);
    } else {
      // a request still on its way is dropped, so an answer for the previous filter cannot land after this one
      this.photosRequest = this.fetchUpTo(top, (chunkTop, skip) =>
        this.userPhotosService.getUserPhotos(this.userId, chunkTop, skip, this.selectedSortOrder(), filter),
      )
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (pagedResponse) => {
            this.photoTotal.set(pagedResponse.total);
            this.photoPage = pagedResponse.values;
            this.mergeItems();
            this.showSpinner.set(false);

            // the grid of the new photos is drawn first
            afterNextRender(() => this.updateActiveMonth(), {injector: this.injector});
          },
          error: (error) => {
            this.photoPage = [];
            this.photoTotal.set(0);
            this.mergeItems();
            this.failed.set(true);
            this.showSpinner.set(false);
            this.toastService.error('Could not load the photos.', error);
          },
        });
    }

    if (this.showsVideos()) {
      this.loadVideoPage(top);
    } else {
      this.videoTotal.set(0);
    }
  }

  /**
   * The photos and the videos asked for so far, merged by the dates they were taken in, in the order picked, as the
   * page of them: each endpoint was asked for everything up to the end of this page, so the merged page is exact.
   */
  private mergeItems(onMap = false): void {
    const direction = onMap || this.selectedSortOrder() === 'asc' ? 1 : -1;
    const byDate = (a: Date | string, b: Date | string) => (new Date(a).getTime() - new Date(b).getTime()) * direction;
    const items = [...this.photoPage, ...this.videoPage.map(videoAdapter)].sort((a, b) => byDate(a.dateTimeTaken, b.dateTimeTaken));
    const skip = this.pageSize * this.pageIndex;

    this.videos.set([...this.videoPage].sort((a, b) => byDate(a.dateTimeTaken, b.dateTimeTaken)));
    this.photos.set(onMap ? items : items.slice(skip, skip + this.pageSize));
  }

  /** The folders to ask for the videos of: the camera uploads by theirs of the phones, all the videos by the folders picked. */
  private videoFolders(): readonly string[] {
    return this.view() === 'all' ? this.folderFilter.values() : CAMERA_FOLDERS;
  }

  private videoTagQuery(): {tagIds: readonly number[]; untagged: boolean} {
    const tags = this.tagFilter.values();

    return {tagIds: tags.filter((tag) => tag !== UNTAGGED), untagged: tags.includes(UNTAGGED)};
  }

  private videoLocationQuery(): {locationIds: readonly number[]; unknownLocation: boolean} {
    const locations = this.locationFilter.values();

    return {
      locationIds: locations.filter((location) => location !== UNKNOWN_LOCATION),
      unknownLocation: locations.includes(UNKNOWN_LOCATION),
    };
  }

  /**
   * Everything up to `end` of a paged endpoint, asked for in chunks of `MAX_TOP` at once, since the backend takes no
   * more than that per request: the page beyond the first of a full page size needs more than one chunk of each kind.
   */
  private fetchUpTo<T>(end: number, fetch: (top: number, skip: number) => Observable<PagedResponse<T>>): Observable<PagedResponse<T>> {
    const chunks: Observable<PagedResponse<T>>[] = [];

    for (let skip = 0; skip < end; skip += MAX_TOP) {
      chunks.push(fetch(Math.min(MAX_TOP, end - skip), skip));
    }

    if (chunks.length === 0) {
      const empty = new PagedResponse<T>();
      empty.total = 0;
      empty.values = [];
      empty.limit = 0;
      empty.offset = 0;

      return of(empty);
    }

    return forkJoin(chunks).pipe(
      map((responses) => {
        const merged = new PagedResponse<T>();
        merged.total = responses[0].total;
        merged.values = responses.flatMap((response) => response.values);
        merged.limit = end;
        merged.offset = 0;

        return merged;
      }),
    );
  }

  /** A page of the videos, asked for along with the photos; the photos stay shown when the videos could not be loaded. */
  private loadVideoPage(top: number): void {
    const {tagIds, untagged} = this.videoTagQuery();
    const {locationIds, unknownLocation} = this.videoLocationQuery();

    this.videosRequest = this.fetchUpTo(top, (chunkTop, skip) =>
      this.videosService.getUserVideos(
        this.userId,
        chunkTop,
        skip,
        this.selectedSortOrder(),
        this.videoFolders(),
        this.yearFilter.values(),
        locationIds,
        unknownLocation,
        tagIds,
        untagged,
      ),
    )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (pagedResponse) => {
          this.videoTotal.set(pagedResponse.total);
          this.videoPage = pagedResponse.values;
          this.mergeItems();

          // with the videos alone shown there are no photos to wait for
          if (!this.showsPhotos()) {
            this.showSpinner.set(false);
          }
        },
        error: (error) => {
          this.videoTotal.set(0);
          this.videoPage = [];
          this.mergeItems();

          if (!this.showsPhotos()) {
            this.failed.set(true);
            this.showSpinner.set(false);
          }

          this.toastService.error('Could not load the videos.', error);
        },
      });
  }

  /** Every video with a location the filters take, at once: the map clusters them, so it has no pages. */
  private loadMapVideos(): void {
    const {tagIds, untagged} = this.videoTagQuery();
    const {locationIds, unknownLocation} = this.videoLocationQuery();

    this.videosRequest = this.videosService
      .getUserGeotaggedVideos(this.userId, this.videoFolders(), this.yearFilter.values(), locationIds, unknownLocation, tagIds, untagged)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (videos) => {
          this.videoTotal.set(videos.length);
          this.videoPage = videos;
          this.mergeItems(true);

          if (!this.showsPhotos()) {
            this.showSpinner.set(false);
          }
        },
        error: (error) => {
          this.videoTotal.set(0);
          this.videoPage = [];
          this.mergeItems(true);

          if (!this.showsPhotos()) {
            this.failed.set(true);
            this.showSpinner.set(false);
          }

          this.toastService.error('Could not load the videos.', error);
        },
      });
  }

  /** Every photo with a location the filter takes, at once: the map clusters them, so it has no pages. */
  private loadMapPhotos(filter: PhotoFilter): void {
    this.photosRequest = this.userPhotosService
      .getUserGeotaggedPhotos(this.userId, filter)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (photos) => {
          this.photoTotal.set(photos.length);
          this.photoPage = photos;
          this.mergeItems(true);
          this.showSpinner.set(false);
        },
        error: (error) => {
          this.photoPage = [];
          this.photoTotal.set(0);
          this.mergeItems(true);
          this.failed.set(true);
          this.showSpinner.set(false);
          this.toastService.error('Could not load the photos.', error);
        },
      });
  }

  /**
   * Lists only the years and the months the copies were taken in, with how many groups each takes, as they are narrowed
   * down by them alone; all of them while there are no copies, such as until they load.
   */
  private narrowDatesToDuplicates(groups: readonly PhotoDuplicateGroup[]): void {
    this.yearFilter.narrowTo(
      groups.length > 0 ? dateCounts(groups.map((group) => group.photos.map((photo) => photo.dateTimeTaken))) : null,
    );
  }

  /**
   * Lists only the options of each filter that take some photo along with the other filters, such as the years of the
   * photos in the folders picked; see `GalleryFilter.narrowTo`. The copies are narrowed down by the years alone, as
   * they are listed, so every option is listed for them.
   * @param force Whether the options are narrowed down again for the same filter, as the photos have changed.
   */
  private loadFacets(force = false): void {
    // the map shows only the photos with a GPS location, so it counts only those, see mapFilter
    const onMap = this.selectedViewMode() === 'map';
    const filter = onMap ? this.mapFilter() : this.photoFilter();
    const key = this.showDuplicates() ? 'duplicates' : JSON.stringify(filter);

    if (key === this.facetsFilter && !force) {
      return;
    }

    this.facetsFilter = key;
    this.facetsRequest?.unsubscribe();

    if (this.showDuplicates()) {
      // the years and the months are narrowed down to those of the copies as they load, see the constructor
      for (const narrowed of this.narrowedFilters().filter((narrowed) => narrowed !== this.yearFilter)) {
        narrowed.narrowTo(null);
      }

      this.narrowDatesToDuplicates(this.duplicateGroups());

      return;
    }

    this.facetsRequest = this.userPhotosService
      .getUserPhotoFacets(this.userId, filter)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (facets) => {
          this.sourceFilter.narrowTo(facetCounts(facets.photoSources));
          this.folderFilter.narrowTo(facetCounts(facets.folders));
          this.yearFilter.narrowTo([...facetCounts(facets.years), ...facetCounts(facets.months)]);
          this.categoryFilter.narrowTo(facetCounts(facets.categories));
          // the photos with no GPS location are not on the map, so they are not listed there either
          this.gpsFilter.narrowTo(
            facets.gps.filter(({value}) => value || !onMap).map(({value, count}) => [value ? WITH_GPS : WITHOUT_GPS, count]),
          );
          this.tagFilter.narrowTo([...facetCounts(facets.tags), [UNTAGGED, facets.untaggedCount]]);
          this.locationFilter.narrowTo([...facetCounts(facets.locations), [UNKNOWN_LOCATION, facets.unknownLocationCount]]);
        },
        error: () => {
          // every option stays listed, as it was, and the photos are narrowed down by those picked all the same
          this.facetsFilter = null;
        },
      });
  }

  private narrowedFilters(): readonly GalleryFilter<number | string>[] {
    return [
      this.sourceFilter,
      this.folderFilter,
      this.yearFilter,
      this.categoryFilter,
      this.gpsFilter,
      this.tagFilter,
      this.locationFilter,
    ];
  }

  /**
   * The filter of the photos on the map, which shows only those with a GPS location, and counts only those: they are
   * asked for as such, so that a photo is shown as the first of its copies with one, as it is counted. The photos
   * without one alone, when picked so, are asked for all the same, and the map has none to show.
   */
  private mapFilter(): PhotoFilter {
    const filter = this.photoFilter();

    return {...filter, hasGps: filter.hasGps ?? true};
  }

  private photoFilter(): PhotoFilter {
    return {
      sourceIds: this.sourceFilter.values(),
      ...splitDates(this.yearFilter.values()),
      categories: this.showDeleted() ? [PhotoCategory.Deleted] : (this.categoryFilter.values() as PhotoCategory[]),
      hasGps: this.hasGps(),
      allFolders: this.showDeleted() || this.allFolders(),
      tagIds: this.tagFilter.values().filter((tag) => tag !== UNTAGGED),
      untagged: this.tagFilter.values().includes(UNTAGGED),
      area: this.area(),
      locationIds: this.locationFilter.values().filter((location) => location !== UNKNOWN_LOCATION),
      unknownLocation: this.locationFilter.values().includes(UNKNOWN_LOCATION),
      folderPaths: this.view() === 'all' ? this.folderFilter.values() : [],
    };
  }

  /**
   * Scrolls the first photo of the month to just under the toolbar.
   */
  private scrollToMonth(key: string): void {
    const thumb = this.host.nativeElement.querySelector<HTMLElement>(`[data-month="${key}"]`);
    const window = this.document.defaultView;

    if (!thumb || !window) {
      return;
    }

    const top = thumb.getBoundingClientRect().top + window.scrollY - this.toolbar().nativeElement.getBoundingClientRect().bottom;

    // a little gap, so the row does not look cut off by the toolbar
    window.scrollTo({top: Math.max(0, top - 12)});
    this.activeMonth.set(key);
  }

  /** The month of the first photo not hidden under the toolbar, found among the photos of the grid by bisection. */
  private updateActiveMonth(): void {
    const thumbs = this.host.nativeElement.querySelectorAll<HTMLElement>('[data-month]');

    if (thumbs.length === 0) {
      this.activeMonth.set(null);

      return;
    }

    const top = this.toolbar().nativeElement.getBoundingClientRect().bottom;
    let low = 0;
    let high = thumbs.length - 1;

    while (low < high) {
      const middle = Math.floor((low + high) / 2);

      if (thumbs[middle].getBoundingClientRect().bottom > top) {
        high = middle;
      } else {
        low = middle + 1;
      }
    }

    this.activeMonth.set(thumbs[low].dataset['month'] ?? null);
  }

  private loadDuplicates(): void {
    this.showSpinner.set(true);
    this.failed.set(false);

    this.photosRequest = this.userPhotosService
      .getUserPhotoDuplicates(this.userId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (groups) => {
          this.duplicateGroups.set(groups);
          this.showSpinner.set(false);
        },
        error: (error) => {
          this.duplicateGroups.set([]);
          this.failed.set(true);
          this.showSpinner.set(false);
          this.toastService.error('Could not load the duplicate photos.', error);
        },
      });
  }

  /** The groups of video copies, listed under the photo copies; they load without holding up the photos. */
  private loadVideoDuplicates(): void {
    this.videosService
      .getUserVideoDuplicates(this.userId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (groups) => this.videoDuplicateGroups.set(groups),
        error: (error) => {
          this.videoDuplicateGroups.set([]);
          this.toastService.error('Could not load the duplicate videos.', error);
        },
      });
  }

  /** Loads the groups of copies to mark the photos that have any, with no spinner, as the photos are what is waited for. */
  private loadDuplicateMarks(): void {
    this.userPhotosService
      .getUserPhotoDuplicates(this.userId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (groups) => this.duplicateGroups.set(groups),
        // the photos are shown all the same, only unmarked
        error: () => undefined,
      });
  }

  /**
   * Marks the photo as deleted, or not, once the server has. It stays in place when the photos shown take it either
   * way, and leaves otherwise, without loading the page again, so that the grid does not jump back to the top.
   */
  private changeDeleted(photo: Photo, request: Observable<void>, deletedOn: Date | null, failure: string): void {
    this.setBusy(photo.id, true);

    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.setBusy(photo.id, false);
        this.applyDeleted(photo.id, deletedOn);
        // the photo may have been the last of a year, a folder, and so on
        this.loadFacets(true);
      },
      error: (error) => {
        this.setBusy(photo.id, false);
        this.toastService.error(failure, error);
      },
    });
  }

  /** Marks the photo of the grid as deleted, or not, keeping it in place when the photos shown take it either way. */
  private applyDeleted(photoId: string, deletedOn: Date | null): void {
    // the photos were loaded again meanwhile, and the server already left it out of them, or not
    if (!this.photos().some((shown) => shown.id === photoId)) {
      return;
    }

    if (this.shows(deletedOn !== null)) {
      this.photos.update((photos) => photos.map((shown) => (shown.id === photoId ? {...shown, deletedOn} : shown)));

      return;
    }

    this.photos.update((photos) => photos.filter((shown) => shown.id !== photoId));
    this.photoPage = this.photoPage.filter((shown) => shown.id !== photoId);
    this.photoTotal.update((count) => count - 1);

    // the page was emptied, but the photos after it would move up into it
    if (this.photos().length === 0 && this.totalCount() > 0) {
      this.pageIndex = Math.min(this.pageIndex, Math.ceil(this.totalCount() / this.pageSize) - 1);
      this.addQueryString();
      this.setImages();
    }
  }

  /** Whether the photos shown take the deleted photos, or the ones that are not. */
  private shows(deleted: boolean): boolean {
    return deleted === this.showDeleted();
  }

  private setBusy(photoId: string, busy: boolean): void {
    this.busyPhotoIds.update((ids) => {
      const updated = new Set(ids);

      if (busy) {
        updated.add(photoId);
      } else {
        updated.delete(photoId);
      }

      return updated;
    });
  }

  /** Whether the photos to take have a GPS location, undefined when both kinds are picked and nothing is narrowed. */
  private hasGps(): boolean | undefined {
    const values = this.gpsFilter.values();

    return values.length === 1 ? values[0] === WITH_GPS : undefined;
  }

  private readWidthPreference(): GalleryWidth {
    try {
      return localStorage.getItem(WIDTH_STORAGE_KEY) === 'full' ? 'full' : 'contained';
    } catch {
      // Storage can be unavailable (private mode, blocked cookies); the default is fine.
      return 'contained';
    }
  }

  private writeWidthPreference(width: GalleryWidth): void {
    try {
      localStorage.setItem(WIDTH_STORAGE_KEY, width);
    } catch {
      // Ignore: the preference just will not survive a reload.
    }
  }
}
