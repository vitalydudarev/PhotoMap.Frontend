import {NgTemplateOutlet} from '@angular/common';
import {Component, DestroyRef, OnInit, computed, inject, signal} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {ActivatedRoute, Router} from '@angular/router';
import {EMPTY, Observable, catchError, forkJoin, from, map, of, switchMap} from 'rxjs';
import {UserPhotoSourceDto, UsersPhotoSourcesClient} from 'src/app/shared/models/photomap-backend.swagger';
import {AlertComponent} from 'src/app/shared/ui/alert/alert.component';
import {ButtonDirective} from 'src/app/shared/ui/button/button.directive';
import {CardComponent} from 'src/app/shared/ui/card/card.component';
import {ConfirmDialogComponent} from 'src/app/shared/ui/confirm/confirm-dialog.component';
import {IconComponent} from 'src/app/shared/ui/icon/icon.component';
import {ProgressBarComponent} from 'src/app/shared/ui/progress-bar/progress-bar.component';
import {SegmentedComponent, SegmentedOption} from 'src/app/shared/ui/segmented/segmented.component';
import {SpinnerComponent} from 'src/app/shared/ui/spinner/spinner.component';
import {TabOption, TabsComponent, tabId, tabPanelId} from 'src/app/shared/ui/tabs/tabs.component';

import {
  PhotoSourceStatus,
  isPhotoSourceResumable,
  isPhotoSourceRunning,
  parsePhotoSourceStatus,
  photoSourceStatusLabel,
} from '../../core/models/photo-source-status.model';
import {HubError, HubProgress, HubRetry} from '../../core/models/hub-notification.model';
import {PhotoSourceProgress} from '../../core/models/photo-source-progress.model';
import {
  FailedDownload,
  MissingDownload,
  SourceDownloadContent,
  SourceDownloadKind,
  SourceDownloadStatus,
} from '../../core/models/source-download.model';
import {FailedFile} from '../../core/models/failed-file.model';
import {FailedPreview} from '../../core/models/failed-preview.model';
import {CameraUploadsProcessingCommand, CameraUploadsService} from '../../core/services/camera-uploads.service';
import {FailedPreviewsService} from '../../core/services/failed-previews.service';
import {NotificationHubService} from '../../core/services/notification-hub.service';
import {OtherUploadsProcessingCommand, OtherUploadsService} from '../../core/services/other-uploads.service';
import {PhotoSourceAuthService} from '../../core/services/photo-source-auth.service';
import {SourceDownloadsService} from '../../core/services/source-downloads.service';
import {ToastService} from '../../core/services/toast.service';
import {VideoProcessingCommand, VideosService} from '../../core/services/videos.service';

/**
 * Supplied through the route's `data`, see `app.routes.ts`: the page shows the source of this `photoSourceName`, so
 * that it does not hard-code a backend id. The route of the page is also the OAuth redirect URI of the source.
 */
export interface PhotoSourcePageConfig {
  sourceName: string;
}

/**
 * The tabs of the page: the processing of the camera uploads, of the other uploads and of the videos, and the downloads
 * of the files, each running apart from the others. A source has the tabs of what it supports.
 */
export type SourceTab = 'camera-uploads' | 'other-uploads' | 'videos' | 'download' | 'folder-download' | 'failed-previews';

const SOURCE_TABS: readonly SourceTab[] = ['camera-uploads', 'other-uploads', 'videos', 'download', 'folder-download', 'failed-previews'];

const TAB_PARAM = 'tab';
const TABS_ID_PREFIX = 'source';

/** Where the processing of the photos, or of the videos, of a source has got to. */
interface ProcessingState {
  status?: PhotoSourceStatus;
  processed: number;
  failed: number;
  total: number;
  lastUpdatedAt?: string;
  error: string;
  /** The files found so far while the run is loading the list of the files it takes, absent once it has loaded it. */
  listed?: number;
}

/** What the user picks to download, as the segmented control takes it. */
export type DownloadChoice = 'photos' | 'videos' | 'all';

/** Where a download of the original files of a source has got to, and what it downloads. */
interface DownloadState extends ProcessingState {
  kind: SourceDownloadKind;
  choice: DownloadChoice;
  /**
   * The folder a chosen folder download takes its files from, as the user types it in, and the one the last download
   * has taken them from until then. Empty for the folder the photos are processed from.
   */
  folder: string;
  targetFolder?: string;
  /** The last download has taken only the files that failed before, rather than the folder. */
  retryingFailed: boolean;
  /** The last chosen folder download has taken the photos of the other uploads, which their Sync local starts. */
  otherUploads: boolean;
  /** The files found downloaded whole when the last download started. */
  alreadyDownloaded: number;
  /** The files that failed to download, over all downloads, and are not downloaded yet. */
  failedFiles: readonly FailedDownload[];
  /**
   * The files the last download has found missing from the folder it saves to, with what has become of each. Sync
   * local shows them: that of the camera uploads runs the download of the folder the photos are processed from, that
   * of the other uploads the chosen folder download.
   */
  missingFiles: readonly MissingDownload[];
}

/** A run of its own apart from the processing of the camera uploads: of the videos or of the other uploads. */
interface RunState extends ProcessingState {
  /** How far the run retrying the failed files has got, while one is going. */
  retry?: HubRetry;
  /** The photos, or videos, that failed and are not saved yet, which a retry takes. */
  failedFiles?: readonly FailedFile[];
}

interface SourceState extends ProcessingState {
  source: UserPhotoSourceDto;
  /** How far the run retrying the failed files has got, while one is going. */
  retry?: HubRetry;
  /** The camera uploads that failed and are not saved yet, which a retry takes. */
  failedFiles: readonly FailedFile[];
  /** Only the sources whose videos the backend imports have them processed, see `VIDEO_SOURCE_NAMES`. */
  videos?: RunState;
  /**
   * The other uploads, the photos outside the folder of the camera uploads, processed by a run of their own; only the
   * sources whose other uploads the backend imports have them, see `OTHER_UPLOADS_SOURCE_NAMES`.
   */
  otherUploads?: RunState;
  download: DownloadState;
  /** Only the sources whose folders can be chosen have them downloaded, see `FOLDER_DOWNLOAD_SOURCE_NAMES`. */
  folderDownload?: DownloadState;
}

