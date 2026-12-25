import {HttpClient} from '@angular/common/http';
import {Injectable, inject} from '@angular/core';
import {Observable} from 'rxjs';
import {environment} from 'src/environments/environment';

import {Album, AlbumDetail} from '../models/album.model';

/**
 * The albums of the user: ordered sets of photos and videos, such as the trips away from where they live generated
 * from the camera uploads, see the backend's `AlbumGenerator`.
 */
@Injectable({providedIn: 'root'})
export class AlbumsService {
  private readonly httpClient = inject(HttpClient);

  private readonly url = `${environment.photoMapApiUrl}/users`;

  /** The albums of the user, the latest trip first. */
  getUserAlbums(userId: number): Observable<Album[]> {
    return this.httpClient.get<Album[]>(`${this.url}/${userId}/albums`);
  }

  /** The album of the user with the photos and videos in it, by the dates they were taken. */
  getUserAlbum(userId: number, albumId: string): Observable<AlbumDetail> {
    return this.httpClient.get<AlbumDetail>(`${this.url}/${userId}/albums/${albumId}`);
  }
}
