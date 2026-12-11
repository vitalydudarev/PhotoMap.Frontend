import {Component} from '@angular/core';
import {RouterLink, RouterLinkActive, RouterOutlet} from '@angular/router';
import {IconComponent, IconName} from 'src/app/shared/ui/icon/icon.component';

/** The path of the child route that shows each source, see `app.routes.ts`. */
export type DataSourcePath = 'yandex-disk' | 'dropbox';

/** A source the user can pick, with the page that shows it. */
interface DataSourceOption {
  value: DataSourcePath;
  label: string;
  icon: IconName;
}

/** The page of the photo sources: the user picks one, and the page of that source shows under the picker. */
@Component({
  selector: 'app-data-sources',
  templateUrl: './data-sources.component.html',
  styleUrl: './data-sources.component.scss',
  imports: [IconComponent, RouterLink, RouterLinkActive, RouterOutlet],
})
export class DataSourcesComponent {
  readonly options: readonly DataSourceOption[] = [
    {value: 'yandex-disk', label: 'Yandex.Disk', icon: 'cloud'},
    {value: 'dropbox', label: 'Dropbox', icon: 'box'},
  ];
}