interface ProcessingView {
  isRunning: boolean;
  /** Whether the uploads have been processed before, so that there are files to sync. */
  hasRun: boolean;
  statusLabel: string;
  lastUpdated?: string;
  /** Whether the run knows how many files it takes, so that the progress bar shows how far it has got. */
  progressKnown: boolean;
  progressPercent: number;
  progressLabel: string;
  /** How many files the run has found while it loads the list of the files it takes, before it processes any. */
  listingLabel?: string;
}

export interface RunView extends Omit<RunState, 'retry'>, ProcessingView {
  action: string;
  /** How far a run retrying the failed files has got, which the progress bar shows instead of the counters. */
  retryLabel?: string;
}

export interface DownloadView extends DownloadState, ProcessingView {
  action: string;
  /** What the download takes, for the user to read while it runs. */
  choiceLabel: string;
  /** The files the last download has not got, those that failed among them; 0 while it runs. */
  missing: number;
  /** How many of the files found missing the last download has downloaded, has failed, and is still to get to. */
  missingCounts: Record<MissingDownload['status'], number>;
}

export interface SourceView extends Omit<SourceState, 'retry' | 'videos' | 'otherUploads' | 'download' | 'folderDownload'>, ProcessingView {
  id: number;
  name: string;
  isAuthorized: boolean;
  /**
   * Stopping cancels the run rather than discarding it, and starting again resumes it, so the button offers
   * Pause and Continue instead of Stop and Start.
   */
  action: string;
  tokenExpires?: string;
  /**
   * How far a run retrying the failed files has got, which the progress bar shows instead of the counters of the
   * folder: the files retried are counted in them already.
   */
  retryLabel?: string;
  videos?: RunView;
  otherUploads?: RunView;
  download: DownloadView;
  folderDownload?: DownloadView;
}

const DOWNLOAD_CONTENTS: Record<DownloadChoice, SourceDownloadContent> = {
  photos: SourceDownloadContent.Photos,
  videos: SourceDownloadContent.Videos,
  all: SourceDownloadContent.All,
};

/** The sources whose folders can be chosen to download from, by `photoSourceName`. */
const FOLDER_DOWNLOAD_SOURCE_NAMES: readonly string[] = ['Yandex.Disk'];

const DOWNLOAD_CHOICE_LABELS: Record<DownloadChoice, string> = {
  photos: 'Photos',
  videos: 'Videos',
  all: 'Photos and videos',
};

/** The sources the backend imports the videos of, by `photoSourceName`. */
const VIDEO_SOURCE_NAMES: readonly string[] = ['Yandex.Disk'];

/** The sources the backend imports the other uploads of, the photos outside the camera uploads, by `photoSourceName`. */
const OTHER_UPLOADS_SOURCE_NAMES: readonly string[] = ['Yandex.Disk'];

type RunKey = 'videos' | 'otherUploads';

// TODO: take the user ID from cookies
const USER_ID = 1;

@Component({
  selector: 'app-photo-source-page',
  templateUrl: './photo-source-page.component.html',
  styleUrl: './photo-source-page.component.scss',
  imports: [
    AlertComponent,
    ButtonDirective,
    CardComponent,
    ConfirmDialogComponent,
    IconComponent,
    NgTemplateOutlet,
    ProgressBarComponent,
    SegmentedComponent,
    SpinnerComponent,
    TabsComponent,
  ],
})
export class PhotoSourcePageComponent implements OnInit {
  readonly isLoading = signal(true);

  /** The failed files of the source with their previews, undefined until the tab has loaded them. */
  readonly failedPreviews = signal<readonly FailedPreview[] | undefined>(undefined);
  readonly isLoadingFailedPreviews = signal(false);
  readonly hasMissingPreviews = computed(() => this.failedPreviews()?.some((failedPreview) => !failedPreview.previewUrl) ?? false);

  /** The destructive action waiting for the user to agree to it. */
  readonly confirmation = signal<{heading: string; message: string; confirmLabel: string; action: () => void} | null>(null);

  readonly failedPreviewOrigins: Record<FailedPreview['origin'], string> = {
    Processing: 'Processing',
    Download: 'Download',
    FolderDownload: 'Folder download',
  };

  /** The name of the source of the page, shown until the backend has told about it. */
  readonly sourceName = signal('');

  readonly tabsIdPrefix = TABS_ID_PREFIX;
  readonly tabId = tabId;
  readonly tabPanelId = tabPanelId;

  /** The size of a file, as the table of the files Sync local has found missing shows it. */
  readonly fileSizeLabel = fileSizeLabel;

  readonly downloadChoices: readonly SegmentedOption<DownloadChoice>[] = [
    {value: 'photos', label: 'Photos', icon: 'image'},
    {value: 'videos', label: 'Videos', icon: 'video'},
    {value: 'all', label: 'Both'},
  ];

  private readonly states = signal<readonly SourceState[]>([]);

  readonly sources = computed(() => this.states().map(toView));
  readonly isAnyRunning = computed(() =>
    this.sources().some((source) => source.isRunning || source.videos?.isRunning || source.otherUploads?.isRunning),
  );

  /** The source of the page, undefined until it has loaded or when the backend has no source of its name. */
  readonly source = computed<SourceView | undefined>(() => this.sources()[0]);

  private readonly requestedTab = signal<SourceTab>('camera-uploads');

  /** The tabs of what the source supports, marked while their runs are going. */
  readonly tabs = computed<readonly TabOption<SourceTab>[]>(() => {
    const source = this.source();

    if (!source) {
      return [];
    }

    return [
      {value: 'camera-uploads', label: 'Photos (camera uploads)', icon: 'image', busy: source.isRunning},
      ...(source.otherUploads
        ? [
            {
              value: 'other-uploads' as const,
              label: 'Photos (other uploads)',
              icon: 'image' as const,
              busy: source.otherUploads.isRunning,
            },
          ]
        : []),
      ...(source.videos ? [{value: 'videos' as const, label: 'Videos', icon: 'video' as const, busy: source.videos.isRunning}] : []),
      {value: 'download', label: 'Download', icon: 'download', busy: source.download.isRunning},
      ...(source.folderDownload
        ? [
            {
              value: 'folder-download' as const,
              label: 'Download a folder',
              icon: 'download' as const,
              busy: source.folderDownload.isRunning,
            },
          ]
        : []),
      {value: 'failed-previews', label: 'Failed previews', icon: 'alert-triangle'},
    ];
  });

  /** The tab asked for, or the camera uploads when the source has no such tab. */
  readonly tab = computed<SourceTab>(() => {
    const requestedTab = this.requestedTab();

    return this.tabs().some((tab) => tab.value === requestedTab) ? requestedTab : 'camera-uploads';
  });

