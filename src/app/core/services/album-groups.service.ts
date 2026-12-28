import {HttpClient} from '@angular/common/http';
import {Injectable, inject} from '@angular/core';
import {Observable, forkJoin, of, switchMap} from 'rxjs';
import {environment} from 'src/environments/environment';

import {Album, AlbumGroup} from '../models/album.model';
import {LocalStorageService} from './local-storage.service';

/**
 * The album groups of the user: the groups they organise their albums into, and which albums are in each, saved
 * in the database through the backend's album groups endpoints.
 */
@Injectable({providedIn: 'root'})
export class AlbumGroupsService {
  private readonly httpClient = inject(HttpClient);
  private readonly localStorageService = inject(LocalStorageService);

  private readonly url = `${environment.photoMapApiUrl}/users`;

  /** The album groups of the user, in the order they were made. */
  getUserAlbumGroups(userId: number): Observable<AlbumGroup[]> {
    return this.httpClient.get<AlbumGroup[]>(this.groupsUrl(userId)).pipe(switchMap((groups) => this.migrateLegacyGroups(userId, groups)));
  }

  /** Makes a group with the name, holding no albums yet. */
  createAlbumGroup(userId: number, name: string): Observable<AlbumGroup> {
    return this.httpClient.post<AlbumGroup>(this.groupsUrl(userId), {name: name.trim()});
  }

  /** Renames the group. */
  renameAlbumGroup(userId: number, groupId: string, name: string): Observable<AlbumGroup> {
    return this.httpClient.put<AlbumGroup>(`${this.groupsUrl(userId)}/${groupId}`, {name: name.trim()});
  }

  /** Deletes the group; the albums in it stay, they just belong to no group any more. */
  deleteAlbumGroup(userId: number, groupId: string): Observable<void> {
    return this.httpClient.delete<void>(`${this.groupsUrl(userId)}/${groupId}`);
  }

  /** Sets the albums of the group: the ones given are in it, the others are not. */
  setGroupAlbums(userId: number, groupId: string, albumIds: readonly Album['id'][]): Observable<AlbumGroup> {
    return this.httpClient.put<AlbumGroup>(`${this.groupsUrl(userId)}/${groupId}/albums`, {albumIds: [...albumIds]});
  }

  private groupsUrl(userId: number): string {
    return `${this.url}/${userId}/album-groups`;
  }

  /**
   * Moves the groups kept in this browser before they were saved in the database into the database, once, when
   * the user has none there yet; they are taken out of the browser once moved.
   */
  private migrateLegacyGroups(userId: number, groups: AlbumGroup[]): Observable<AlbumGroup[]> {
    const legacy = this.legacyGroups(userId);

    if (groups.length > 0 || legacy.length === 0) {
      return of(groups);
    }

    return forkJoin(
      legacy.map((group) =>
        this.createAlbumGroup(userId, group.name).pipe(switchMap((created) => this.setGroupAlbums(userId, created.id, group.albumIds))),
      ),
    ).pipe(
      switchMap(() => {
        this.localStorageService.removeItem(this.legacyKey(userId));

        return this.httpClient.get<AlbumGroup[]>(this.groupsUrl(userId));
      }),
    );
  }

  /** The groups kept in this browser, before they were saved in the database. */
  private legacyGroups(userId: number): AlbumGroup[] {
    const stored = this.localStorageService.getItem(this.legacyKey(userId));

    return Array.isArray(stored) ? (stored as AlbumGroup[]) : [];
  }

  private legacyKey(userId: number): string {
    return `album-groups:${userId}`;
  }
}
