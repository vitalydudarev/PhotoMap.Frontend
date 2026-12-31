import {Routes} from '@angular/router';

import {AlbumsComponent} from './modules/albums/albums.component';
import {DataSourcesComponent} from './modules/data-sources/data-sources.component';
import {GalleryComponent} from './modules/gallery/gallery.component';
import {MapComponent} from './modules/map/map.component';
import {PhotoSourcePageComponent, PhotoSourcePageConfig} from './modules/photo-source/photo-source-page.component';

// Each source has a page of its own under Data Sources. The backend seeds `/yandex-disk` and `/dropbox` as the
// sources' OAuth redirect URIs (`RelativeAuthUrl`): they redirect here keeping the code or token, and the page of the
// source completes the authorization.
const dropbox: PhotoSourcePageConfig = {sourceName: 'Dropbox'};
const yandexDisk: PhotoSourcePageConfig = {sourceName: 'Yandex.Disk'};

export const routes: Routes = [
  {path: '', redirectTo: 'gallery', pathMatch: 'full'},
  {path: 'gallery', component: GalleryComponent, title: 'Gallery · Photo Map'},
  // the videos are shown in the gallery now, with a play badge on each
  {path: 'videos', redirectTo: 'gallery'},
  {path: 'map', component: MapComponent, title: 'Map · Photo Map'},
  {path: 'albums', component: AlbumsComponent, title: 'Albums · Photo Map'},
  // the albums page, narrowed to one album group, see `AlbumsComponent`
  {path: 'album-groups/:groupId', component: AlbumsComponent, title: 'Album group · Photo Map'},
  {path: 'album-groups', redirectTo: 'albums'},
  {
    path: 'data-sources',
    component: DataSourcesComponent,
    title: 'Data Sources · Photo Map',
    children: [
      {path: '', redirectTo: 'yandex-disk', pathMatch: 'full'},
      {path: 'yandex-disk', component: PhotoSourcePageComponent, data: {config: yandexDisk}, title: 'Yandex.Disk · Photo Map'},
      {path: 'dropbox', component: PhotoSourcePageComponent, data: {config: dropbox}, title: 'Dropbox · Photo Map'},
    ],
  },
  {path: 'yandex-disk', redirectTo: 'data-sources/yandex-disk'},
  {path: 'dropbox', redirectTo: 'data-sources/dropbox'},
  // the page of all the sources there was before
  {path: 'photo-sources', redirectTo: 'data-sources'},
  {path: '**', redirectTo: 'gallery'},
];