  private readonly destroyRef = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toastService = inject(ToastService);
  private readonly authService = inject(PhotoSourceAuthService);
  private readonly hubService = inject(NotificationHubService);
  private readonly usersPhotoSourcesClient = inject(UsersPhotoSourcesClient);
  private readonly cameraUploadsService = inject(CameraUploadsService);
  private readonly videosService = inject(VideosService);
  private readonly otherUploadsService = inject(OtherUploadsService);
  private readonly sourceDownloadsService = inject(SourceDownloadsService);
  private readonly failedPreviewsService = inject(FailedPreviewsService);

  ngOnInit(): void {
    const config = this.route.snapshot.data['config'] as PhotoSourcePageConfig;
    const snapshot = this.route.snapshot;

    this.sourceName.set(config.sourceName);
    this.requestedTab.set(toSourceTab(snapshot.queryParamMap.get(TAB_PARAM)));

    // the provider redirects back onto the page of the source: the flow is finished before the page loads
    if (snapshot.queryParamMap.has('code') || snapshot.fragment?.includes('access_token')) {
      this.completeAuthorization(config.sourceName);

      return;
    }

    this.load();
  }

  /** The tab chosen is kept in the address, so that the page opens on it again. */
  selectTab(tab: SourceTab): void {
    this.requestedTab.set(tab);
    this.router.navigate([], {relativeTo: this.route, queryParams: {[TAB_PARAM]: tab}, replaceUrl: true});

    // loaded each time the tab is opened: the previews are downloaded in the background meanwhile
    if (this.tab() === 'failed-previews') {
      this.loadFailedPreviews();
    }
  }

