import {DecimalPipe} from '@angular/common';
import {Component, input, output} from '@angular/core';
import {ComponentFixture, TestBed} from '@angular/core/testing';
import {Router, provideRouter} from '@angular/router';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {MapArea} from 'src/app/core/models/map-area.model';
import {Photo} from 'src/app/core/models/photo.model';
import {PhotoViewerService} from 'src/app/core/services/photo-viewer.service';
import {ButtonDirective} from 'src/app/shared/ui/button/button.directive';
import {IconComponent} from 'src/app/shared/ui/icon/icon.component';
import {SegmentedComponent} from 'src/app/shared/ui/segmented/segmented.component';

import {PhotoGroupPanelComponent} from './photo-group-panel.component';
import {GeotaggedPhoto, PhotoSelection} from './photo-map.model';
import {PhotosMapViewComponent} from './photos-map-view.component';

/** Stands in for the maps, which draw nothing in a test: tells the area the test gives it. */
@Component({selector: 'app-leaflet-photo-map', template: ''})
class MapStubComponent {
  readonly basemap = input('osm');
  readonly photos = input.required<readonly GeotaggedPhoto[]>();
  readonly highlighted = input<readonly GeotaggedPhoto[] | undefined>(undefined);
  readonly selectedPhotoId = input<string | undefined>(undefined);
  readonly showAccuracyAreas = input(false);
  readonly showPhotoMarkers = input(true);
  readonly noun = input('photo');
  readonly initialArea = input<MapArea | undefined>(undefined);
  readonly photosSelected = output<PhotoSelection>();
  readonly groupOpened = output<readonly GeotaggedPhoto[]>();
  readonly areaChanged = output<MapArea>();
}