  /** The failed files of the source, with the previews the backend has downloaded of them so far. */
  loadFailedPreviews(): void {
    const source = this.source();

    if (!source) {
      return;
    }

    this.isLoadingFailedPreviews.set(true);

    this.failedPreviewsService
      .getFailedPreviews(USER_ID, source.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (failedPreviews) => {
          this.failedPreviews.set(failedPreviews);
          this.isLoadingFailedPreviews.set(false);
        },
        error: (error) => {
          this.isLoadingFailedPreviews.set(false);
          this.toastService.error(`Could not load the failed files of ${source.name}.`, error);
        },
      });
  }

  /** Has the previews not downloaded tried again, those given up on as well. */
  retryFailedPreviews(source: SourceView): void {
    this.failedPreviewsService
      .retry(USER_ID, source.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.failedPreviews.update((failedPreviews) =>
            failedPreviews?.map((failedPreview) =>
              failedPreview.previewStatus === 'Ready' ? failedPreview : {...failedPreview, previewStatus: 'Pending' as const},
            ),
          );
          this.toastService.success(`Downloading the missing previews of ${source.name} again. Refresh to see them.`);
        },
        error: (error) => this.toastService.error(`Failed to download the previews of ${source.name} again.`, error),
      });
  }

  authorize(sourceId: number): void {
    this.authService
      .startAuthorization(sourceId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: (error) => this.toastService.error('Could not start authorization for this photo source.', error),
      });
  }

  startStopProcessing(source: SourceView): void {
    const starting = !source.isRunning;
    const resuming = starting && isPhotoSourceResumable(source.status);

    this.cameraUploadsService
      .runCommand(USER_ID, source.id, starting ? CameraUploadsProcessingCommand.Start : CameraUploadsProcessingCommand.Stop)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.patch(source.id, {status: starting ? PhotoSourceStatus.InProgress : PhotoSourceStatus.Stopped, error: ''});
          this.toastService.success(
            `${starting ? (resuming ? 'Resumed' : 'Started') : 'Paused'} processing the camera uploads of ${source.name}.`,
          );
        },
        error: (error) =>
          this.toastService.error(`Failed to ${starting ? 'start' : 'pause'} processing the camera uploads of ${source.name}.`, error),
      });
  }

  /**
   * Processes again only the camera uploads that failed, without listing their folder. The backend keeps them over all
   * runs, and counts them as failed until they are saved.
   */
  retryFailedProcessing(source: SourceView): void {
    this.cameraUploadsService
      .runCommand(USER_ID, source.id, CameraUploadsProcessingCommand.RetryFailed)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.patch(source.id, {status: PhotoSourceStatus.InProgress, error: '', retry: {total: 0, retried: 0, recovered: 0}});
          this.toastService.success(`Retrying the ${countLabel(source.failed, 'failed photo')} of the camera uploads of ${source.name}.`);
        },
        error: (error) => this.toastService.error(`Failed to retry the failed photos of the camera uploads of ${source.name}.`, error),
      });
  }

  /**
   * Checks the camera uploads the runs have been through, the ones uploaded before the last run that has listed them,
   * and downloads those that are neither saved nor failed. The ones uploaded since are left to Start processing.
   */
  syncCameraUploads(source: SourceView): void {
    this.cameraUploadsService
      .runCommand(USER_ID, source.id, CameraUploadsProcessingCommand.Sync)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.patch(source.id, {status: PhotoSourceStatus.InProgress, error: '', retry: undefined});
          this.toastService.success(`Syncing the camera uploads of ${source.name}.`);
        },
        error: (error) => this.toastService.error(`Failed to sync the camera uploads of ${source.name}.`, error),
      });
  }

  /**
   * Lists the files of the folder of the camera uploads, photos and videos alike, and downloads those missing from the
   * downloads folder of the backend, next to its thumbs folder. It is the download of the folder the photos are
   * processed from, so the Download tab shows it too; the files that fail are kept with its failed files.
   */
  syncLocal(source: SourceView): void {
    this.sourceDownloadsService
      .start(USER_ID, source.id, SourceDownloadContent.All)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.patchDownload(source.id, 'processing-folder', {
            status: PhotoSourceStatus.InProgress,
            choice: 'all',
            retryingFailed: false,
            error: '',
            processed: 0,
            failed: 0,
            total: 0,
            missingFiles: [],
          });
          this.toastService.success(`Syncing the camera uploads of ${source.name} with the downloads folder.`);
        },
        error: (error) => this.toastService.error(`Failed to sync the camera uploads of ${source.name} with the downloads folder.`, error),
      });
  }

  /**
   * Lists the photos of the other uploads, as their processing does, and the videos outside the folder of the camera
   * uploads, and downloads those missing from the folders folder of the backend, where each is kept in the folders of
   * its path on the source. It is the chosen folder download, so the Download a folder tab shows it too, and the two
   * do not run at the same time.
   *
   * TEMPORARY: Sync local (with videos) is to be removed; the backend downloads the photos alone unless asked for the
   * videos, so removing it needs no change there.
   */
  syncLocalOtherUploads(source: SourceView): void {
    this.sourceDownloadsService
      .startOtherUploads(USER_ID, source.id, true)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.patchDownload(source.id, 'chosen-folder', {
            status: PhotoSourceStatus.InProgress,
            otherUploads: true,
            choice: 'all',
            retryingFailed: false,
            error: '',
            processed: 0,
            failed: 0,
            total: 0,
            missingFiles: [],
          });
          this.toastService.success(`Syncing the other uploads of ${source.name}, with the videos, with the folders folder.`);
        },
        error: (error) => this.toastService.error(`Failed to sync the other uploads of ${source.name} with the folders folder.`, error),
      });
  }

  /** The videos are processed by a run of their own, which resumes by skipping the videos saved already. */
  startStopVideoProcessing(source: SourceView): void {
    const videos = source.videos;

    if (!videos) {
      return;
    }

    const starting = !videos.isRunning;
    const resuming = starting && isPhotoSourceResumable(videos.status);

    this.videosService
      .runCommand(USER_ID, source.id, starting ? VideoProcessingCommand.Start : VideoProcessingCommand.Stop)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.patchRun(source.id, 'videos', {
            status: starting ? PhotoSourceStatus.InProgress : PhotoSourceStatus.Stopped,
            error: '',
            ...(starting ? {retry: undefined} : {}),
          });
          this.toastService.success(`${starting ? (resuming ? 'Resumed' : 'Started') : 'Paused'} processing the videos of ${source.name}.`);
        },
        error: (error) =>
          this.toastService.error(`Failed to ${starting ? 'start' : 'pause'} processing the videos of ${source.name}.`, error),
      });
  }

  /**
   * The other uploads, the photos outside the folder of the camera uploads, are processed by a run of their own, which
   * resumes by skipping the photos saved already.
   */
  startStopOtherUploadsProcessing(source: SourceView): void {
    const otherUploads = source.otherUploads;

    if (!otherUploads) {
      return;
    }

    const starting = !otherUploads.isRunning;
    const resuming = starting && isPhotoSourceResumable(otherUploads.status);

    this.otherUploadsService
      .runCommand(USER_ID, source.id, starting ? OtherUploadsProcessingCommand.Start : OtherUploadsProcessingCommand.Stop)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.patchRun(source.id, 'otherUploads', {
            status: starting ? PhotoSourceStatus.InProgress : PhotoSourceStatus.Stopped,
            error: '',
          });
          this.toastService.success(
            `${starting ? (resuming ? 'Resumed' : 'Started') : 'Paused'} processing the other uploads of ${source.name}.`,
          );
        },
        error: (error) =>
          this.toastService.error(`Failed to ${starting ? 'start' : 'pause'} processing the other uploads of ${source.name}.`, error),
      });
  }

  /**
   * Processes again only the videos that failed, without listing the disk. The backend keeps them over all runs until
   * their previews are saved.
   */
  retryFailedVideos(source: SourceView): void {
    const videos = source.videos;

    if (!videos) {
      return;
    }

    this.videosService
      .runCommand(USER_ID, source.id, VideoProcessingCommand.RetryFailed)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.patchRun(source.id, 'videos', {
            status: PhotoSourceStatus.InProgress,
            error: '',
            retry: {total: 0, retried: 0, recovered: 0},
          });
          this.toastService.success(`Retrying the ${countLabel(videos.failedFiles?.length ?? 0, 'failed video')} of ${source.name}.`);
        },
        error: (error) => this.toastService.error(`Failed to retry the failed videos of ${source.name}.`, error),
      });
  }

  /**
   * Processes again only the other uploads that failed, without listing the disk. The backend keeps them over all runs,
   * and counts them as failed until they are saved.
   */
  retryFailedOtherUploads(source: SourceView): void {
    const otherUploads = source.otherUploads;

    if (!otherUploads) {
      return;
    }

    this.otherUploadsService
      .runCommand(USER_ID, source.id, OtherUploadsProcessingCommand.RetryFailed)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.patchRun(source.id, 'otherUploads', {
            status: PhotoSourceStatus.InProgress,
            error: '',
            retry: {total: 0, retried: 0, recovered: 0},
          });
          this.toastService.success(
            `Retrying the ${countLabel(otherUploads.failed, 'failed photo')} of the other uploads of ${source.name}.`,
          );
        },
        error: (error) => this.toastService.error(`Failed to retry the failed photos of the other uploads of ${source.name}.`, error),
      });
  }

  /** Checks the other uploads the runs have been through, as `syncCameraUploads` does the camera uploads. */
  syncOtherUploads(source: SourceView): void {
    this.otherUploadsService
      .runCommand(USER_ID, source.id, OtherUploadsProcessingCommand.Sync)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.patchRun(source.id, 'otherUploads', {status: PhotoSourceStatus.InProgress, error: '', retry: undefined});
          this.toastService.success(`Syncing the other uploads of ${source.name}.`);
        },
        error: (error) => this.toastService.error(`Failed to sync the other uploads of ${source.name}.`, error),
      });
  }

  selectDownloadChoice(source: SourceView, download: DownloadView, choice: DownloadChoice): void {
    this.patchDownload(source.id, download.kind, {choice});
  }

  setDownloadFolder(source: SourceView, folder: string): void {
    this.patchDownload(source.id, 'chosen-folder', {folder});
  }

  /**
   * Downloads the original files of the source into the file storage of the backend, from the folder its photos are
   * processed from or from the folder the user has typed in. Starting again skips the files downloaded whole already,
   * so it carries on where it left off.
   */
  startStopDownload(source: SourceView, download: DownloadView): void {
    const starting = !download.isRunning;
    const folder = download.folder.trim();

    if (starting && download.kind === 'chosen-folder' && !folder) {
      this.toastService.error('Type in the folder to download from.');

      return;
    }

    const resuming = starting && isPhotoSourceResumable(download.status);
    const what = starting ? DOWNLOAD_CHOICE_LABELS[download.choice].toLowerCase() : 'the files';
    const from = download.kind === 'chosen-folder' ? `${folder} of ${source.name}` : source.name;
    const content = DOWNLOAD_CONTENTS[download.choice];
    const request = !starting
      ? this.sourceDownloadsService.stop(USER_ID, source.id, download.kind)
      : download.kind === 'chosen-folder'
        ? this.sourceDownloadsService.startFolder(USER_ID, source.id, folder, content)
        : this.sourceDownloadsService.start(USER_ID, source.id, content);

    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.patchDownload(source.id, download.kind, {
          status: starting ? PhotoSourceStatus.InProgress : PhotoSourceStatus.Stopped,
          error: '',
          ...(starting ? {retryingFailed: false, otherUploads: false} : {}),
          ...(starting && download.kind === 'chosen-folder' ? {folder} : {}),
        });
        this.toastService.success(`${starting ? (resuming ? 'Resumed' : 'Started') : 'Paused'} downloading ${what} of ${from}.`);
      },
      error: (error) => this.toastService.error(`Failed to ${starting ? 'start' : 'pause'} downloading ${what} of ${from}.`, error),
    });
  }

  /** Downloads again only the files of the downloads of the kind that failed, without listing a folder. */
  retryFailedDownloads(source: SourceView, download: DownloadView): void {
    this.sourceDownloadsService
      .retryFailed(USER_ID, source.id, download.kind)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.patchDownload(source.id, download.kind, {
            status: PhotoSourceStatus.InProgress,
            retryingFailed: true,
            otherUploads: false,
            error: '',
          });
          this.toastService.success(`Retrying the ${countLabel(download.failedFiles.length, 'failed file')} of ${source.name}.`);
        },
        error: (error) => this.toastService.error(`Failed to retry the failed files of ${source.name}.`, error),
      });
  }

  /** Asks before deleting the videos imported from one source. */
  askDeleteVideoData(source: SourceView): void {
    this.askConfirmation('Delete videos', `Delete the videos imported from ${source.name} and start over?`, 'Delete videos', () =>
      this.deleteVideoData(source),
    );
  }

  deleteVideoData(source: SourceView): void {
    this.videosService
      .deleteData(USER_ID, source.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.patchRun(source.id, 'videos', {...initialProcessingState(PhotoSourceStatus.NotStarted), retry: undefined, failedFiles: []});
          this.toastService.success(`Deleted the videos of ${source.name}.`);
        },
        error: (error) => this.toastService.error(`Failed to delete the videos of ${source.name}.`, error),
      });
  }

  /** Asks before deleting the camera uploads imported from one source. */
  askDeleteCameraUploadsData(source: SourceView): void {
    this.askConfirmation(
      'Delete camera uploads',
      `Delete the camera uploads imported from ${source.name} and start over?`,
      'Delete camera uploads',
      () => this.deleteCameraUploadsData(source),
    );
  }

  /**
   * Deletes the camera uploads imported from one source so far, leaving its other uploads. The backend keeps the
   * authorization, so they can be imported again from the beginning.
   */
  deleteCameraUploadsData(source: SourceView): void {
    this.cameraUploadsService
      .deleteData(USER_ID, source.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.patch(source.id, {...initialProcessingState(PhotoSourceStatus.NotStarted), retry: undefined, failedFiles: []});
          this.toastService.success(`Deleted the camera uploads of ${source.name}.`);
        },
        error: (error) => this.toastService.error(`Failed to delete the camera uploads of ${source.name}.`, error),
      });
  }

  /** Asks before deleting the other uploads imported from one source. */
  askDeleteOtherUploadsData(source: SourceView): void {
    this.askConfirmation(
      'Delete other uploads',
      `Delete the other uploads imported from ${source.name} and start over?`,
      'Delete other uploads',
      () => this.deleteOtherUploadsData(source),
    );
  }

  /** Deletes the other uploads imported from one source so far, leaving its camera uploads. */
  deleteOtherUploadsData(source: SourceView): void {
    this.otherUploadsService
      .deleteData(USER_ID, source.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.patchRun(source.id, 'otherUploads', {
            ...initialProcessingState(PhotoSourceStatus.NotStarted),
            retry: undefined,
            failedFiles: [],
          });
          this.toastService.success(`Deleted the other uploads of ${source.name}.`);
        },
        error: (error) => this.toastService.error(`Failed to delete the other uploads of ${source.name}.`, error),
      });
  }

  /** Runs the action the user agreed to, and closes the dialog. */
  confirmPending(): void {
    const pending = this.confirmation();

    this.confirmation.set(null);
    pending?.action();
  }

  private askConfirmation(heading: string, message: string, confirmLabel: string, action: () => void): void {
    this.confirmation.set({heading, message, confirmLabel, action});
  }

  private load(): void {
    this.isLoading.set(true);

    this.usersPhotoSourcesClient
      .getUserPhotoSources(USER_ID)
      .pipe(
        map((sources) => sources.filter((source) => source.photoSourceId !== undefined && source.photoSourceName === this.sourceName())),
        switchMap((sources) => {
          this.states.set(sources.map(initialState));

          const progress = [
            ...sources.map((source) => this.loadProgress(source.photoSourceId!)),
            ...sources.map((source) => this.loadFailedFiles(source.photoSourceId!)),
            ...sources.filter(supportsVideos).map((source) => this.loadVideoProgress(source.photoSourceId!)),
            ...sources.filter(supportsVideos).map((source) => this.loadVideoFailedFiles(source.photoSourceId!)),
            ...sources.filter(supportsOtherUploads).map((source) => this.loadOtherUploadsProgress(source.photoSourceId!)),
            ...sources.filter(supportsOtherUploads).map((source) => this.loadOtherUploadsFailedFiles(source.photoSourceId!)),
            ...sources.map((source) => this.loadDownloadStatus(source.photoSourceId!, 'processing-folder')),
            ...sources.filter(supportsFolderDownloads).map((source) => this.loadDownloadStatus(source.photoSourceId!, 'chosen-folder')),
          ];

          return progress.length > 0 ? forkJoin(progress) : of([]);
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.isLoading.set(false);
          this.listenForNotifications();

          if (this.tab() === 'failed-previews') {
            this.loadFailedPreviews();
          }
        },
        error: (error) => {
          this.isLoading.set(false);
          this.toastService.error(`Could not load ${this.sourceName()}.`, error);
        },
      });
  }

  /**
   * The counters of the last run, which the notification hub only sends while a run is going. A failure leaves
   * the source usable, just without them.
   */
  private loadProgress(sourceId: number): Observable<void> {
    return this.cameraUploadsService.getStatus(USER_ID, sourceId).pipe(
      map((progress) => this.applyProgress(sourceId, progress)),
      catchError((error) => {
        this.toastService.error('Could not load the processing status of the camera uploads of a photo source.', error);

        return of(undefined);
      }),
    );
  }

  private loadVideoProgress(sourceId: number): Observable<void> {
    return this.videosService.getStatus(USER_ID, sourceId).pipe(
      map((progress) => this.applyRunProgress(sourceId, 'videos', progress)),
      catchError((error) => {
        this.toastService.error('Could not load the processing status of the videos of a photo source.', error);

        return of(undefined);
      }),
    );
  }

  /** The videos whose previews failed, kept in the database over all runs until they are saved. */
  private loadVideoFailedFiles(sourceId: number): Observable<void> {
    return this.videosService.getFailedFiles(USER_ID, sourceId).pipe(
      map((failedFiles) => this.patchRun(sourceId, 'videos', {failedFiles})),
      catchError((error) => {
        this.toastService.error('Could not load the failed videos of a photo source.', error);

        return of(undefined);
      }),
    );
  }

  /** The camera uploads that failed, kept in the database over all runs until they are saved. */
  private loadFailedFiles(sourceId: number): Observable<void> {
    return this.cameraUploadsService.getFailedFiles(USER_ID, sourceId).pipe(
      map((failedFiles) => this.patch(sourceId, {failedFiles})),
      catchError((error) => {
        this.toastService.error('Could not load the failed camera uploads of a photo source.', error);

        return of(undefined);
      }),
    );
  }

  /** The other uploads that failed, kept in the database over all runs until they are saved. */
  private loadOtherUploadsFailedFiles(sourceId: number): Observable<void> {
    return this.otherUploadsService.getFailedFiles(USER_ID, sourceId).pipe(
      map((failedFiles) => this.patchRun(sourceId, 'otherUploads', {failedFiles})),
      catchError((error) => {
        this.toastService.error('Could not load the failed other uploads of a photo source.', error);

        return of(undefined);
      }),
    );
  }

  private loadOtherUploadsProgress(sourceId: number): Observable<void> {
    return this.otherUploadsService.getStatus(USER_ID, sourceId).pipe(
      map((progress) => this.applyRunProgress(sourceId, 'otherUploads', progress)),
      catchError((error) => {
        this.toastService.error('Could not load the processing status of the other uploads of a photo source.', error);

        return of(undefined);
      }),
    );
  }

  private applyRunProgress(sourceId: number, key: RunKey, progress: PhotoSourceProgress): void {
    this.patchRun(sourceId, key, (run) => ({
      status: parsePhotoSourceStatus(progress.status) ?? run.status,
      processed: progress.processedCount,
      failed: progress.failedCount,
      total: progress.totalCount,
      lastUpdatedAt: progress.lastUpdatedAt,
    }));
  }

  /**
   * The status of the last download and the files that failed, kept in the database over all downloads. Keeps the
   * choice of the user unless a download of the folder has run, which shows what it took.
   */
  private loadDownloadStatus(sourceId: number, kind: SourceDownloadKind): Observable<void> {
    return forkJoin([
      this.sourceDownloadsService.getStatus(USER_ID, sourceId, kind),
      this.sourceDownloadsService.getFailedFiles(USER_ID, sourceId, kind),
      this.loadMissingDownloads(sourceId, kind),
    ]).pipe(
      map(([status, failedFiles, missingFiles]) => this.applyDownloadStatus(sourceId, kind, status, failedFiles, missingFiles)),
      catchError((error) => {
        this.toastService.error('Could not load the download status of a photo source.', error);

        return of(undefined);
      }),
    );
  }

  /** The folder typed in is kept, or else the one the last download has taken its files from. */
  private applyDownloadStatus(
    sourceId: number,
    kind: SourceDownloadKind,
    status: SourceDownloadStatus,
    failedFiles: readonly FailedDownload[],
    missingFiles: readonly MissingDownload[],
  ): void {
    this.patchDownload(sourceId, kind, (download) => ({
      missingFiles,
      folder: download.folder || (status.folder ?? ''),
      status: parsePhotoSourceStatus(status.status) ?? download.status,
      processed: status.processedCount,
      failed: status.failedCount,
      total: status.totalCount,
      lastUpdatedAt: status.lastUpdatedAt,
      targetFolder: status.targetFolder,
      retryingFailed: status.retryingFailed,
      otherUploads: status.otherUploads ?? false,
      alreadyDownloaded: status.alreadyDownloadedCount,
      failedFiles,
      choice: (status.retryingFailed ? undefined : toDownloadChoice(status.content)) ?? download.choice,
    }));
  }

  private loadMissingDownloads(sourceId: number, kind: SourceDownloadKind): Observable<readonly MissingDownload[]> {
    return this.sourceDownloadsService.getMissingFiles(USER_ID, sourceId, kind);
  }

  private applyProgress(sourceId: number, progress: PhotoSourceProgress): void {
    this.patch(sourceId, (state) => ({
      status: parsePhotoSourceStatus(progress.status) ?? state.status,
      processed: progress.processedCount,
      failed: progress.failedCount,
      total: progress.totalCount,
      lastUpdatedAt: progress.lastUpdatedAt,
    }));
  }

  private completeAuthorization(sourceName: string): void {
    const code = this.route.snapshot.queryParamMap.get('code') ?? undefined;
    const fragment = this.route.snapshot.fragment;

    this.usersPhotoSourcesClient
      .getUserPhotoSources(USER_ID)
      .pipe(
        switchMap((sources) => {
          const sourceId = sources.find((candidate) => candidate.photoSourceName === sourceName)?.photoSourceId;

          if (sourceId === undefined) {
            throw new Error(`The backend returned no photo source named "${sourceName}".`);
          }

          return this.authService.completeAuthorization(USER_ID, sourceId, code, fragment);
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (completed) => {
          if (completed) {
            this.toastService.success(`${sourceName} is authorized.`);
          }

          this.showPage();
        },
        error: (error) => {
          this.toastService.error(`Authorization of ${sourceName} failed.`, error);
          this.showPage();
        },
      });
  }

  /** Drops the code or token from the address bar, keeping the tab, then loads the page. */
  private showPage(): void {
    const tab = this.route.snapshot.queryParamMap.get(TAB_PARAM);

    this.router.navigate([], {relativeTo: this.route, queryParams: tab ? {[TAB_PARAM]: tab} : {}, fragment: undefined, replaceUrl: true});
    this.load();
  }

  private listenForNotifications(): void {
    from(this.hubService.connect(USER_ID))
      .pipe(
        catchError(() => {
          this.toastService.error('Could not connect to the notification hub; progress will not update live.');

          return EMPTY;
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();

    for (const {source} of this.states()) {
      const sourceId = source.photoSourceId!;

      this.hubService
        .progressFor(sourceId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((progress) => {
          const wasRunning = isPhotoSourceRunning(this.stateOf(sourceId)?.status);

          this.patch(sourceId, (state) => ({
            status: parsePhotoSourceStatus(progress.status) ?? state.status,
            processed: progress.processed,
            failed: progress.failed,
            total: progress.total,
            lastUpdatedAt: new Date().toISOString(),
            retry: progress.retry,
            listed: progress.listed ?? undefined,
          }));

          // once a run has ended, the photos it has failed, or saved after all, are reloaded
          if (wasRunning && !isPhotoSourceRunning(parsePhotoSourceStatus(progress.status))) {
            this.loadFailedFiles(sourceId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
          }
        });

      this.hubService
        .errorFor(sourceId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((error) => this.patch(sourceId, {error: error.error, status: PhotoSourceStatus.Failed}));

      this.listenForDownload(sourceId, 'processing-folder');

      if (supportsFolderDownloads(source)) {
        this.listenForDownload(sourceId, 'chosen-folder');
      }

      if (supportsVideos(source)) {
        this.listenForRun(sourceId, 'videos', this.hubService.videoProgressFor(sourceId), this.hubService.videoErrorFor(sourceId), () =>
          this.loadVideoFailedFiles(sourceId),
        );
      }

      if (supportsOtherUploads(source)) {
        this.listenForRun(
          sourceId,
          'otherUploads',
          this.hubService.otherUploadsProgressFor(sourceId),
          this.hubService.otherUploadsErrorFor(sourceId),
          () => this.loadOtherUploadsFailedFiles(sourceId),
        );
      }
    }
  }

  /** @param reloadOnEnd What is reloaded once a run has ended, such as the photos it has failed. */
  private listenForRun(
    sourceId: number,
    key: RunKey,
    progress$: Observable<HubProgress>,
    error$: Observable<HubError>,
    reloadOnEnd?: () => Observable<void>,
  ): void {
    progress$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((progress) => {
      const wasRunning = isPhotoSourceRunning(this.stateOf(sourceId)?.[key]?.status);

      this.patchRun(sourceId, key, (run) => ({
        status: parsePhotoSourceStatus(progress.status) ?? run.status,
        processed: progress.processed,
        failed: progress.failed,
        total: progress.total,
        lastUpdatedAt: new Date().toISOString(),
        retry: progress.retry,
        listed: progress.listed ?? undefined,
      }));

      if (reloadOnEnd && wasRunning && !isPhotoSourceRunning(parsePhotoSourceStatus(progress.status))) {
        reloadOnEnd().pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
      }
    });

    error$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((error) => this.patchRun(sourceId, key, {error: error.error, status: PhotoSourceStatus.Failed}));
  }

  private stateOf(sourceId: number): SourceState | undefined {
    return this.states().find((state) => state.source.photoSourceId === sourceId);
  }

  private patch(sourceId: number, change: Partial<SourceState> | ((state: SourceState) => Partial<SourceState>)): void {
    this.states.update((states) =>
      states.map((state) =>
        state.source.photoSourceId === sourceId ? {...state, ...(typeof change === 'function' ? change(state) : change)} : state,
      ),
    );
  }

  private listenForDownload(sourceId: number, kind: SourceDownloadKind): void {
    const chosenFolder = kind === 'chosen-folder';
    const progress$ = chosenFolder ? this.hubService.folderDownloadProgressFor(sourceId) : this.hubService.downloadProgressFor(sourceId);
    const error$ = chosenFolder ? this.hubService.folderDownloadErrorFor(sourceId) : this.hubService.downloadErrorFor(sourceId);

    progress$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((progress) => {
      const state = this.stateOf(sourceId);
      const wasRunning = isPhotoSourceRunning((chosenFolder ? state?.folderDownload : state?.download)?.status);

      this.patchDownload(sourceId, kind, (download) => ({
        status: parsePhotoSourceStatus(progress.status) ?? download.status,
        processed: progress.processed,
        failed: progress.failed,
        total: progress.total,
        lastUpdatedAt: new Date().toISOString(),
      }));

      // once a download has ended, what it found downloaded already and the files still failing are reloaded
      if (wasRunning && !isPhotoSourceRunning(parsePhotoSourceStatus(progress.status))) {
        this.loadDownloadStatus(sourceId, kind).pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
      }
    });

    // what has become of the files found missing is reloaded as the download goes, a reload superseding the one before;
    // the end of the download cancels the one still going, the status reloaded above takes them for the last time
    progress$
      .pipe(
        switchMap((progress) =>
          isPhotoSourceRunning(parsePhotoSourceStatus(progress.status))
            ? this.loadMissingDownloads(sourceId, kind).pipe(catchError(() => EMPTY))
            : EMPTY,
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((missingFiles) => this.patchDownload(sourceId, kind, {missingFiles}));

    error$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((error) => this.patchDownload(sourceId, kind, {error: error.error, status: PhotoSourceStatus.Failed}));
  }

  private patchDownload(
    sourceId: number,
    kind: SourceDownloadKind,
    change: Partial<DownloadState> | ((download: DownloadState) => Partial<DownloadState>),
  ): void {
    const key = kind === 'chosen-folder' ? 'folderDownload' : 'download';

    this.patch(sourceId, (state) => {
      const download = state[key];

      return download ? {[key]: {...download, ...(typeof change === 'function' ? change(download) : change)}} : {};
    });
  }

  private patchRun(sourceId: number, key: RunKey, change: Partial<RunState> | ((run: RunState) => Partial<RunState>)): void {
    this.patch(sourceId, (state) => {
      const run = state[key];

      return run ? {[key]: {...run, ...(typeof change === 'function' ? change(run) : change)}} : {};
    });
  }
}

/** A tab the page does not have, the photos tab of before among them, opens the camera uploads. */
function toSourceTab(value: string | null): SourceTab {
  return SOURCE_TABS.find((tab) => tab === value) ?? 'camera-uploads';
}

/** Such as `512 B`, `1.5 MB`. */
function fileSizeLabel(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = bytes;
  let unit = 0;

  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }

  return `${unit === 0 ? size : size.toLocaleString('en-US', {maximumFractionDigits: 1})}\u00a0${units[unit]}`;
}

function countLabel(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;
}

/** A download that has left files missing is continued, whatever it has ended with. */
function toDownloadView(download: DownloadState): DownloadView {
  const view = toProcessingView(download);
  const missing = view.isRunning ? 0 : Math.max(download.total - download.processed, 0);
  const action = view.isRunning
    ? 'Pause download'
    : isPhotoSourceResumable(download.status) || missing > 0
      ? 'Continue download'
      : 'Start download';

  return {
    ...download,
    ...view,
    action,
    choiceLabel: download.retryingFailed
      ? 'Failed files'
      : download.otherUploads
        ? `${DOWNLOAD_CHOICE_LABELS[download.choice]} of the other uploads`
        : download.kind === 'chosen-folder' && download.folder
          ? `${DOWNLOAD_CHOICE_LABELS[download.choice]} of ${download.folder}`
          : DOWNLOAD_CHOICE_LABELS[download.choice],
    missing,
    missingCounts: {
      Pending: download.missingFiles.filter((file) => file.status === 'Pending').length,
      Downloaded: download.missingFiles.filter((file) => file.status === 'Downloaded').length,
      Failed: download.missingFiles.filter((file) => file.status === 'Failed').length,
    },
  };
}

function toDownloadChoice(content: number | undefined): DownloadChoice | undefined {
  return (Object.keys(DOWNLOAD_CONTENTS) as DownloadChoice[]).find((choice) => DOWNLOAD_CONTENTS[choice] === content);
}

function supportsFolderDownloads(source: UserPhotoSourceDto): boolean {
  return FOLDER_DOWNLOAD_SOURCE_NAMES.includes(source.photoSourceName ?? '');
}

function initialDownloadState(kind: SourceDownloadKind): DownloadState {
  return {
    ...initialProcessingState(PhotoSourceStatus.NotStarted),
    kind,
    choice: 'all',
    folder: '',
    retryingFailed: false,
    otherUploads: false,
    alreadyDownloaded: 0,
    failedFiles: [],
    missingFiles: [],
  };
}

function supportsVideos(source: UserPhotoSourceDto): boolean {
  return VIDEO_SOURCE_NAMES.includes(source.photoSourceName ?? '');
}

function supportsOtherUploads(source: UserPhotoSourceDto): boolean {
  return OTHER_UPLOADS_SOURCE_NAMES.includes(source.photoSourceName ?? '');
}

function initialProcessingState(status: PhotoSourceStatus | undefined): ProcessingState {
  return {status, processed: 0, failed: 0, total: 0, lastUpdatedAt: undefined, error: ''};
}

function initialState(source: UserPhotoSourceDto): SourceState {
  return {
    source,
    failedFiles: [],
    ...initialProcessingState(parsePhotoSourceStatus(source.status)),
    videos: supportsVideos(source) ? {...initialProcessingState(PhotoSourceStatus.NotStarted), failedFiles: []} : undefined,
    otherUploads: supportsOtherUploads(source) ? {...initialProcessingState(PhotoSourceStatus.NotStarted), failedFiles: []} : undefined,
    download: initialDownloadState('processing-folder'),
    folderDownload: supportsFolderDownloads(source) ? initialDownloadState('chosen-folder') : undefined,
  };
}

/** @param noun What the files listed are, such as `photo`. */
function toProcessingView({status, processed, failed, total, lastUpdatedAt, listed}: ProcessingState, noun = 'file'): ProcessingView {
  const progress = `${processed.toLocaleString()} of ${total.toLocaleString()}`;
  const isRunning = isPhotoSourceRunning(status);
  // while the run loads the list of its files, it does not know yet how many it takes
  const isListing = isRunning && listed !== undefined;

  return {
    isRunning,
    hasRun: status !== undefined && status !== PhotoSourceStatus.NotStarted,
    statusLabel: photoSourceStatusLabel(status),
    lastUpdated: lastUpdatedAt ? new Date(lastUpdatedAt).toLocaleString() : undefined,
    progressKnown: !isListing && total > 0,
    progressPercent: !isListing && total > 0 ? (processed / total) * 100 : 0,
    progressLabel: failed > 0 ? `${progress} · ${failed.toLocaleString()} failed` : progress,
    listingLabel: isListing ? `${countLabel(listed, noun)} loaded` : undefined,
  };
}

function processingAction(view: ProcessingView, status: PhotoSourceStatus | undefined, noun: string): string {
  return view.isRunning ? `Pause ${noun}` : isPhotoSourceResumable(status) ? `Continue ${noun}` : `Start ${noun}`;
}

/** @param failedNoun What the files a retry takes are, such as `failed photo`. */
/** @param fileNoun What the files of the run are, such as `video`. */
function toRunView(state: RunState | undefined, noun: string, failedNoun: string, fileNoun: string): RunView | undefined {
  if (!state) {
    return undefined;
  }

  const {retry, ...run} = state;
  const view = toProcessingView(run, fileNoun);

  return {
    ...run,
    ...view,
    ...(view.isRunning && retry ? toRetryView(retry, failedNoun) : {}),
    action: processingAction(view, run.status, noun),
  };
}

/** The progress of a run retrying the failed files, through those files rather than through the folder. */
function toRetryView(
  {total, retried, recovered}: HubRetry,
  failedNoun = 'failed photo',
): Pick<RunView, 'progressKnown' | 'progressPercent' | 'retryLabel'> {
  return {
    progressKnown: total > 0,
    progressPercent: total > 0 ? (retried / total) * 100 : 0,
    retryLabel:
      total > 0
        ? `${retried.toLocaleString()} of ${countLabel(total, failedNoun)} · ${recovered.toLocaleString()} saved`
        : `${failedNoun[0].toUpperCase()}${failedNoun.slice(1)}s`,
  };
}

function toView(state: SourceState): SourceView {
  const {source, retry, videos, otherUploads, download, folderDownload, ...photos} = state;
  const view = toProcessingView(photos, 'photo');

  return {
    source,
    ...photos,
    ...view,
    ...(view.isRunning && retry ? toRetryView(retry) : {}),
    id: source.photoSourceId!,
    name: source.photoSourceName ?? `Source #${source.photoSourceId}`,
    isAuthorized: source.isUserAuthorized === true,
    action: processingAction(view, photos.status, 'processing'),
    tokenExpires: source.tokenExpiresOn ? new Date(source.tokenExpiresOn).toLocaleString() : undefined,
    videos: toRunView(videos, 'processing videos', 'failed video', 'video'),
    otherUploads: toRunView(otherUploads, 'processing', 'failed photo', 'photo'),
    download: toDownloadView(download),
    folderDownload: folderDownload ? toDownloadView(folderDownload) : undefined,
  };
}