describe('PhotosMapViewComponent', () => {
  let fixture: ComponentFixture<PhotosMapViewComponent>;

  const photo = (id: string, latitude?: number, longitude?: number): Photo => ({
    id,
    photoUrl: `/photo-${id}.jpg`,
    thumbnailSmallUrl: `/thumb-${id}.jpg`,
    thumbnailLargeUrl: `/thumb-${id}.jpg`,
    dateTimeTaken: new Date(2024, 4, 3),
    fileName: `IMG_${id}.jpg`,
    latitude,
    longitude,
  });

  const lisbon: MapArea = {west: -9.23, south: 38.69, east: -9.09, north: 38.8};

  const element = () => fixture.nativeElement as HTMLElement;
  const map = () =>
    fixture.debugElement.query((debug) => debug.componentInstance instanceof MapStubComponent).componentInstance as MapStubComponent;
  const galleryLink = () => element().querySelector<HTMLButtonElement>('.gallery-link');
  const listItems = () => [...element().querySelectorAll<HTMLButtonElement>('.photo-list-item')];
  const openList = () => {
    element().querySelector<HTMLButtonElement>('.list-switch')!.click();
    fixture.detectChanges();
  };

  const moveMapTo = (area: MapArea) => {
    map().areaChanged.emit(area);
    fixture.detectChanges();
  };

  beforeEach(async () => {
    try {
      localStorage.clear();
    } catch {
      // the provider is Mapbox Satellite by default anyway
    }

    await TestBed.configureTestingModule({
      imports: [PhotosMapViewComponent],
      providers: [provideRouter([])],
    })
      .overrideComponent(PhotosMapViewComponent, {
        set: {imports: [ButtonDirective, DecimalPipe, IconComponent, MapStubComponent, PhotoGroupPanelComponent, SegmentedComponent]},
      })
      .compileComponents();

    fixture = TestBed.createComponent(PhotosMapViewComponent);
    fixture.componentRef.setInput('photos', [photo('1', 38.72, -9.14), photo('2', 38.75, -9.2), photo('3', 53.9, 27.56), photo('4')]);
    fixture.componentRef.setInput('showInGallery', true);
    fixture.detectChanges();
  });

  it('should offer the photos within the area the map shows to the gallery, by how many there are', () => {
    moveMapTo(lisbon);

    expect(galleryLink()?.textContent).toContain('Show 2 in gallery');
  });

  it('should open the gallery on the area the map shows, with the photos of every folder', () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    moveMapTo(lisbon);

    galleryLink()!.click();

    expect(navigate).toHaveBeenCalledWith(['/gallery'], {
      queryParams: {area: '-9.23,38.69,-9.09,38.8', allFolders: true},
    });
  });

  it('should open the gallery with the rest of the address it is given, such as the locations', () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    fixture.componentRef.setInput('galleryQueryParams', {location: ['0', '8']});
    moveMapTo(lisbon);

    galleryLink()!.click();

    expect(navigate).toHaveBeenCalledWith(['/gallery'], {
      queryParams: {location: ['0', '8'], area: '-9.23,38.69,-9.09,38.8', allFolders: true},
    });
  });

  it('should not offer the gallery until the map has been drawn, or when it shows none of the photos', () => {
    expect(galleryLink()).toBeNull();

    moveMapTo({west: 100, south: 0, east: 110, north: 10});

    expect(galleryLink()).toBeNull();
  });

  it('should name the items as asked, on the map and in its notice', () => {
    fixture.componentRef.setInput('noun', 'video');
    fixture.componentRef.setInput('photos', [photo('4')]);
    fixture.detectChanges();

    const map = fixture.debugElement.query((debug) => debug.componentInstance instanceof MapStubComponent);
    expect((map.componentInstance as MapStubComponent).noun()).toBe('video');
    expect(element().querySelector('.notice')?.textContent).toContain('None of these videos has a location.');
  });

  it('should tell of the photos clicked rather than open them, when asked to', () => {
    const selections: PhotoSelection[] = [];
    fixture.componentRef.setInput('openInViewer', false);
    fixture.componentInstance.opened.subscribe((selection) => selections.push(selection));

    const map = fixture.debugElement.query((debug) => debug.componentInstance instanceof MapStubComponent);
    const selection = {photos: [photo('1', 38.72, -9.14)], index: 0};
    (map.componentInstance as MapStubComponent).photosSelected.emit(selection);

    expect(selections).toEqual([selection]);
  });

  it('should not offer the gallery unless asked to', () => {
    fixture.componentRef.setInput('showInGallery', false);
    moveMapTo(lisbon);

    expect(galleryLink()).toBeNull();
  });

  it('should switch the map between photo markers and regular pins, remembering the choice', () => {
    const button = element().querySelector<HTMLButtonElement>('.marker-style-switch')!;

    expect(map().showPhotoMarkers()).toBe(true);
    expect(button.getAttribute('aria-pressed')).toBe('true');

    button.click();
    fixture.detectChanges();

    expect(map().showPhotoMarkers()).toBe(false);
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(localStorage.getItem('map-photo-markers')).toBe('false');

    button.click();
    fixture.detectChanges();

    expect(map().showPhotoMarkers()).toBe(true);
    expect(button.getAttribute('aria-pressed')).toBe('true');
  });

  it('should draw Mapbox Satellite by default', () => {
    expect(map().basemap()).toBe('mapbox');
  });

  it('should switch the Leaflet map to Esri satellite imagery, remembering the choice', () => {
    const esri = [...element().querySelectorAll<HTMLButtonElement>('.provider-switch .segment')].find(
      (button) => button.textContent?.trim() === 'Esri Satellite',
    )!;

    expect(map().basemap()).toBe('mapbox');

    esri.click();
    fixture.detectChanges();

    expect(map().basemap()).toBe('esri');
    expect(localStorage.getItem('map-provider')).toBe('esri');
  });

  it('should switch back to Mapbox Satellite, remembering the choice', () => {
    const segment = (label: string) =>
      [...element().querySelectorAll<HTMLButtonElement>('.provider-switch .segment')].find(
        (button) => button.textContent?.trim() === label,
      )!;

    segment('OpenStreetMap').click();
    fixture.detectChanges();

    expect(map().basemap()).toBe('osm');
    expect(localStorage.getItem('map-provider')).toBe('osm');

    segment('Mapbox Satellite').click();
    fixture.detectChanges();

    expect(map().basemap()).toBe('mapbox');
    expect(localStorage.getItem('map-provider')).toBe('mapbox');
  });

  it('should keep the last photo shown in the viewer selected after it closes', () => {
    const viewer = TestBed.inject(PhotoViewerService);
    const shown = [photo('1', 38.72, -9.14), photo('2', 38.75, -9.2)];
    const map = () =>
      fixture.debugElement.query((debug) => debug.componentInstance instanceof MapStubComponent).componentInstance as MapStubComponent;

    viewer.open(shown, 0);
    fixture.detectChanges();

    expect(map().selectedPhotoId()).toBe('1');

    viewer.move(1);
    fixture.detectChanges();

    expect(map().selectedPhotoId()).toBe('2');

    viewer.close();
    fixture.detectChanges();

    expect(map().selectedPhotoId()).toBe('2');
  });

  it('should keep the selected photo marked in the open list as the viewer changes photos', () => {
    const viewer = TestBed.inject(PhotoViewerService);

    openList();
    const items = listItems();

    viewer.open([photo('1', 38.72, -9.14), photo('2', 38.75, -9.2)], 0);
    fixture.detectChanges();

    expect(items.map((item) => item.classList.contains('photo-list-item--selected'))).toEqual([true, false, false]);
    expect(items[0].getAttribute('aria-current')).toBe('true');

    viewer.move(1);
    fixture.detectChanges();

    expect(items.map((item) => item.classList.contains('photo-list-item--selected'))).toEqual([false, true, false]);
    expect(items[1].getAttribute('aria-current')).toBe('true');

    viewer.close();
    fixture.detectChanges();

    expect(items.map((item) => item.classList.contains('photo-list-item--selected'))).toEqual([false, true, false]);
  });

  it('should scroll the open list to the selected photo', () => {
    const scrolled: Element[] = [];
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    const scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push(this);
    });

    Object.defineProperty(Element.prototype, 'scrollIntoView', {configurable: true, writable: true, value: scrollIntoView});

    try {
      const viewer = TestBed.inject(PhotoViewerService);

      viewer.open([photo('2', 38.75, -9.2)], 0);
      fixture.detectChanges();
      openList();

      expect(scrolled).toEqual([listItems()[1]]);
    } finally {
      if (descriptor) {
        Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor);
      } else {
        delete (Element.prototype as Partial<Element>).scrollIntoView;
      }
    }
  });
});
